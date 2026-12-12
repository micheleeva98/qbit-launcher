/**
 * Tonight's brain: a taste profile from what you rated and watched, learned
 * nudges from which picks you start or skip, "finish by" maths, the
 * "Like X but…" filters, and a cache of releases checked in the background.
 * Pure functions (storage passed in) so they're testable.
 */
import type { NamedRef, TmdbItem } from "./api";
import type { Ranked } from "./rank";

type Store = Pick<Storage, "getItem" | "setItem">;
const ls = (): Store => localStorage;

export type Feature = { key: string; name: string; kind: "genre" | "keyword" | "director" | "cast" | "decade" };

/** How much each kind of feature counts in the profile. */
const KIND_WEIGHT: Record<Feature["kind"], number> = { genre: 1, keyword: 0.6, director: 1.5, cast: 0.5, decade: 0.4 };

/** The movie as features: genres, keywords, director(s), top 5 cast, decade. */
/** What features() reads: a full TmdbItem, or the cached film facts. */
export interface FeatureSource {
  genreRefs?: NamedRef[];
  keywords?: NamedRef[];
  crew?: { id: number; name: string; job: string }[];
  cast?: { id: number; name: string }[];
  year: number | null;
}

export function features(m: FeatureSource): Feature[] {
  const out: Feature[] = [];
  for (const g of m.genreRefs ?? []) out.push({ key: `g${g.id}`, name: g.name, kind: "genre" });
  for (const k of (m.keywords ?? []).slice(0, 15)) out.push({ key: `k${k.id}`, name: k.name, kind: "keyword" });
  for (const c of m.crew ?? []) if (c.job === "Director") out.push({ key: `d${c.id}`, name: c.name, kind: "director" });
  for (const c of (m.cast ?? []).slice(0, 5)) out.push({ key: `c${c.id}`, name: c.name, kind: "cast" });
  if (m.year) {
    const d = Math.floor(m.year / 10) * 10;
    out.push({ key: `y${d}`, name: `${d}s`, kind: "decade" });
  }
  return out;
}

export interface Profile {
  /** feature key → weight (positive = you like it) */
  w: Map<string, number>;
  names: Map<string, Feature>;
  /** genre ids you like most, best first */
  topGenres: number[];
  /** every genre you clearly like (at least a quarter of your favourite's weight) */
  likedGenres: number[];
}

/**
 * Taste profile from seed movies (weight from the recommendation seeds:
 * watched/liked > 0, disliked < 0) plus what Tonight learned.
 */
/** Seeds add up to at most this much weight, so 2,000 rated films don't drown out what Tonight learned. */
const PROFILE_MASS = 10;

export function buildProfile(seeds: { weight: number; movie: FeatureSource }[], learned: Learned = emptyLearned()): Profile {
  const w = new Map<string, number>();
  const names = new Map<string, Feature>();
  const total = seeds.reduce((a, s) => a + Math.abs(s.weight), 0);
  const scale = total > PROFILE_MASS ? PROFILE_MASS / total : 1;
  for (const { weight, movie } of seeds)
    for (const f of features(movie)) {
      w.set(f.key, (w.get(f.key) ?? 0) + weight * scale * KIND_WEIGHT[f.kind]);
      names.set(f.key, f);
    }
  // What Tonight learned from your clicks nudges the profile but never
  // outweighs your ratings: at most a tenth of their mass.
  const seedMass = Math.min(total, PROFILE_MASS);
  const learnedTotal = Object.values(learned.f).reduce((a, v) => a + Math.abs(v), 0);
  const lscale = learnedTotal > seedMass / 10 && learnedTotal > 0 ? Math.max(seedMass, 1) / 10 / learnedTotal : 1;
  for (const [k, v] of Object.entries(learned.f)) w.set(k, (w.get(k) ?? 0) + v * lscale);
  for (const [k, n] of Object.entries(learned.names)) if (!names.has(k)) names.set(k, n);
  const genres = [...w.entries()].filter(([k, v]) => k.startsWith("g") && v > 0).sort((a, b) => b[1] - a[1]);
  const topGenres = genres.slice(0, 3).map(([k]) => Number(k.slice(1)));
  const max = genres[0]?.[1] ?? 0;
  const likedGenres = genres.filter(([, v]) => v >= max * 0.25).map(([k]) => Number(k.slice(1)));
  return { w, names, topGenres, likedGenres };
}

/**
 * How well a movie matches the profile, and the strongest reason.
 * Normalised by the number of features so keyword-heavy movies don't win by count.
 */
export function scoreMovie(p: Profile, m: TmdbItem, learned: Learned = emptyLearned()): { score: number; because: Feature | null } {
  const { score, because } = profileScore(p, m);
  return { score: score + numericBonus(m, learned), because };
}

/** scoreMovie without the runtime/year/popularity bonus: works on cached film facts. */
export function profileScore(p: Profile, m: FeatureSource): { score: number; because: Feature | null } {
  const fs = features(m);
  let sum = 0;
  let best: { f: Feature; v: number } | null = null;
  for (const f of fs) {
    const v = p.w.get(f.key) ?? 0;
    sum += v;
    // A named reason reads better as a director/genre/actor than a decade.
    if (v > 0 && f.kind !== "decade" && (!best || v > best.v)) best = { f, v };
  }
  return { score: fs.length ? sum / Math.sqrt(fs.length) : 0, because: best?.f ?? null };
}

/** Bonus (up to ~1) for being close to the runtime, year and popularity of picks you started. */
function numericBonus(m: TmdbItem, l: Learned): number {
  if (l.starts.length < 3) return 0;
  const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const runtime = avg(l.starts.map((s) => s.runtime));
  const year = avg(l.starts.map((s) => s.year));
  const votes = avg(l.starts.map((s) => Math.log10(1 + s.votes)));
  const near = (x: number, mean: number, scale: number) => Math.max(0, 1 - Math.abs(x - mean) / scale);
  return (
    (m.runtime ? near(m.runtime, runtime, 60) : 0) * 0.3 +
    (m.year ? near(m.year, year, 25) : 0) * 0.3 +
    near(Math.log10(1 + m.voteCount), votes, 2) * 0.4
  );
}

// ---- learning from what you start and skip ----

export interface Learned {
  /** feature key → learned nudge, clamped to ±3 */
  f: Record<string, number>;
  names: Record<string, Feature>;
  /** the last picks you started */
  starts: { runtime: number; year: number; votes: number }[];
}
const LEARN_KEY = "tonight.learned";
const MAX_NUDGE = 3;
export const emptyLearned = (): Learned => ({ f: {}, names: {}, starts: [] });

export function loadLearned(store: Store = ls()): Learned {
  try {
    const v = JSON.parse(store.getItem(LEARN_KEY) ?? "null");
    if (v && typeof v === "object") return { f: v.f ?? {}, names: v.names ?? {}, starts: Array.isArray(v.starts) ? v.starts : [] };
  } catch {
    /* fall through */
  }
  return emptyLearned();
}

/** Started a pick: +0.5 on its features. Hid it: -0.5. Skipped it (asked for others): -0.1. */
export const NUDGE = { started: 0.5, hidden: -0.5, skipped: -0.1 } as const;

export function learn(m: TmdbItem, how: keyof typeof NUDGE, store: Store = ls()): Learned {
  const l = loadLearned(store);
  for (const f of features(m)) {
    const v = Math.max(-MAX_NUDGE, Math.min(MAX_NUDGE, (l.f[f.key] ?? 0) + NUDGE[how] * KIND_WEIGHT[f.kind]));
    l.f[f.key] = Math.round(v * 1000) / 1000;
    l.names[f.key] = f;
  }
  if (how === "started" && m.runtime && m.year) l.starts = [...l.starts, { runtime: m.runtime, year: m.year, votes: m.voteCount }].slice(-20);
  // Keep it small: drop nudges that faded to ~0.
  for (const k of Object.keys(l.f)) if (Math.abs(l.f[k]) < 0.01) {
    delete l.f[k];
    delete l.names[k];
  }
  try {
    store.setItem(LEARN_KEY, JSON.stringify(l));
  } catch {
    /* storage full: learning is best effort */
  }
  return l;
}

// ---- "Finish by" ----

/** minutes left for the movie when it must end by `hhmm` (e.g. "23:30"); past times mean tomorrow. */
export function minutesUntil(hhmm: string, now = new Date(), startDelayMin = 10): number {
  const [h, m] = hhmm.split(":").map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  const end = new Date(now);
  end.setHours(h, m, 0, 0);
  if (end.getTime() <= now.getTime()) end.setDate(end.getDate() + 1);
  return Math.max(0, Math.floor((end.getTime() - now.getTime()) / 60_000) - startDelayMin);
}

// ---- "Like X but…" ----

export type LikeMod = "shorter" | "lighter" | "darker" | "newer" | "older";
const LIGHT = [35, 10751, 16, 10749, 10402, 12];
const HEAVY = [27, 53, 80, 10752];
const DARK = [27, 53, 80, 18, 9648, 10752];

export function likeFits(m: Pick<TmdbItem, "runtime" | "year" | "genreRefs">, seed: Pick<TmdbItem, "runtime" | "year">, mods: LikeMod[]): boolean {
  const g = (m.genreRefs ?? []).map((x: NamedRef) => x.id);
  for (const mod of mods) {
    if (mod === "shorter" && !(m.runtime && seed.runtime && m.runtime <= seed.runtime - 15)) return false;
    if (mod === "lighter" && (!g.some((x) => LIGHT.includes(x)) || g.some((x) => HEAVY.includes(x)))) return false;
    if (mod === "darker" && !g.some((x) => DARK.includes(x))) return false;
    if (mod === "newer" && !(m.year && seed.year && m.year > seed.year)) return false;
    if (mod === "older" && !(m.year && seed.year && m.year < seed.year)) return false;
  }
  return true;
}

// ---- background release checks ----

export interface CachedRelease {
  at: number;
  /** prefs the check ran with: a different language/quality needs a new check */
  prefs: string;
  /** null: checked, nothing quick to start */
  best: Ranked | null;
}
const CACHE_KEY = "tonight.releases";
export const CACHE_HOURS = 24;

function readCache(store: Store): Record<string, CachedRelease> {
  try {
    const v = JSON.parse(store.getItem(CACHE_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export function cachedRelease(id: number, prefs: string, now = Date.now(), store: Store = ls()): CachedRelease | null {
  const c = readCache(store)[id];
  return c && c.prefs === prefs && now - c.at < CACHE_HOURS * 3600_000 ? c : null;
}

export function cacheRelease(id: number, prefs: string, best: Ranked | null, now = Date.now(), store: Store = ls()) {
  const all = readCache(store);
  for (const [k, v] of Object.entries(all)) if (now - v.at >= CACHE_HOURS * 3600_000) delete all[k];
  all[id] = { at: now, prefs, best };
  const keys = Object.keys(all);
  if (keys.length > 80) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - 80).forEach((k) => delete all[k]);
  try {
    store.setItem(CACHE_KEY, JSON.stringify(all));
  } catch {
    /* storage full: skip caching */
  }
}

// ---- safe vs wildcard ----

/** a wildcard must at least be this well rated */
export const WILD_MIN_RATING = 7;
/** safe picks below this rating go behind the rest */
export const SAFE_MIN_RATING = 6.5;

/**
 * A real wildcard sits outside your taste: none of its genres is one you
 * clearly like. Without a taste profile yet, only hidden gems count.
 */
export function isWildcard(m: Pick<TmdbItem, "voteAverage" | "genreRefs">, p: Profile, gem: boolean): boolean {
  if (m.voteAverage < WILD_MIN_RATING) return false;
  if (!p.likedGenres.length) return gem;
  return !m.genreRefs.some((g) => p.likedGenres.includes(g.id));
}

/** Order safe picks: taste match first, but better-rated movies clearly ahead. */
export function safeRank(score: number, rating: number): number {
  return score + (rating - SAFE_MIN_RATING) * 0.8 - (rating < SAFE_MIN_RATING ? 2 : 0);
}

/** The genre to name for a wildcard: one you haven't shown a liking for. */
export function wildGenre(m: Pick<TmdbItem, "genreRefs">, p: Profile): string | null {
  const g = m.genreRefs.find((x) => !p.likedGenres.includes(x.id) && (p.w.get(`g${x.id}`) ?? 0) <= 0) ?? m.genreRefs.find((x) => !p.likedGenres.includes(x.id));
  return g?.name ?? null;
}
