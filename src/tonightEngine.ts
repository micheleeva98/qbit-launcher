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

/** How far one click in Tonight moves each kind of feature (see learn). */
const KIND_WEIGHT: Record<Feature["kind"], number> = { genre: 1, keyword: 0.6, director: 1.5, cast: 0.5, decade: 0.4 };

/**
 * Doubt per kind, in films: a feature's effect only counts in full once you
 * rated clearly more films with it than this. One good film doesn't make a
 * favourite actor; six 5★ do make a favourite director.
 */
export const DOUBT: Record<Feature["kind"], number> = { genre: 10, keyword: 12, director: 3, cast: 8, decade: 20 };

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
  /** feature key → how many stars it moves your rating, compared to your average */
  w: Map<string, number>;
  names: Map<string, Feature>;
  /** genre ids you like most (what you rate well, and often), best first */
  topGenres: number[];
  /** every genre you clearly like (at least a quarter of your favourite's weight) */
  likedGenres: number[];
  /** main genre id → its share of the films you like (adds up to 1) */
  genreShare: Map<number, number>;
}

/** The most a feature learned from Tonight clicks can move a film, in stars. */
const LEARNED_MAX = 0.1;
const MAX_NUDGE = 3;
/** Ratings your own average needs before it fully replaces a neutral 3★. */
const MEAN_DOUBT = 20;
const SWEEPS = 12;

/**
 * Taste profile from rated movies (weight 0 = 3★, +1 = 5★, −1 = 1★) plus what
 * Tonight learned. Each rating is explained as your average plus an effect
 * per feature (ridge regression, solved one feature at a time). Effects are
 * averages, not sums: hundreds of so-so dramas can't outweigh a director you
 * always give 5★.
 */
export function buildProfile(seeds: { weight: number; thumb?: boolean; movie: FeatureSource }[], learned: Learned = emptyLearned()): Profile {
  const w = new Map<string, number>();
  const names = new Map<string, Feature>();
  const films = seeds.map((s) => ({ stars: s.weight * 2, fs: features(s.movie) }));
  // Your average comes from star ratings: people mostly thumb what they liked,
  // so 👍/👎 say nothing about it and are measured from 3★.
  const starred = films.filter((_, i) => !seeds[i].thumb);
  const mean = starred.reduce((a, f) => a + f.stars, 0) / (starred.length + MEAN_DOUBT);
  const rest = films.map((f, i) => f.stars - (seeds[i].thumb ? 0 : mean));
  const byFeature = new Map<string, number[]>();
  films.forEach((f, i) => {
    for (const x of f.fs) {
      names.set(x.key, x);
      const l = byFeature.get(x.key);
      if (l) l.push(i);
      else byFeature.set(x.key, [i]);
    }
  });
  for (let sweep = 0; sweep < SWEEPS; sweep++)
    for (const [key, idx] of byFeature) {
      const old = w.get(key) ?? 0;
      let sum = 0;
      for (const i of idx) sum += rest[i] + old;
      const now = sum / (idx.length + DOUBT[names.get(key)!.kind]);
      for (const i of idx) rest[i] += old - now;
      w.set(key, now);
    }
  // What Tonight learned from your clicks: a nudge, never more than a rating.
  for (const [k, v] of Object.entries(learned.f)) w.set(k, (w.get(k) ?? 0) + (v / MAX_NUDGE) * LEARNED_MAX);
  for (const [k, n] of Object.entries(learned.names)) if (!names.has(k)) names.set(k, n);

  // Which genres you go for is about how much you like of them, so this one is a sum.
  const mass = new Map<number, number>();
  const main = new Map<number, number>();
  for (const { weight, movie } of seeds) {
    for (const g of movie.genreRefs ?? []) mass.set(g.id, (mass.get(g.id) ?? 0) + weight);
    const g = movie.genreRefs?.[0]?.id;
    if (g != null && weight > 0) main.set(g, (main.get(g) ?? 0) + weight);
  }
  const genres = [...mass].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const topGenres = genres.slice(0, 4).map(([g]) => g);
  const max = genres[0]?.[1] ?? 0;
  const likedGenres = genres.filter(([, v]) => v >= max * 0.25).map(([g]) => g);
  const total = [...main.values()].reduce((a, v) => a + v, 0);
  const genreShare = new Map([...main].map(([g, v]) => [g, v / total]));
  return { w, names, topGenres, likedGenres, genreShare };
}

/** Directors you rate above your average, best first (at least `min` films rated). */
export function topDirectors(p: Profile, seeds: { movie: FeatureSource }[], min = 2): { id: number; name: string }[] {
  const n = new Map<string, number>();
  for (const { movie } of seeds) for (const f of features(movie)) if (f.kind === "director") n.set(f.key, (n.get(f.key) ?? 0) + 1);
  return [...n]
    .filter(([k, c]) => c >= min && (p.w.get(k) ?? 0) > 0)
    .sort((a, b) => p.w.get(b[0])! - p.w.get(a[0])!)
    .map(([k]) => ({ id: Number(k.slice(1)), name: p.names.get(k)!.name }));
}

/** How well a movie matches the profile (stars above or below your average), and the strongest reason. */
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
  return { score: sum, because: best?.f ?? null };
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
