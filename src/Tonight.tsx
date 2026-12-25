import { searchMovies } from "./findTitle";
import { Icon } from "./Icon";
import { useContext, useEffect, useRef, useState } from "react";
import { api, formatSize, MovieHit, SearchResult, TmdbItem, today, WatchItem } from "./api";
import { t, tn } from "./i18n";
import { endsAt, LibCtx } from "./LibraryView";
import { formatRuntime } from "./MovieView";
import { useNav } from "./nav";
import { describe, Prefs, rankReleases, Ranked } from "./rank";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { FeedbackState, useFeedbackCtx } from "./useFeedback";
import { SuggestionActions } from "./Posters";
import { useMovieMenu } from "./ContextMenu";
import { queriesFor, SearchHandle, searchesIdle, searchReleases } from "./useReleaseSearch";
import { useWatchlistCtx } from "./useWatchlist";
import { fillPages } from "./fill";
import { tasteProfileAll } from "./profile";
import { buildTaste, fitsMood, Mood, moodFocus, recentlyShown, rememberShown } from "./taste";
import {
  isWildcard,
  safeRank,
  WILD_MIN_RATING,
  wildGenre,
  cachedRelease,
  cacheRelease,
  Feature,
  learn,
  LikeMod,
  likeFits,
  loadLearned,
  minutesUntil,
  Profile,
  scoreMovie,
} from "./tonightEngine";
import { useStored } from "./stored";

const MOODS: Mood[] = [
  { key: "any", label: "Surprise me", genres: [] },
  { key: "laugh", label: "Laugh", genres: [35], without: [16] },
  { key: "thrill", label: "Thrill", genres: [53, 80, 9648], without: [16] },
  { key: "action", label: "Action", genres: [28, 12], without: [16] },
  { key: "feel", label: "Feel-good", genres: [10749, 10751, 10402] },
  { key: "scary", label: "Scary", genres: [27], without: [16] },
  { key: "think", label: "Mind-bending", genres: [878, 9648], without: [16] },
  { key: "cry", label: "Drama", genres: [18], without: [16] },
  { key: "anim", label: "Animation", genres: [16] },
  { key: "short", label: "Short & light", genres: [35, 10751, 16], maxRuntime: 100 },
  { key: "gem", label: "Hidden gem", genres: [], gem: true },
  { key: "new", label: "Something new", genres: [], sinceDays: 730 },
];
const RUNTIMES = [90, 105, 120, 150, 0];
const LIKE_MODS: [LikeMod, string][] = [
  ["shorter", "shorter"],
  ["lighter", "lighter"],
  ["darker", "darker"],
  ["newer", "newer"],
  ["older", "older"],
];
/** 2 safe picks + 1 wilder one */
const SAFE = 2;
const WILD = 1;
const WANT = SAFE + WILD;
/** most movies searched with the plugins per "Find" (cached checks and filtered-out movies don't count) */
const SEARCH_BUDGET = 14;
/** movies whose details are fetched and scored per "Find" */
const MAX_CANDIDATES = 60;
/** of those, at most this many from your watchlist: a long one mustn't crowd out the rest */
const MAX_WATCHLIST = 15;
/** a release needs this many seeders to count as quick to start */
const MIN_SEEDS = 5;
/** stop searching early once the best release has this many seeders… */
const GOOD_SEEDS = 20;
/** …but give the plugins at least this long to answer */
const EARLY_MS = 4_000;
/** hard cap per movie */
const SEARCH_MS = 15_000;

type Kind = "watchlist" | "safe" | "wild";
interface Pick {
  movie: TmdbItem;
  best: Ranked;
  kind: Kind;
  why: string;
}
interface Candidate {
  movie: TmdbItem;
  score: number;
  because: Feature | null;
}

/** The prefs that decide which release wins (cache key for background checks). */
export const prefsKey = (p: Prefs) => JSON.stringify({ ...p, sizeMode: "fastest" });

/**
 * Is there a quick-to-start release? Stops as soon as one is clearly good
 * enough instead of waiting for every plugin (the slow ones time out).
 * `track` gets an abort function while the search runs.
 */
export function quickRelease(
  movie: TmdbItem,
  fast: Prefs,
  bothTitles: boolean,
  track: (abort: (() => void) | null) => void,
): Promise<Ranked | null | undefined> {
  const queries = queriesFor(movie);
  const results: SearchResult[] = [];
  const started = Date.now();
  // undefined = stopped before the answer: not a "nothing found" to remember
  return new Promise<Ranked | null | undefined>((resolve) => {
    let settled = false;
    let h: SearchHandle | undefined;
    let timer: number | undefined;
    const settle = (best: Ranked | null | undefined) => {
      if (settled) return;
      settled = true;
      track(null);
      window.clearTimeout(timer);
      h?.cancel();
      resolve(best);
    };
    const finish = (all: SearchResult[]) => {
      const best = rankReleases(all, movie, fast).ranked[0];
      settle(best && best.nbSeeders >= MIN_SEEDS ? best : null);
    };
    const goodEnough = () => {
      const best = rankReleases(results, movie, fast).ranked[0];
      if (best && best.nbSeeders >= GOOD_SEEDS) finish(results);
    };
    track(() => settle(undefined));
    h = searchReleases(
      bothTitles ? queries : queries.slice(0, 1),
      (batch) => {
        results.push(...batch);
        if (Date.now() - started >= EARLY_MS) goodEnough();
      },
      SEARCH_MS,
    );
    // Re-check at EARLY_MS even if no new batch arrives right then.
    timer = window.setTimeout(goodEnough, EARLY_MS + 100);
    h.done.then(finish, () => finish(results));
  });
}

/** Details for many movies, a few at a time (TMDB answers are cached by the app). */
async function details(ids: number[], alive: () => boolean): Promise<TmdbItem[]> {
  const out: TmdbItem[] = [];
  const queue = [...ids];
  const worker = async () => {
    while (queue.length && alive()) {
      const id = queue.shift()!;
      const m = await api.tmdbMovie(id).catch(() => null);
      if (m) out.push(m);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out;
}

const shuffled = <T,>(xs: T[]): T[] => xs.map((x) => [Math.random(), x] as const).sort((a, b) => a[0] - b[0]).map(([, x]) => x);

/** Saved films that suit the mood, in random order, the ones shown lately last. */
async function watchlistFor(mood: Mood, ids: number[], recent: Set<number>): Promise<number[]> {
  const facts = ids.length && (mood.genres.length || mood.without) ? await api.tmdbFilmFacts(ids).catch(() => null) : null;
  const suits = (id: number) => {
    const g = facts?.[id]?.genreRefs.map((x) => x.id);
    return !g || ((!mood.genres.length || g.some((x) => mood.genres.includes(x))) && !g.some((x) => mood.without?.includes(x)));
  };
  const order = shuffled(ids.filter(suits));
  return [...order.filter((x) => !recent.has(x)), ...order.filter((x) => recent.has(x))].slice(0, MAX_WATCHLIST);
}

/** Your taste profile from every film you rated or watched (see profile.ts). */
async function tasteProfile(
  items: DownloadView[],
  watchlist: WatchItem[],
  feedback: FeedbackState | null,
  _alive: () => boolean,
): Promise<{ profile: Profile; seeds: ReturnType<typeof buildTaste> }> {
  const full = await tasteProfileAll(items, watchlist, feedback);
  // Recommendation seeds picked across your genres from the whole history.
  return { profile: full.profile, seeds: { ...full.taste, seeds: full.seeds.length ? full.seeds : full.taste.seeds } };
}

function reason(c: Candidate, kind: Kind, profile: Profile, likeTitle: string | null): string {
  if (kind === "watchlist") return t("On your watchlist");
  if (kind === "wild") {
    const g = wildGenre(c.movie, profile);
    return g ? t("Something different: {g}", { g }) : t("Something different");
  }
  if (likeTitle) return t("Like {x}", { x: likeTitle });
  const f = c.because;
  if (!f) return t("Popular right now");
  if (f.kind === "director") return t("Directed by {x}", { x: f.name });
  if (f.kind === "cast") return t("With {x}", { x: f.name });
  if (f.kind === "keyword") return t("Because you like “{x}” movies", { x: f.name });
  return t("Because you like {x}", { x: f.name });
}

/**
 * Background pre-check: while nothing else is searching, check releases for
 * your likely picks every few hours and cache them for a day, so Tonight can
 * show picks without waiting. Rendered once in the app shell.
 */
export function TonightPrecheck() {
  const { prefs } = useContext(LibCtx);
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  const watchlist = useWatchlistCtx();
  const latest = useRef({ prefs, fb, items, watchlist });
  latest.current = { prefs, fb, items, watchlist };
  useEffect(() => {
    let stopped = false;
    let abort: (() => void) | null = null;
    const FIRST_MS = 2 * 60_000;
    const EVERY_MS = 3 * 3600_000;
    const PER_ROUND = 8;
    const round = async () => {
      const { prefs, fb, items, watchlist } = latest.current;
      if (!prefs || !fb.data || !searchesIdle()) return;
      const alive = () => !stopped;
      const { profile, seeds } = await tasteProfile(items, watchlist.items, fb.data, alive);
      const [recs, popular] = await Promise.all([
        seeds.seeds.some((s) => s.weight > 0) ? api.tmdbRecommend(seeds.seeds, seeds.exclude, 30).catch(() => [] as MovieHit[]) : Promise.resolve([] as MovieHit[]),
        fillPages((p) => api.tmdbTonight([], null, p).then((x) => x.results), (m) => !fb.hidden(m.id) && !fb.isSeen(m.id), 20, 5),
      ]);
      const owned = new Set(items.map((d) => d.meta?.tmdbId).filter(Boolean));
      const key = prefsKey(prefs);
      const ids = [...new Set([...shuffled(watchlist.items.map((w) => w.tmdbId).filter((x) => !fb.isSeen(x))).slice(0, 10), ...recs.map((m) => m.id), ...popular.map((m) => m.id)])].filter(
        (id) => !owned.has(id) && !fb.hidden(id) && !fb.isSeen(id) && !cachedRelease(id, key),
      );
      const movies = await details(ids.slice(0, 30), alive);
      const ranked = movies.map((m) => ({ m, s: scoreMovie(profile, m).score })).sort((a, b) => b.s - a.s);
      const fast: Prefs = { ...prefs, sizeMode: "fastest" };
      const bothTitles = prefs.audioLanguage !== "any" && prefs.audioLanguage !== "en";
      for (const { m } of ranked.slice(0, PER_ROUND)) {
        // Step aside as soon as you (or anything else) starts searching.
        if (stopped || !searchesIdle()) return;
        const best = await quickRelease(m, fast, bothTitles, (a) => (abort = a));
        if (stopped || best === undefined) return;
        cacheRelease(m.id, key, best);
      }
    };
    const run = () => round().catch(() => {});
    const first = window.setTimeout(run, FIRST_MS);
    const every = window.setInterval(run, EVERY_MS);
    return () => {
      stopped = true;
      window.clearTimeout(first);
      window.clearInterval(every);
      (abort as (() => void) | null)?.();
    };
  }, []);
  return null;
}

/** Pick a mood and how long you have; get 2 safe picks and 1 wilder one that can start right away. */
export default function Tonight() {
  const { prefs } = useContext(LibCtx);
  const fb = useFeedbackCtx();
  const { items, refresh } = useDownloadsCtx();
  const watchlist = useWatchlistCtx();
  const nav = useNav();
  const menu = useMovieMenu();
  const [open, setOpen] = useState(false);
  const [mood, setMood] = useState("any");
  const [maxMin, setMaxMin] = useState(120);
  const [timeMode, setTimeMode] = useState<"have" | "by">("have");
  const [finishBy, setFinishBy] = useStored("tonight.finishBy", "23:30");
  const [like, setLike] = useState<TmdbItem | null>(null);
  const [mods, setMods] = useState<LikeMod[]>([]);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<"taste" | "search" | null>(null);
  const [checked, setChecked] = useState(0);
  const [picks, setPicks] = useState<Pick[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<Record<number, string>>({});
  const [refilling, setRefilling] = useState(0);
  const run = useRef(0);
  /** candidates not checked yet, per kind, for replacing a pick you dismiss */
  const queues = useRef<Record<Kind, Candidate[]>>({ watchlist: [], safe: [], wild: [] });
  const ctx = useRef<{ fast: Prefs; bothTitles: boolean; profile: Profile; likeTitle: string | null } | null>(null);
  const taken = useRef(new Set<number>());
  const replacing = useRef(new Set<number>());
  const learnedHidden = useRef(new Set<number>());
  /** searches running for the current "Find", so closing or re-running stops them */
  const searches = useRef(new Set<() => void>());

  const minutes = timeMode === "by" ? minutesUntil(finishBy) : maxMin;

  function stopAll() {
    for (const abort of [...searches.current]) abort();
    searches.current.clear();
  }
  useEffect(() => stopAll, []);

  /** cached answer, or a plugin search (which uses up the budget) */
  async function check(c: Candidate, runId: number, takeBudget: () => boolean = () => true): Promise<Ranked | null | "skip" | "nobudget"> {
    const { fast, bothTitles } = ctx.current!;
    const key = prefsKey(fast);
    const hit = cachedRelease(c.movie.id, key);
    if (hit) return hit.best ?? "skip";
    if (!takeBudget()) return "nobudget";
    let mine: (() => void) | null = null;
    const best = await quickRelease(c.movie, fast, bothTitles, (a) => {
      if (mine) searches.current.delete(mine);
      mine = a;
      if (a) searches.current.add(a);
    });
    if (run.current !== runId || best === undefined) return null;
    cacheRelease(c.movie.id, key, best);
    return best;
  }

  /** take the next candidate of a kind and check it; null when that queue is empty */
  async function nextFrom(kind: Kind, runId: number, takeBudget?: () => boolean): Promise<Pick | null | "empty"> {
    const q = queues.current[kind];
    while (q.length && run.current === runId) {
      const c = q.shift()!;
      if (taken.current.has(c.movie.id)) continue;
      taken.current.add(c.movie.id);
      const best = await check(c, runId, takeBudget);
      if (run.current !== runId) return null;
      if (best === "nobudget") {
        // out of searches: leave it for a later replacement
        taken.current.delete(c.movie.id);
        q.unshift(c);
        return null;
      }
      if (best === "skip") continue;
      setChecked((n) => n + 1);
      if (!best) continue;
      return { movie: c.movie, best, kind, why: reason(c, kind, ctx.current!.profile, ctx.current!.likeTitle) };
    }
    return "empty";
  }

  async function find() {
    if (!prefs) return;
    // Asked for others without starting any: nudge away from those.
    if (picks?.length && !picks.some((p) => started[p.movie.id])) for (const p of picks) learn(p.movie, "skipped");
    const id = ++run.current;
    const alive = () => run.current === id;
    stopAll();
    setBusy(true);
    setStage("taste");
    setPicks([]);
    setChecked(0);
    setError(null);
    taken.current = new Set();
    try {
      const md = MOODS.find((m) => m.key === mood)!;
      const owned = new Set(items.map((d) => d.meta?.tmdbId).filter(Boolean));
      const skip = (mid: number) => owned.has(mid) || fb.hidden(mid) || fb.isSeen(mid);
      const limit = like ? minutes : Math.min(minutes || Infinity, md.maxRuntime ?? Infinity);
      const since = md.sinceDays ? today(new Date(Date.now() - md.sinceDays * 86400_000)) : undefined;
      const lim = Number.isFinite(limit) && limit > 0 ? limit : null;
      const page = (p: number, gem?: boolean) => api.tmdbTonight(md.genres, lim, p, { since, gem: gem ?? md.gem, without: md.without }).then((x) => x.results).catch(() => [] as MovieHit[]);

      const { profile, seeds: taste } = await tasteProfile(items, watchlist.items, fb.data, alive);
      if (!alive()) return;
      const [recs, popular, gems] = await Promise.all([
        // "Like X": that movie's recommendations; otherwise yours.
        like
          ? api.tmdbRecommend([{ id: like.id, title: like.title, weight: 1 }], taste.exclude, 40).catch(() => [] as MovieHit[])
          : taste.seeds.some((x) => x.weight > 0)
            ? api.tmdbRecommend(taste.seeds, taste.exclude, 40).catch(() => [] as MovieHit[])
            : Promise.resolve([] as MovieHit[]),
        // Pages until enough you haven't seen: a long watched list empties page 1.
        like ? Promise.resolve([] as MovieHit[]) : fillPages((p) => page(p), (m) => !skip(m.id), 30, 8),
        like ? Promise.resolve([] as MovieHit[]) : fillPages((p) => page(p, true), (m) => !skip(m.id), 15, 4),
      ]);
      if (!alive()) return;
      const recent = recentlyShown();
      const wl = like ? [] : await watchlistFor(md, watchlist.items.map((w) => w.tmdbId).filter((x) => !skip(x)), recent);
      if (!alive()) return;
      const ids = [...new Set([...wl, ...recs.map((m) => m.id), ...popular.slice(0, 30).map((m) => m.id), ...gems.slice(0, 15).map((m) => m.id)])]
        .filter((x) => !skip(x))
        .slice(0, MAX_CANDIDATES);
      const movies = await details(ids, alive);
      if (!alive()) return;
      const fits = (m: TmdbItem) =>
        m.mediaType !== "tv" && (like ? likeFits(m, like, mods) && (!lim || !m.runtime || m.runtime <= lim) : fitsMood(m, md, minutes));
      const recRank = new Map(recs.map((m, i) => [m.id, i]));
      const learned = loadLearned();
      const cands: Candidate[] = movies.filter(fits).map((m) => {
        const s = scoreMovie(profile, m, learned);
        // Recently shown: still possible, but behind the rest. Cached quick releases come first-ish (instant).
        const cached = cachedRelease(m.id, prefsKey({ ...prefs, sizeMode: "fastest" }))?.best ? 0.4 : 0;
        const rec = recRank.has(m.id) ? 0.6 * (1 - recRank.get(m.id)! / 40) : 0;
        // The mood comes first: a real comedy for "Laugh" beats a movie you'd
        // like that is only a bit funny (taste alone pulled in animation).
        const focus = like ? 0 : 1.5 * moodFocus(m, md);
        return { movie: m, score: s.score + rec + cached + focus - (recent.has(m.id) ? 3 : 0), because: s.because };
      });
      if (!cands.length) throw new Error(like ? t("Nothing like that fits. Try fewer “but…” options or more time.") : t("No movie matches. Try another mood or more time."));

      // Wildcard: well rated and outside the genres you clearly like (for
      // "Like X": the less obvious recommendations, in other genres than X).
      const gemIds = new Set(gems.map((g) => g.id));
      const isWild = (c: Candidate) =>
        like
          ? c.movie.voteAverage >= WILD_MIN_RATING &&
            (recRank.get(c.movie.id) ?? 99) >= 10 &&
            !c.movie.genreRefs.some((g) => like.genreRefs.some((x) => x.id === g.id))
          : isWildcard(c.movie, profile, gemIds.has(c.movie.id));
      const bySafe = (a: Candidate, b: Candidate) => safeRank(b.score, b.movie.voteAverage) - safeRank(a.score, a.movie.voteAverage);
      const wlSet = new Set(wl);
      queues.current = {
        watchlist: cands.filter((c) => wlSet.has(c.movie.id)).sort(bySafe),
        safe: cands.filter((c) => !wlSet.has(c.movie.id) && !isWild(c)).sort(bySafe),
        // best rated first; taste only breaks ties
        wild: cands.filter((c) => !wlSet.has(c.movie.id) && isWild(c)).sort((a, b) => b.movie.voteAverage - a.movie.voteAverage + (b.score - a.score) * 0.1),
      };
      const fast: Prefs = { ...prefs, sizeMode: "fastest" };
      // Non-English audio also needs the localized title (dubbed releases use it).
      const bothTitles = prefs.audioLanguage !== "any" && prefs.audioLanguage !== "en";
      ctx.current = { fast, bothTitles, profile, likeTitle: like?.title ?? null };
      setStage("search");

      const found: Pick[] = [];
      let budget = SEARCH_BUDGET;
      const take = () => budget-- > 0;
      let watchlistTried = false;
      const add = (p: Pick) => {
        found.push(p);
        rememberShown([p.movie.id]);
        // In the order found: the first pick shows up as soon as it's ready.
        setPicks([...found]);
      };
      // slots: a safe pick that filled the wildcard slot still counts for it
      // (and a wildcard that filled a safe slot counts for that one)
      let wildSlotUsed = 0;
      let wildSafeSwap = 0;
      const wilds = () => found.filter((p) => p.kind === "wild").length;
      const count = (k: "safe" | "wild") =>
        k === "wild" ? wilds() - wildSafeSwap + wildSlotUsed : found.length - wilds() - wildSlotUsed + wildSafeSwap;
      // One watchlist movie can take a safe slot; then safe picks; then any queue to fill up.
      const safeWorker = async () => {
        while (alive() && count("safe") < SAFE && budget > 0) {
          let p: Pick | null | "empty" = "empty";
          if (!watchlistTried) {
            watchlistTried = true;
            p = await nextFrom("watchlist", id, take);
          }
          if (p === "empty" || p === null) p = await nextFrom("safe", id, take);
          if (p === "empty") p = await nextFrom("wild", id, take);
          if (p === "empty" || !alive()) return;
          // labels stay honest: a wildcard taken here (no safe picks left) is still shown as one
          if (p && count("safe") < SAFE) {
            if (p.kind === "wild") wildSafeSwap++;
            add(p);
          }
        }
      };
      const wildWorker = async () => {
        while (alive() && count("wild") < WILD && budget > 0) {
          let p = await nextFrom("wild", id, take);
          if (p === "empty") p = await nextFrom("safe", id, take);
          if (p === "empty" || !alive()) return;
          // Nothing outside your taste starts quickly: fill the slot with a third safe pick, labelled as such.
          if (p && count("wild") < WILD) {
            if (p.kind !== "wild") wildSlotUsed++;
            add(p);
          }
        }
      };
      // qBittorrent runs at most 5 searches at once: 3 at a time leaves room for yours.
      await Promise.all(bothTitles ? [safeWorker(), wildWorker()] : [safeWorker(), safeWorker(), wildWorker()]);
      if (found.length >= WANT) stopAll();
      if (!alive()) return;
      if (!found.length) setError(t("No quick-to-start release found for these. Try again or another mood."));
    } catch (e) {
      if (alive()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (alive()) {
        setBusy(false);
        setStage(null);
      }
    }
  }

  /** A pick you marked Seen (and rated) or Not interested: swap it for the next of the same kind. */
  async function replace(p: Pick) {
    if (replacing.current.has(p.movie.id) || !ctx.current) return;
    replacing.current.add(p.movie.id);
    setPicks((ps) => ps?.filter((x) => x.movie.id !== p.movie.id) ?? null);
    const id = run.current;
    setRefilling((n) => n + 1);
    try {
      const order: Kind[] = p.kind === "wild" ? ["wild", "safe"] : ["safe", "wild"];
      for (const k of order) {
        const next = await nextFrom(k, id);
        if (next && next !== "empty" && run.current === id) {
          rememberShown([next.movie.id]);
          setPicks((ps) => (ps && !ps.some((x) => x.movie.id === next.movie.id) ? [...ps, next] : ps));
          return;
        }
      }
    } finally {
      setRefilling((n) => n - 1);
    }
  }
  // Seen + rated, or Not interested: the feedback hides it, so learn from it and replace it.
  useEffect(() => {
    for (const p of picks ?? [])
      if (fb.hidden(p.movie.id)) {
        if (!learnedHidden.current.has(p.movie.id) && fb.rating(p.movie.id) === "disliked") {
          learnedHidden.current.add(p.movie.id);
          learn(p.movie, "hidden");
        }
        replace(p);
      }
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
      learn(m, "started");
      setStarted((s) => ({ ...s, [m.id]: hash }));
      refresh();
    } catch (e) {
      setError(t("Couldn't start the download: {e}", { e: String(e) }));
    }
  }

  if (!open)
    return (
      <button className="tonight-open" onClick={() => setOpen(true)}>
        <span className="tonight-icon"><Icon name="popcorn" size={22} /></span>
        <span>
          <b>{t("What should I watch tonight?")}</b>
          <small>{t("Pick a mood and how much time you have: 3 movies that can start right away.")}</small>
        </span>
      </button>
    );

  const KIND_ORDER: Record<Kind, number> = { watchlist: 0, safe: 1, wild: 2 };
  const shown = [...(picks ?? [])].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  return (
    <section className="tonight">
      <div className="tonight-head">
        <h2>{t("Tonight")}</h2>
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
      <LikeBox like={like} onLike={(m) => { setLike(m); setMods([]); }} />
      {like ? (
        <div className="tonight-controls">
          <span className="muted small">{t("…but")}</span>
          <div className="chips">
            {LIKE_MODS.map(([k, label]) => (
              <button key={k} className={`chip ${mods.includes(k) ? "on" : ""}`} onClick={() => setMods(mods.includes(k) ? mods.filter((x) => x !== k) : [...mods, k])}>
                {t(label)}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="chips">
          {MOODS.map((m) => (
            <button key={m.key} className={`chip ${mood === m.key ? "on" : ""}`} onClick={() => setMood(m.key)}>{t(m.label)}</button>
          ))}
        </div>
      )}
      <div className="tonight-controls">
        <span className="muted small">{t("I have")}</span>
        <div className="chips">
          {RUNTIMES.map((r) => (
            <button key={r} className={`chip ${timeMode === "have" && maxMin === r ? "on" : ""}`} onClick={() => { setTimeMode("have"); setMaxMin(r); }}>
              {r ? t("up to {t}", { t: formatRuntime(r) }) : t("all night")}
            </button>
          ))}
          <button className={`chip ${timeMode === "by" ? "on" : ""}`} onClick={() => setTimeMode("by")}>{t("Finish by…")}</button>
        </div>
        {timeMode === "by" && (
          <span className="finish-by">
            <input type="time" value={finishBy} onChange={(e) => setFinishBy(e.target.value)} />
            <span className="muted small">{minutes > 0 ? t("≈ {t} for the movie", { t: formatRuntime(minutes) }) : t("no time left")}</span>
          </span>
        )}
        <button disabled={busy || !prefs || (timeMode === "by" && minutes < 60)} onClick={find}>
          {busy ? t("Looking…") : picks ? t("Find others") : t("Find 3 movies")}
        </button>
      </div>
      {busy && (
        <div className="muted small">
          {stage === "taste" ? t("Reading your taste…") : t("Checking releases with your plugins… {n} movies checked", { n: checked })}
        </div>
      )}
      {error && <div className="error small">{error}</div>}
      {refilling > 0 && <div className="muted small">{t("Finding another movie…")}</div>}
      {shown.length > 0 && (
        <div className="tonight-picks">
          {shown.map((p) => (
            <div key={p.movie.id} className={`tonight-pick kind-${p.kind}`} onContextMenu={(e) => menu(e, toHit(p.movie))}>
              <button className="poster-btn" onClick={() => nav.go({ kind: "id", id: p.movie.id })}>
                {p.movie.posterUrl ? <img src={p.movie.posterUrl} alt="" /> : <div className="noposter"><Icon name="film" size={24} /></div>}
              </button>
              <div className="tonight-info">
                <div className={`pick-kind ${p.kind}`}>
                  {p.kind === "wild" ? t("Wildcard") : p.kind === "watchlist" ? t("Watchlist") : t("Safe bet")}
                  <span className="pick-why">{p.why}</span>
                </div>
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
                  <button className="play-cta small-cta" onClick={() => start(p)}><Icon name="play" size={13} /> {t("Download & play")}</button>
                )}
                {!started[p.movie.id] && <SuggestionActions m={toHit(p.movie)} />}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="muted small">
        {t("Two safe picks from your taste (ratings, watched, watchlist) and one wildcard. Releases are chosen with “Fastest to start”: an estimate from seeders. Some are checked in the background so they show up instantly.")}
      </p>
    </section>
  );
}

/** "Like X but…": search a movie to base the picks on. */
function LikeBox({ like, onLike }: { like: TmdbItem | null; onLike: (m: TmdbItem | null) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<MovieHit[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) return setHits([]);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      searchMovies(text)
        .then((r) => !cancelled && setHits(r.slice(0, 6)))
        .catch(() => !cancelled && setHits([]));
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q]);
  if (like)
    return (
      <div className="like-box">
        <span className="chip on">
          {t("Like {x}", { x: like.title })}
          {like.year ? ` (${like.year})` : ""}
        </span>
        <button className="ghost xs" onClick={() => onLike(null)}>✕ {t("Back to moods")}</button>
      </div>
    );
  return (
    <div className="like-box">
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Or: something like… (type a movie)")} />
      {hits.length > 0 && (
        <div className="like-hits">
          {hits.map((h) => (
            <button
              key={h.id}
              className="ghost xs"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const m = await api.tmdbMovie(h.id).catch(() => null);
                setBusy(false);
                if (m) {
                  onLike(m);
                  setQ("");
                  setHits([]);
                }
              }}
            >
              {h.title}
              {h.year ? ` (${h.year})` : ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The few MovieHit fields the feedback store keeps. */
function toHit(m: TmdbItem): MovieHit {
  return { id: m.id, title: m.title, originalTitle: m.originalTitle, year: m.year, posterUrl: m.posterUrl, overview: m.overview, popularity: 0, voteCount: 0 };
}
