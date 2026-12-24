import type { DownloadStatus, WatchItem } from "./api";
import type { FeedbackState, Rated } from "./useFeedback";

export type Seed = { id: number; title: string; weight: number; /** from an app 👍/👎, not from stars */ thumb?: boolean };

// Recommendation seeds: how much each signal counts, halving every 90 days.
export const WEIGHT = { watched: 1, liked: 1, library: 0.7, watchlist: 0.5, disliked: -0.8 };
const HALF_LIFE_DAYS = 90;
const decay = (atMs: number, now: number) => Math.pow(0.5, Math.max(0, now - atMs) / 86400_000 / HALF_LIFE_DAYS);
/**
 * Letterboxd stars keep a minimum weight however old the rating: a 5★ from
 * 2019 is still your taste, while an unrated film watched in 2019 fades out.
 */
export function starFloor(stars: number | undefined, atMs: number, now: number): number {
  const f = stars == null ? 0 : stars >= 5 ? 0.3 : stars >= 4.5 ? 0.2 : stars >= 4 ? 0.1 : stars <= 1 ? 0.2 : stars <= 2 ? 0.1 : 0;
  // Slow fade (5-year half-life, never below half) so newer favourites come first.
  const years = Math.max(0, now - atMs) / (365 * 86400_000);
  return f * (0.5 + 0.5 * Math.pow(0.5, years / 5));
}
/** Letterboxd stars as a taste multiplier: 5★ 1, 4★ 0.6, 3★ 0.2, 2.5★ and below 0. */
export const starWeight = (stars: number) => Math.max(0, Math.min(1, (stars - 2.5) / 2.5));
/** seeds weaker than this never reach the top of the list: left out */
const MIN_WEIGHT = 0.001;

/**
 * Your taste as recommendation seeds (from what you watched, downloaded,
 * saved and rated) plus the movies to leave out of suggestions.
 */
export function buildTaste(
  downloads: DownloadStatus[],
  watchlist: WatchItem[],
  feedback: FeedbackState | null,
  now = Date.now(),
): { seeds: Seed[]; exclude: number[]; watched: number[]; owned: number[] } {
  const seeds = new Map<number, Seed>();
  const add = (id: number | null | undefined, title: string, w: number, atMs: number, floor = 0) => {
    if (!id) return;
    const weight = w * Math.max(floor, decay(atMs, now));
    if (Math.abs(weight) < MIN_WEIGHT) return;
    const cur = seeds.get(id);
    if (!cur || Math.abs(weight) > Math.abs(cur.weight)) seeds.set(id, { id, title, weight });
  };
  const owned: number[] = [];
  const watched: number[] = [];
  for (const d of downloads) {
    const m = d.meta;
    if (!m?.tmdbId || m.media === "tv") continue;
    owned.push(m.tmdbId);
    if (m.watchedAt) {
      watched.push(m.tmdbId);
      add(m.tmdbId, m.title, WEIGHT.watched, m.watchedAt * 1000);
    } else add(m.tmdbId, m.title, WEIGHT.library, (m.addedAt ?? 0) * 1000);
  }
  for (const w of watchlist) add(w.tmdbId, w.title, WEIGHT.watchlist, w.addedAt);
  for (const s of feedback?.seen ?? []) {
    watched.push(s.id);
    // A film you watched but gave 3★ isn't "more like this": stars scale it.
    const w = s.stars == null ? WEIGHT.watched : WEIGHT.watched * starWeight(s.stars);
    if (w > 0) add(s.id, s.title, w, s.at, starFloor(s.stars, s.at, now));
  }
  for (const l of feedback?.liked ?? [])
    add(l.id, l.title, WEIGHT.liked * (l.stars == null ? 1 : Math.max(0.5, starWeight(l.stars))), l.at, starFloor(l.stars, l.at, now));
  // A thumbs-down overrides any positive signal for that movie.
  for (const l of feedback?.disliked ?? []) {
    const weight = WEIGHT.disliked * Math.max(starFloor(l.stars, l.at, now), decay(l.at, now));
    if (Math.abs(weight) >= MIN_WEIGHT) seeds.set(l.id, { id: l.id, title: l.title, weight });
    else seeds.delete(l.id);
  }
  // Watchlist films stay in suggestions (marked there): saving one for later
  // shouldn't make it vanish from the rows you browse.
  const exclude = [
    ...owned,
    ...(feedback?.liked ?? []).map((l) => l.id),
    ...(feedback?.disliked ?? []).map((l) => l.id),
    ...(feedback?.seen ?? []).map((l) => l.id),
  ];
  return { seeds: [...seeds.values()], exclude, watched, owned };
}

/** Tonight picks shown recently: skipped for a week so "Find others" brings new titles. */
const SHOWN_KEY = "tonight.shown";
export const SHOWN_DAYS = 7;

export function recentlyShown(now = Date.now(), store: Pick<Storage, "getItem"> = localStorage): Set<number> {
  const all = readShown(store);
  const cutoff = now - SHOWN_DAYS * 86400_000;
  return new Set(Object.entries(all).filter(([, at]) => at >= cutoff).map(([id]) => Number(id)));
}

export function rememberShown(ids: number[], now = Date.now(), store: Pick<Storage, "getItem" | "setItem"> = localStorage) {
  const cutoff = now - SHOWN_DAYS * 86400_000;
  const all = Object.fromEntries(Object.entries(readShown(store)).filter(([, at]) => at >= cutoff));
  for (const id of ids) all[id] = now;
  try {
    store.setItem(SHOWN_KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: repeats are harmless */
  }
}

function readShown(store: Pick<Storage, "getItem">): Record<string, number> {
  try {
    const v = JSON.parse(store.getItem(SHOWN_KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

/**
 * Tonight's candidate order: personal recommendations and popular picks
 * interleaved (2 personal, then 1 popular), without duplicates. Recently
 * shown movies go to the back, so they only come up when nothing else is left.
 */
export function mixCandidates<T extends { id: number }>(personal: T[], popular: T[], skip: (m: T) => boolean, recent: Set<number>): T[] {
  const seen = new Set<number>();
  const out: T[] = [];
  const later: T[] = [];
  const push = (m: T | undefined) => {
    if (!m || seen.has(m.id) || skip(m)) return;
    seen.add(m.id);
    (recent.has(m.id) ? later : out).push(m);
  };
  let i = 0;
  let j = 0;
  while (i < personal.length || j < popular.length) {
    push(personal[i++]);
    push(personal[i++]);
    push(popular[j++]);
  }
  return [...out, ...later];
}

// Moods map to TMDB genre ids (any of them), plus optional extra filters.
export interface Mood {
  key: string;
  label: string;
  genres: number[];
  /** never these genres (e.g. "Laugh" means live-action comedy: animation has its own mood) */
  without?: number[];
  /** runtime cap for this mood, on top of "I have" */
  maxRuntime?: number;
  /** well rated but little known */
  gem?: boolean;
  /** released in the last N days */
  sinceDays?: number;
}
const GEM_MIN_RATING = 7.2;
const GEM_MAX_VOTES = 2500;

/** Does a movie (full details) fit the mood and the time you have? */
export function fitsMood(m: { runtime: number | null; genreRefs: { id: number }[]; voteAverage: number; voteCount: number; year: number | null }, mood: Mood, maxMin: number, now = new Date()): boolean {
  const limit = Math.min(maxMin || Infinity, mood.maxRuntime ?? Infinity);
  if (m.runtime && m.runtime > limit) return false;
  if (mood.genres.length && !m.genreRefs.some((g) => mood.genres.includes(g.id))) return false;
  if (mood.without?.length && m.genreRefs.some((g) => mood.without!.includes(g.id))) return false;
  if (mood.gem && (m.voteAverage < GEM_MIN_RATING || m.voteCount > GEM_MAX_VOTES)) return false;
  if (mood.sinceDays && m.year && m.year < now.getFullYear() - Math.ceil(mood.sinceDays / 365)) return false;
  return true;
}

/** How much the movie is "about" the mood: its main genre (TMDB lists it
 * first) is one of the mood's: 1; the mood's genre is only secondary: 0.4. */
export function moodFocus(m: { genreRefs: { id: number }[] }, mood: Mood): number {
  if (!mood.genres.length) return 0;
  const i = m.genreRefs.findIndex((g) => mood.genres.includes(g.id));
  return i === 0 ? 1 : i > 0 ? 0.4 : 0;
}

/** An app 👍 / 👎 counts like this many Letterboxd stars (same scale, no favouritism). */
export const THUMB_UP_STARS = 4.5;
export const THUMB_DOWN_STARS = 1.5;
const fromStars = (stars: number) => (stars - 3) / 2;

/**
 * Weights for the taste profile: every rating counts the same, wherever it
 * came from and however old it is. Letterboxd stars: 5★ +1 … 3★ 0 … 1★ −1;
 * an app 👍 counts as 4.5★ and a 👎 as 1.5★. Unrated watches don't shape
 * taste (they're only hidden from suggestions), from Letterboxd or the app.
 * A 3★ has weight 0: no recommendation seed, but it still tells the profile
 * what you find average.
 */
export function profileSeeds(feedback: FeedbackState | null): Seed[] {
  const out = new Map<number, Seed>();
  for (const s of feedback?.seen ?? []) if (s.stars != null) out.set(s.id, { id: s.id, title: s.title, weight: fromStars(s.stars) });
  // A thumb given in the app replaces the stars for that film (it's newer).
  const thumb = (l: Rated, stars: number) =>
    out.set(l.id, l.stars != null && l.lb ? { id: l.id, title: l.title, weight: fromStars(l.stars) } : { id: l.id, title: l.title, weight: fromStars(stars), thumb: true });
  for (const l of feedback?.liked ?? []) thumb(l, THUMB_UP_STARS);
  for (const l of feedback?.disliked ?? []) thumb(l, THUMB_DOWN_STARS);
  return [...out.values()];
}
