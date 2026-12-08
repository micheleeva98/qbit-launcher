import { useMemo, useState } from "react";
import { useNav } from "./nav";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import StatsView from "./StatsView";
import { t } from "./i18n";

type Source = "all" | "app" | "elsewhere";
type RatingFilter = "any" | "liked" | "disliked" | "unrated";
type Sort = "date" | "title" | "year";

interface Row {
  id: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  /** ms */
  at: number;
  source: "app" | "elsewhere";
  /** TV show: episodes watched */
  episodes?: number;
}

/** Watched list, and Stats. */
export default function WatchedView() {
  const [mode, setMode] = useState<"list" | "stats">("list");
  return (
    <>
      <div className="seg">
        <button className={mode === "list" ? "on" : ""} onClick={() => setMode("list")}>{t("Watched")}</button>
        <button className={mode === "stats" ? "on" : ""} onClick={() => setMode("stats")}>📊 {t("Stats")}</button>
      </div>
      {mode === "list" ? <WatchedList /> : <StatsView />}
    </>
  );
}

/** Every movie you watched: played from the library, or marked "Seen". */
function WatchedList() {
  const nav = useNav();
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  const [source, setSource] = useState<Source>("all");
  const [rating, setRating] = useState<RatingFilter>("any");
  const [sort, setSort] = useState<Sort>("date");
  const [q, setQ] = useState("");

  const rows = useMemo(() => {
    const map = new Map<number, Row>();
    for (const s of fb.data?.seen ?? [])
      map.set(s.id, { id: s.id, title: s.title, year: s.year ?? null, posterUrl: s.posterUrl ?? null, at: s.at, source: "elsewhere" });
    for (const d of items) {
      const m = d.meta;
      if (!m?.tmdbId || !m.watchedAt || m.media === "tv") continue;
      map.set(m.tmdbId, { id: m.tmdbId, title: m.title, year: m.year, posterUrl: m.posterUrl, at: m.watchedAt * 1000, source: "app" });
    }
    const rows = [...map.values()];
    for (const s of fb.data?.tv ?? [])
      rows.push({ id: s.id, title: s.title, year: s.year, posterUrl: s.posterUrl, at: s.at, source: "app", episodes: s.episodes.length });
    return rows;
  }, [fb.data, items]);

  const needle = q.trim().toLowerCase();
  const list = rows
    .filter((r) => source === "all" || r.source === source)
    .filter((r) => {
      if (r.episodes !== undefined) return rating === "any";
      const v = fb.rating(r.id);
      return rating === "any" || (rating === "unrated" ? v === null : v === rating);
    })
    .filter((r) => !needle || r.title.toLowerCase().includes(needle))
    .sort((a, b) => (sort === "title" ? a.title.localeCompare(b.title) : sort === "year" ? (b.year ?? 0) - (a.year ?? 0) : b.at - a.at));

  if (!rows.length)
    return (
      <div className="notice muted">
        Nothing yet. Movies you play from the Library show up here, and so do suggestions you mark “✓ Seen”.
      </div>
    );

  const hit = (r: Row) => ({ id: r.id, title: r.title, originalTitle: "", year: r.year, posterUrl: r.posterUrl, overview: "", popularity: 0, voteCount: 0 });
  return (
    <div className="library">
      <div className="lib-toolbar">
        <div className="chips">
          {(
            [
              ["all", "All"],
              ["app", "Played here"],
              ["elsewhere", "Watched elsewhere"],
            ] as [Source, string][]
          ).map(([s, label]) => (
            <button key={s} className={`chip ${source === s ? "on" : ""}`} onClick={() => setSource(s)}>{label}</button>
          ))}
        </div>
        <select value={rating} onChange={(e) => setRating(e.target.value as RatingFilter)}>
          <option value="any">Any rating</option>
          <option value="liked">👍 Liked</option>
          <option value="disliked">👎 Didn't like</option>
          <option value="unrated">Not rated</option>
        </select>
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by title…" />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="date">Recently watched</option>
          <option value="title">Title A–Z</option>
          <option value="year">Newest movie first</option>
        </select>
        <span className="muted small lib-stats">{rows.length} {rows.length === 1 ? "title" : "titles"}</span>
      </div>
      <div className="grid">
        {list.map((r) => {
          const v = fb.rating(r.id);
          return (
            <div key={`${r.episodes !== undefined ? "tv" : "m"}-${r.id}`} className="tile">
              <button className="tile-poster" onClick={() => nav.go(r.episodes !== undefined ? { kind: "tv", id: r.id } : { kind: "id", id: r.id })} title={`Open ${r.title}`}>
                {r.posterUrl ? <img src={r.posterUrl} alt="" /> : <div className="noposter"><span>🎬</span><small>{r.title}</small></div>}
                {r.episodes !== undefined && <span className="tile-badge">TV · {r.episodes} ep.</span>}
                {v && r.episodes === undefined && <span className="tile-cert big-rating">{v === "liked" ? "👍" : "👎"}</span>}
              </button>
              <div className="tile-title" title={r.title}>{r.title}</div>
              <div className="muted small">
                {[r.year, new Date(r.at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }), r.episodes !== undefined ? "TV show" : r.source === "app" ? "played here" : "elsewhere"].filter(Boolean).join(" · ")}
              </div>
              {r.episodes === undefined && <div className="tile-actions">
                <button className={`link ${v === "liked" ? "" : "dim"}`} title="Liked it" onClick={() => (v === "liked" ? fb.clearRating(r.id) : fb.like(hit(r)))}>👍</button>
                <button className={`link ${v === "disliked" ? "" : "dim"}`} title="Didn't like it" onClick={() => (v === "disliked" ? fb.clearRating(r.id) : fb.dislike(hit(r)))}>👎</button>
                {r.source === "elsewhere" && (
                  <button className="link small" title="Not watched after all" onClick={() => fb.unsee(r.id)}>Remove</button>
                )}
              </div>}
            </div>
          );
        })}
      </div>
      {!list.length && <div className="notice muted">Nothing matches.</div>}
    </div>
  );
}
