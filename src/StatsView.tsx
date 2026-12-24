import { Icon } from "./Icon";
import { useEffect, useMemo, useState } from "react";
import ScrollRow from "./ScrollRow";
import { api, TmdbItem } from "./api";
import { t, tn } from "./i18n";
import { useNav } from "./nav";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";

interface Watch {
  id: number;
  tv: boolean;
  /** ms */
  at: number;
  /** TV: episodes watched */
  episodes: number;
}

const LIMIT = 200;

/** Hours watched, top genres and directors, and a recap per year. */
export default function StatsView() {
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  const nav = useNav();
  const [details, setDetails] = useState<Map<string, TmdbItem>>(new Map());
  const [year, setYear] = useState<number | "all">("all");

  const watches = useMemo(() => {
    const map = new Map<number, Watch>();
    for (const s of fb.data?.seen ?? []) map.set(s.id, { id: s.id, tv: false, at: s.at, episodes: 0 });
    for (const d of items) {
      const m = d.meta;
      if (!m?.tmdbId || !m.watchedAt || m.media === "tv") continue;
      map.set(m.tmdbId, { id: m.tmdbId, tv: false, at: m.watchedAt * 1000, episodes: 0 });
    }
    const out = [...map.values()];
    for (const s of fb.data?.tv ?? []) if (s.episodes.length) out.push({ id: s.id, tv: true, at: s.at, episodes: s.episodes.length });
    return out.sort((a, b) => b.at - a.at).slice(0, LIMIT);
  }, [fb.data, items]);

  // TMDB details (runtime, genres, director), a few at a time; cached by the backend.
  useEffect(() => {
    let alive = true;
    (async () => {
      const todo = watches.filter((w) => !details.has(key(w)));
      for (let i = 0; i < todo.length && alive; i += 6) {
        const batch = await Promise.all(
          todo.slice(i, i + 6).map((w) =>
            (w.tv ? api.tmdbTv(w.id) : api.tmdbMovie(w.id)).then((d) => [key(w), d] as const).catch(() => null),
          ),
        );
        if (!alive) return;
        setDetails((m) => {
          const n = new Map(m);
          for (const b of batch) if (b) n.set(b[0], b[1]);
          return n;
        });
      }
    })();
    return () => {
      alive = false;
    };
  }, [watches]);

  const years = [...new Set(watches.map((w) => new Date(w.at).getFullYear()))].sort((a, b) => b - a);
  const shown = watches.filter((w) => year === "all" || new Date(w.at).getFullYear() === year);
  const s = summarize(shown, details);
  const loading = watches.some((w) => !details.has(key(w)));
  const likedIds = new Set((fb.data?.liked ?? []).map((l) => l.id));
  const favourites = shown.filter((w) => !w.tv && likedIds.has(w.id)).map((w) => details.get(key(w))).filter(Boolean) as TmdbItem[];

  if (!watches.length) return <div className="notice muted">{t("Nothing watched yet: stats appear once you play or mark movies as seen.")}</div>;

  return (
    <div className="stats">
      <div className="chips">
        <button className={`chip ${year === "all" ? "on" : ""}`} onClick={() => setYear("all")}>{t("All time")}</button>
        {years.map((y) => (
          <button key={y} className={`chip ${year === y ? "on" : ""}`} onClick={() => setYear(y)}>
            {year === y ? t("{y} recap", { y }) : y}
          </button>
        ))}
        {loading && <span className="muted small">{t("Loading details from TMDB…")}</span>}
      </div>

      <div className="stat-cards">
        <Stat big={`${Math.round(s.minutes / 60)}`} label={t("hours watched (est.)")} />
        <Stat big={String(s.movies)} label={tn(s.movies, "movie", "movies")} />
        <Stat big={String(s.episodes)} label={tn(s.episodes, "TV episode", "TV episodes")} />
        <Stat big={s.avgYear ? String(s.avgYear) : "–"} label={t("average release year")} />
      </div>
      <p className="muted small">{t("Hours are an estimate: TMDB runtimes, assuming each title was watched to the end.")}</p>

      <div className="stat-cols">
        <TopList title={t("Top genres")} rows={s.genres} unit={(n) => tn(n, "{n} title", "{n} titles")} />
        <TopList
          title={t("Top directors")}
          rows={s.directors}
          unit={(n) => tn(n, "{n} movie", "{n} movies")}
          onClick={(id, name) => nav.go({ kind: "person", id, name })}
        />
        {year === "all" && years.length > 1 && (
          <div className="stat-box">
            <h3>{t("By year")}</h3>
            {years.map((y) => {
              const ys = summarize(watches.filter((w) => new Date(w.at).getFullYear() === y), details);
              return (
                <button key={y} className="stat-row link" onClick={() => setYear(y)}>
                  <span>{y}</span>
                  <span className="muted small">
                    {tn(ys.movies, "{n} movie", "{n} movies")} · {Math.round(ys.minutes / 60)} h{ys.genres[0] ? ` · ${ys.genres[0].name}` : ""}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {year !== "all" && (
        <section className="recap">
          <h2>{t("{y} recap", { y: year })}</h2>
          <p>
            {t("You watched {m} and {e}, about {h} hours.", {
              m: tn(s.movies, "{n} movie", "{n} movies"),
              e: tn(s.episodes, "{n} episode", "{n} episodes"),
              h: Math.round(s.minutes / 60),
            })}{" "}
            {s.genres[0] && t("Your genre of the year: {g}.", { g: s.genres[0].name })}{" "}
            {s.longest && t("Longest: {title} ({min} min).", { title: s.longest.title, min: s.longest.runtime ?? 0 })}
          </p>
          {favourites.length > 0 && (
            <>
              <h3>{t("Your favourites")}</h3>
              <ScrollRow>
                {favourites.map((m) => (
                  <button key={m.id} className="poster-btn" onClick={() => nav.go({ kind: "id", id: m.id })}>
                    {m.posterUrl ? <img src={m.posterUrl} alt="" /> : <div className="noposter"><Icon name="film" size={24} /></div>}
                    <span className="pt">{m.title}</span>
                  </button>
                ))}
              </ScrollRow>
            </>
          )}
        </section>
      )}
    </div>
  );
}

const key = (w: Watch) => `${w.tv ? "tv" : "m"}${w.id}`;

function summarize(ws: Watch[], details: Map<string, TmdbItem>) {
  let minutes = 0;
  let movies = 0;
  let episodes = 0;
  let yearSum = 0;
  let yearN = 0;
  let longest: TmdbItem | null = null;
  const genres = new Map<string, number>();
  const directors = new Map<number, { name: string; n: number }>();
  for (const w of ws) {
    const d = details.get(key(w));
    if (w.tv) {
      episodes += w.episodes;
      minutes += w.episodes * (d?.runtime ?? 40);
    } else {
      movies += 1;
      minutes += d?.runtime ?? 110;
      if (d?.year) {
        yearSum += d.year;
        yearN += 1;
      }
      if (d?.runtime && (!longest || d.runtime > (longest.runtime ?? 0))) longest = d;
      for (const c of d?.crew ?? [])
        if (c.job === "Director") directors.set(c.id, { name: c.name, n: (directors.get(c.id)?.n ?? 0) + 1 });
    }
    const gs = d?.genreRefs?.length ? d.genreRefs.map((g) => g.name) : (d?.genres ?? []);
    for (const g of gs) genres.set(g, (genres.get(g) ?? 0) + 1);
  }
  const top = <T,>(m: [T, number][]) => m.sort((a, b) => b[1] - a[1]).slice(0, 6);
  return {
    minutes,
    movies,
    episodes,
    avgYear: yearN ? Math.round(yearSum / yearN) : null,
    longest,
    genres: top([...genres]).map(([name, n]) => ({ id: 0, name, n })),
    directors: top([...directors].map(([id, v]) => [{ id, name: v.name }, v.n] as [{ id: number; name: string }, number])).map(
      ([p, n]) => ({ ...p, n }),
    ),
  };
}

function Stat({ big, label }: { big: string; label: string }) {
  return (
    <div className="stat-card">
      <div className="stat-big">{big}</div>
      <div className="muted small">{label}</div>
    </div>
  );
}

function TopList({
  title,
  rows,
  unit,
  onClick,
}: {
  title: string;
  rows: { id: number; name: string; n: number }[];
  unit: (n: number) => string;
  onClick?: (id: number, name: string) => void;
}) {
  const max = rows[0]?.n ?? 1;
  return (
    <div className="stat-box">
      <h3>{title}</h3>
      {!rows.length && <div className="muted small">–</div>}
      {rows.map((r) => (
        <div key={`${r.id}-${r.name}`} className="stat-row">
          {onClick ? (
            <button className="link" onClick={() => onClick(r.id, r.name)}>{r.name}</button>
          ) : (
            <span>{r.name}</span>
          )}
          <span className="stat-bar"><span style={{ width: `${(r.n / max) * 100}%` }} /></span>
          <span className="muted small">{unit(r.n)}</span>
        </div>
      ))}
    </div>
  );
}
