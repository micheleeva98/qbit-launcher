import { useContext, useEffect, useRef, useState } from "react";
import { api, formatSize, MovieHit, SearchResult, TmdbItem } from "./api";
import { t, tn } from "./i18n";
import { endsAt, LibCtx } from "./LibraryView";
import { formatRuntime } from "./MovieView";
import { useNav } from "./nav";
import { describe, Prefs, rankReleases, Ranked } from "./rank";
import { useDownloadsCtx } from "./useDownloads";
import { useFeedbackCtx } from "./useFeedback";
import { SuggestionActions } from "./Posters";
import { queriesFor, SearchHandle, searchReleases } from "./useReleaseSearch";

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
/** a release needs this many seeders to count as quick to start */
const MIN_SEEDS = 5;
/** stop searching early once the best release has this many seeders… */
const GOOD_SEEDS = 20;
/** …but give the plugins at least this long to answer */
const EARLY_MS = 4_000;
/** hard cap per movie (was 30 s) */
const SEARCH_MS = 15_000;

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
  /** candidates not checked yet, for replacing a pick you dismissed */
  const spare = useRef<MovieHit[]>([]);
  const searchCfg = useRef<{ fast: Prefs; bothTitles: boolean } | null>(null);
  const replacing = useRef(new Set<number>());
  const [refilling, setRefilling] = useState(0);

  async function find() {
    if (!prefs) return;
    const id = ++run.current;
    stopAll();
    setBusy(true);
    setPicks([]);
    setChecked(0);
    setError(null);
    try {
      const genres = MOODS.find((m) => m.key === mood)!.genres;
      const owned = new Set(items.map((d) => d.meta?.tmdbId).filter(Boolean));
      const skip = (m: MovieHit) => owned.has(m.id) || fb.hidden(m.id) || fb.isSeen(m.id);
      const pages = await Promise.all([1, 2].map((p) => api.tmdbTonight(genres, maxMin || null, p).catch(() => null)));
      if (run.current !== id) return;
      const all = pages.flatMap((p) => p?.results ?? []);
      const pool = all.filter((m, i) => !skip(m) && all.findIndex((x) => x.id === m.id) === i);
      // A bit of variety: shuffle the most popular few dozen.
      const shuffled = shuffle(pool.slice(0, 30));
      const queue = shuffled.slice(0, CANDIDATES);
      spare.current = shuffled.slice(CANDIDATES);
      if (!queue.length) throw new Error(t("No movie matches. Try another mood or more time."));
      const fast: Prefs = { ...prefs, sizeMode: "fastest" };
      // Non-English audio also needs the localized title (dubbed releases use it).
      const bothTitles = prefs.audioLanguage !== "any" && prefs.audioLanguage !== "en";
      searchCfg.current = { fast, bothTitles };
      const found: Pick[] = [];
      // Parallel workers, each checking one movie at a time. qBittorrent runs
      // at most 5 searches at once, so stay at 3-4 to leave room for yours.
      const worker = async () => {
        while (found.length < WANT && run.current === id) {
          const c = queue.shift();
          if (!c) return;
          const p = await check(c.id, fast, bothTitles, id);
          if (run.current !== id) return;
          setChecked((n) => n + 1);
          if (p && found.length < WANT) {
            found.push(p);
            setPicks([...found].sort((a, b) => b.best.nbSeeders - a.best.nbSeeders));
            if (found.length === WANT) stopAll(); // no need to finish the others
          }
        }
      };
      await Promise.all(Array.from({ length: bothTitles ? 2 : 3 }, worker));
      if (run.current !== id) return;
      if (!found.length) setError(t("No quick-to-start release found for these. Try again or another mood."));
    } catch (e) {
      if (run.current === id) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (run.current === id) setBusy(false);
    }
  }

  /** Searches running for the current "Find", so closing or re-running stops them. */
  const searches = useRef(new Set<() => void>());
  function stopAll() {
    for (const abort of [...searches.current]) abort();
    searches.current.clear();
  }
  useEffect(() => stopAll, []);

  /**
   * Is there a quick-to-start release? Stops as soon as one is clearly good
   * enough instead of waiting for every plugin (the slow ones time out).
   */
  async function check(tmdbId: number, fast: Prefs, bothTitles: boolean, runId: number): Promise<Pick | null> {
    try {
      const movie = await api.tmdbMovie(tmdbId);
      if (maxMin && movie.runtime && movie.runtime > maxMin) return null;
      if (run.current !== runId) return null;
      const queries = queriesFor(movie);
      const results: SearchResult[] = [];
      const started = Date.now();
      return await new Promise<Pick | null>((resolve) => {
        let settled = false;
        let h: SearchHandle | undefined;
        const settle = (p: Pick | null) => {
          if (settled) return;
          settled = true;
          searches.current.delete(abort);
          h?.cancel();
          resolve(p);
        };
        const abort = () => settle(null);
        const finish = (all: SearchResult[]) => {
          const best = rankReleases(all, movie, fast).ranked[0];
          settle(best && best.nbSeeders >= MIN_SEEDS ? { movie, best } : null);
        };
        searches.current.add(abort);
        h = searchReleases(
          bothTitles ? queries : queries.slice(0, 1),
          (batch) => {
            results.push(...batch);
            if (Date.now() - started < EARLY_MS) return;
            const best = rankReleases(results, movie, fast).ranked[0];
            if (best && best.nbSeeders >= GOOD_SEEDS) finish(results);
          },
          SEARCH_MS,
        );
        // Re-check at EARLY_MS even if no new batch arrives right then.
        window.setTimeout(() => {
          const best = rankReleases(results, movie, fast).ranked[0];
          if (best && best.nbSeeders >= GOOD_SEEDS) finish(results);
        }, EARLY_MS + 100);
        h.done.then(finish, () => finish(results));
      });
    } catch {
      return null;
    }
  }

  /** A pick you marked Seen (and rated) or Not interested: swap it for the
   * next candidate that has a quick-to-start release. */
  async function replace(movieId: number) {
    if (replacing.current.has(movieId) || !searchCfg.current) return;
    replacing.current.add(movieId);
    setPicks((ps) => ps?.filter((x) => x.movie.id !== movieId) ?? null);
    const id = run.current;
    const { fast, bothTitles } = searchCfg.current;
    setRefilling((n) => n + 1);
    try {
      const owned = new Set(items.map((d) => d.meta?.tmdbId).filter(Boolean));
      while (spare.current.length && run.current === id) {
        const c = spare.current.shift()!;
        if (owned.has(c.id) || fb.hidden(c.id) || fb.isSeen(c.id)) continue;
        const p = await check(c.id, fast, bothTitles, id);
        if (p && run.current === id) {
          setPicks((ps) => (ps && !ps.some((x) => x.movie.id === p.movie.id) ? [...ps, p] : ps));
          return;
        }
      }
    } finally {
      setRefilling((n) => n - 1);
    }
  }
  // Seen + rated, or Not interested: the feedback hides it, so replace it.
  useEffect(() => {
    for (const p of picks ?? []) if (fb.hidden(p.movie.id)) replace(p.movie.id);
  });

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
        <button
          className="ghost sm"
          onClick={() => {
            run.current++;
            stopAll();
            setBusy(false);
            setOpen(false);
          }}
        >
          {t("Close")}
        </button>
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
      {refilling > 0 && <div className="muted small">{t("Finding another movie…")}</div>}
      {!busy && !refilling && picks && picks.length < WANT && picks.length > 0 && spare.current.length === 0 && (
        <div className="muted small">{t("No more quick-to-start movies for this mood. Press Find others for a new batch.")}</div>
      )}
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
                {!started[p.movie.id] && <SuggestionActions m={toHit(p.movie)} />}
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

/** The few MovieHit fields the feedback store keeps. */
function toHit(m: TmdbItem): MovieHit {
  return { id: m.id, title: m.title, originalTitle: m.originalTitle, year: m.year, posterUrl: m.posterUrl, overview: m.overview, popularity: 0, voteCount: 0 };
}

function shuffle<T>(a: T[]): T[] {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}
