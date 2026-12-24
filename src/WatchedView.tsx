import { ReactNode, useMemo, useState } from "react";
import { useMovieMenu } from "./ContextMenu";
import { Icon, IconButton, RatingBadge } from "./Icon";
import ScrollRow from "./ScrollRow";
import { FadeImg } from "./Posters";
import { useNav } from "./nav";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import StatsView from "./StatsView";
import { locale, t, tn } from "./i18n";

type RatingFilter = "any" | "liked" | "disliked" | "unrated";
type Sort = "date" | "title" | "year";

interface Row {
  id: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  /** ms */
  at: number;
  /** marked Seen (not a library download): can be removed */
  removable: boolean;
  /** TV show: episodes watched */
  episodes?: number;
}

/** Watched list, and Stats, behind one toolbar. */
export default function WatchedView() {
  const [mode, setMode] = useState<"list" | "stats">("list");
  const toggle = (
    <div className="seg">
      <button className={mode === "list" ? "on" : ""} onClick={() => setMode("list")}>{t("Watched")}</button>
      <button className={mode === "stats" ? "on" : ""} onClick={() => setMode("stats")}>{t("Stats")}</button>
    </div>
  );
  return mode === "list" ? (
    <WatchedList toggle={toggle} />
  ) : (
    <div className="library">
      <div className="lib-toolbar">{toggle}</div>
      <StatsView />
    </div>
  );
}

const PAGE = 240;

const monthKey = (ms: number) => {
  const d = new Date(ms);
  return d.getFullYear() * 12 + d.getMonth();
};
const monthLabel = (ms: number) => new Date(ms).toLocaleDateString(locale(), { month: "long", year: "numeric" });
const shortDate = (ms: number) => new Date(ms).toLocaleDateString(locale(), { day: "numeric", month: "short" });

/** Every movie you watched: played from the library, or marked "Seen". */
function WatchedList({ toggle }: { toggle: ReactNode }) {
  const nav = useNav();
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  const [rating, setRating] = useState<RatingFilter>("any");
  const [sort, setSort] = useState<Sort>("date");
  const [q, setQ] = useState("");
  // A Letterboxd history is thousands of posters: show them in pages.
  const [limit, setLimit] = useState(PAGE);

  const rows = useMemo(() => {
    const map = new Map<number, Row>();
    for (const s of fb.data?.seen ?? [])
      map.set(s.id, { id: s.id, title: s.title, year: s.year ?? null, posterUrl: s.posterUrl ?? null, at: s.at, removable: true });
    for (const d of items) {
      const m = d.meta;
      if (!m?.tmdbId || !m.watchedAt || m.media === "tv") continue;
      map.set(m.tmdbId, { id: m.tmdbId, title: m.title, year: m.year, posterUrl: m.posterUrl, at: m.watchedAt * 1000, removable: false });
    }
    const rows = [...map.values()];
    for (const s of fb.data?.tv ?? [])
      rows.push({ id: s.id, title: s.title, year: s.year, posterUrl: s.posterUrl, at: s.at, removable: false, episodes: s.episodes.length });
    return rows;
  }, [fb.data, items]);

  const menu = useMovieMenu();
  const hit = (r: Row) => ({ id: r.id, title: r.title, originalTitle: "", year: r.year, posterUrl: r.posterUrl, overview: "", popularity: 0, voteCount: 0 });
  const needle = q.trim().toLowerCase();
  const list = rows
    .filter((r) => {
      if (r.episodes !== undefined) return rating === "any";
      const v = fb.rating(r.id);
      return rating === "any" || (rating === "unrated" ? v === null : v === rating);
    })
    .filter((r) => !needle || r.title.toLowerCase().includes(needle))
    .sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title) : sort === "year" ? (b.year ?? 0) - (a.year ?? 0) : b.at - a.at));
  // Movies without a 👍/👎 yet: rating them sharpens recommendations and Tonight.
  // Letterboxd stars in the middle (2.5–3.5) are a rating too: not asked again.
  const unrated = rows.filter((r) => r.episodes === undefined && fb.rating(r.id) === null && fb.stars(r.id) === null).sort((a, b) => b.at - a.at);

  if (!rows.length)
    return (
      <div className="library">
        <div className="lib-toolbar">{toggle}</div>
        <div className="notice muted">
          {t("Nothing yet. Movies you play from the Library show up here, and so do suggestions you mark “✓ Seen”.")}
        </div>
      </div>
    );

  // Grouped by month when sorted by date; one plain grid otherwise.
  const groups: { label: string | null; rows: Row[] }[] = [];
  for (const r of list.slice(0, limit)) {
    const label = sort === "date" ? monthLabel(r.at) : null;
    const last = groups[groups.length - 1];
    if (last && (sort !== "date" || monthKey(last.rows[0].at) === monthKey(r.at))) last.rows.push(r);
    else groups.push({ label, rows: [r] });
  }

  const tile = (r: Row) => {
    const v = fb.rating(r.id);
    const stars = fb.stars(r.id);
    const tv = r.episodes !== undefined;
    return (
      <div key={`${tv ? "tv" : "m"}-${r.id}`} className="tile wtile" onContextMenu={(e) => menu(e, { ...hit(r), media: tv ? "tv" : undefined })}>
        <div className="wposter">
        <button className="tile-poster" onClick={() => nav.go(tv ? { kind: "tv", id: r.id } : { kind: "id", id: r.id })} title={t("Open {x}", { x: r.title })}>
          {r.posterUrl ? <FadeImg src={r.posterUrl} /> : <div className="noposter"><span><Icon name="film" size={26} /></span><small>{r.title}</small></div>}
          {tv && <span className="tile-badge">{t("TV · {n} ep.", { n: r.episodes! })}</span>}
          {v && !tv && <RatingBadge v={v} />}
        </button>
        {!tv && (
          <div className="wtile-actions">
            <IconButton name="up" on={v === "liked"} title={t("Liked it")} onClick={() => (v === "liked" ? fb.clearRating(r.id) : fb.like(hit(r)))} />
            <IconButton name="down" on={v === "disliked"} title={t("Didn't like it")} onClick={() => (v === "disliked" ? fb.clearRating(r.id) : fb.dislike(hit(r)))} />
            {r.removable && (
              <IconButton name="x" title={t("Not watched after all")} onClick={() => fb.unsee(r.id)} />
            )}
          </div>
        )}
        </div>
        <div className="tile-title" title={r.title}>{r.title}</div>
        <div className="muted small">
          {[r.year, shortDate(r.at)].filter(Boolean).join(" · ")}
          {stars != null && !tv && <span className="wtile-stars" title={t("Your Letterboxd rating")}> · ★{stars}</span>}
        </div>
      </div>
    );
  };

  return (
    <div className="library">
      <div className="lib-toolbar">
        {toggle}
        <select value={rating} onChange={(e) => setRating(e.target.value as RatingFilter)}>
          <option value="any">{t("Any rating")}</option>
          <option value="liked">{t("Liked")}</option>
          <option value="disliked">{t("Didn't like")}</option>
          <option value="unrated">{t("Not rated")}</option>
        </select>
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Filter by title…")} />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="date">{t("Recently watched")}</option>
          <option value="title">{t("Title A–Z")}</option>
          <option value="year">{t("Newest movie first")}</option>
        </select>
        <span className="muted small lib-stats">{tn(rows.length, "{n} title", "{n} titles")}</span>
      </div>
      {unrated.length > 0 && rating === "any" && !needle && (
        <section className="rate-strip">
          <h2>
            {t("Rate these")} <span className="muted small">{t("Your ratings tune recommendations and Tonight's picks.")}</span>
          </h2>
          <ScrollRow>
            {unrated.slice(0, 20).map((r) => (
              <div key={r.id} className="rate-card">
                {r.posterUrl ? <FadeImg src={r.posterUrl} /> : <div className="noposter"><Icon name="film" size={24} /></div>}
                <div className="rate-card-title" title={r.title}>{r.title}</div>
                <div className="rate-group">
                  <IconButton name="up" title={t("Liked it")} onClick={() => fb.like(hit(r))} />
                  <IconButton name="down" title={t("Didn't like it")} onClick={() => fb.dislike(hit(r))} />
                </div>
              </div>
            ))}
          </ScrollRow>
        </section>
      )}
      {groups.map((g, i) => (
        <section key={g.label ?? i}>
          {g.label && <h2 className="month-head">{g.label} <span className="muted small">{g.rows.length}</span></h2>}
          <div className="grid watched-grid">{g.rows.map(tile)}</div>
        </section>
      ))}
      {list.length > limit && (
        <div className="lb-actions">
          <button className="secondary" onClick={() => setLimit((n) => n + PAGE)}>
            {t("Show more ({n} left)", { n: list.length - limit })}
          </button>
        </div>
      )}
      {!list.length && <div className="notice muted">{t("Nothing matches.")}</div>}
    </div>
  );
}
