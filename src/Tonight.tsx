import { useContext, useRef, useState } from "react";
import { api, formatSize, MovieHit, TmdbItem } from "./api";
import { t, tn } from "./i18n";
import { endsAt, LibCtx } from "./LibraryView";
import { formatRuntime } from "./MovieView";
import { useNav } from "./nav";
import { describe, Prefs, rankReleases, Ranked } from "./rank";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import { queriesFor, searchReleases } from "./useReleaseSearch";

// Moods map to TMDB genre ids (any of them).
const MOODS: { key: string; label: string; genres: number[] }[] = [
  { key: "any", label: "Surprise me", genres: [] },
  { key: "laugh", label: "😂 Laugh", genres: [35] },
  { key: "thrill", label: "😬 Thrill", genres: [53, 80, 9648] },
  { key: "action", label: "💥 Action", genres: [28, 12] },
  { key: "feel", label: "🥰 Feel-good", genres: [10749, 10751, 10402] },
  { key: "scary", label: "👻 Scary", genres: [27] },
  { key: "think", label: "🧠 Mind-bending", genres: [878, 9648] },
  { key: "cry", label: "😢 Drama", genres: [18] },
  { key: "anim", label: "🎨 Animation", genres: [16] },
];
const RUNTIMES = [90, 105, 120, 150, 0];
const WANT = 3;
const CANDIDATES = 9;

interface Pick {
  movie: TmdbItem;
  best: Ranked;
}

/** Pick a mood and how long you have; get 3 movies with a quick-to-start release. */
export default function Tonight() {
  const { prefs } = useContext(LibCtx);
  const fb = useFeedbackCtx();
  const { items, refresh } = useDownloadsCtx();
  const nav = useNav();
  const [open, setOpen] = useState(false);
  const [mood, setMood] = useState("any");
  const [maxMin, setMaxMin] = useState(120);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(0);
  const [picks, setPicks] = useState<Pick[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<Record<number, string>>({});
  const run = useRef(0);

  async function find() {
    if (!prefs) return;
    const id = ++run.current;
    setBusy(true);
    setPicks([]);
    setChecked(0);
    setError(null);
    try {
      const genres = MOODS.find((m) => m.key === mood)!.genres;
      const owned = new Set(items.map((d) => d.meta?.tmdbId).filter(Boolean));
      const skip = (m: MovieHit) => owned.has(m.id) || fb.hidden(m.id) || fb.isSeen(m.id);
      const pages = await Promise.all([1, 2].map((p) => api.tmdbTonight(genres, maxMin || null, p).catch(() => null)));
      const all = pages.flatMap((p) => p?.results ?? []);
      const pool = all.filter((m, i) => !skip(m) && all.findIndex((x) => x.id === m.id) === i);
      // A bit of variety: shuffle the most popular few dozen.
      const cands = shuffle(pool.slice(0, 30)).slice(0, CANDIDATES);
      if (!cands.length) throw new Error(t("No movie matches. Try another mood or more time."));
      const fast: Prefs = { ...prefs, sizeMode: "fastest" };
      const found: Pick[] = [];
      // Two at a time: qBittorrent allows only a few searches at once.
      for (let i = 0; i < cands.length && found.length < WANT; i += 2) {
        const batch = await Promise.all(cands.slice(i, i + 2).map((c) => check(c.id, fast)));
        if (run.current !== id) return;
        setChecked((n) => n + batch.length);
        for (const p of batch) if (p && found.length < WANT) found.push(p);
        setPicks([...found].sort((a, b) => b.best.nbSeeders - a.best.nbSeeders));
      }
      if (!found.length) setError(t("No quick-to-start release found for these. Try again or another mood."));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (run.current === id) setBusy(false);
    }
  }

  async function check(id: number, fast: Prefs): Promise<Pick | null> {
    try {
      const movie = await api.tmdbMovie(id);
      if (maxMin && movie.runtime && movie.runtime > maxMin) return null;
      const results = await searchReleases(queriesFor(movie), undefined, 30_000).done;
      const best = rankReleases(results, movie, fast).ranked[0];
      return best && best.nbSeeders >= 5 ? { movie, best } : null;
    } catch {
      return null;
    }
  }

  async function start(p: Pick) {
    if (!prefs) return;
    setError(null);
    try {
      const m = p.movie;
      const hash = await api.startDownload(p.best.fileUrl, p.best.engineName ?? null, {
        tmdbId: m.id,
        title: m.title,
        year: m.year,
        posterUrl: m.posterUrl,
        backdropUrl: m.backdropUrl,
        runtime: m.runtime,
        releaseName: p.best.fileName,
        audioLanguage: prefs.audioLanguage,
        subtitleLanguage: prefs.subtitleLanguage,
        certification: m.certification,
      });
      setStarted((s) => ({ ...s, [m.id]: hash }));
      refresh();
    } catch (e) {
      setError(t("Couldn't start the download: {e}", { e: String(e) }));
    }
  }

  if (!open)
    return (
      <button className="tonight-open" onClick={() => setOpen(true)}>
        <span className="tonight-icon">🍿</span>
        <span>
          <b>{t("What should I watch tonight?")}</b>
          <small>{t("Pick a mood and how much time you have: 3 movies that can start right away.")}</small>
        </span>
      </button>
    );

  return (
    <section className="tonight">
      <div className="tonight-head">
        <h2>🍿 {t("Tonight")}</h2>
        <button className="ghost sm" onClick={() => setOpen(false)}>{t("Close")}</button>
      </div>
      <div className="chips">
        {MOODS.map((m) => (
          <button key={m.key} className={`chip ${mood === m.key ? "on" : ""}`} onClick={() => setMood(m.key)}>{t(m.label)}</button>
        ))}
      </div>
      <div className="tonight-controls">
        <span className="muted small">{t("I have")}</span>
        <div className="chips">
          {RUNTIMES.map((r) => (
            <button key={r} className={`chip ${maxMin === r ? "on" : ""}`} onClick={() => setMaxMin(r)}>
              {r ? t("up to {t}", { t: formatRuntime(r) }) : t("all night")}
            </button>
          ))}
        </div>
        <button disabled={busy || !prefs} onClick={find}>{busy ? t("Looking…") : picks ? t("Find others") : t("Find 3 movies")}</button>
      </div>
      {busy && (
        <div className="muted small">
          {t("Checking releases with your plugins… {n} movies checked", { n: checked })}
        </div>
      )}
      {error && <div className="error small">{error}</div>}
      {picks && picks.length > 0 && (
        <div className="tonight-picks">
          {picks.map((p) => (
            <div key={p.movie.id} className="tonight-pick">
              <button className="poster-btn" onClick={() => nav.go({ kind: "id", id: p.movie.id })}>
                {p.movie.posterUrl ? <img src={p.movie.posterUrl} alt="" /> : <div className="noposter">🎬</div>}
              </button>
              <div className="tonight-info">
                <div className="tonight-title">
                  {p.movie.title} {p.movie.year && <span className="muted">({p.movie.year})</span>}
                </div>
                <div className="muted small">
                  {[p.movie.certification, p.movie.runtime ? formatRuntime(p.movie.runtime) : null, p.movie.voteAverage ? `★ ${p.movie.voteAverage.toFixed(1)}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                  {p.movie.runtime ? ` · ${t("ends ~{t}", { t: endsAt(p.movie.runtime + 5) })}` : ""}
                </div>
                <div className="tonight-overview small">{p.movie.overview}</div>
                <div className="muted small">
                  {describe(p.best)} · {formatSize(p.best.fileSize)} · {tn(p.best.nbSeeders, "{n} seed", "{n} seeds")}
                </div>
                {started[p.movie.id] ? (
                  <button className="ghost sm" onClick={() => nav.go({ kind: "id", id: p.movie.id })}>{t("Downloading: open")} →</button>
                ) : (
                  <button className="play-cta small-cta" onClick={() => start(p)}>▶ {t("Download & play")}</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="muted small">
        {t("Picks are well-rated movies out on digital/Blu-ray that you haven't seen. The release is chosen with “Fastest to start”: an estimate from seeders.")}
      </p>
    </section>
  );
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
