// Your taste profile from your whole history (every rated film), shared by
// Home and Tonight. Film facts come from a disk cache in Rust, so after the
// first run building it costs no TMDB calls.
import { api, DownloadStatus, FilmFacts, Recommendation, today, WatchItem } from "./api";
import { fillPages } from "./fill";
import { buildTaste, profileSeeds, Seed, WEIGHT } from "./taste";
import { buildProfile, loadLearned, Profile, profileScore, topDirectors } from "./tonightEngine";
import type { FeedbackState } from "./useFeedback";

export interface FullTaste {
  profile: Profile;
  /** recommendation seeds picked across your genres (see pickSeeds) */
  seeds: Seed[];
  facts: Record<string, FilmFacts>;
  /** directors you rate above your average, best first */
  directors: { id: number; name: string }[];
}

let memo: { key: string; value: Promise<FullTaste> } | null = null;

export async function tasteProfileAll(
  downloads: DownloadStatus[],
  watchlist: WatchItem[],
  feedback: FeedbackState | null,
): Promise<FullTaste & { taste: ReturnType<typeof buildTaste> }> {
  const taste = buildTaste(downloads, watchlist, feedback);
  const all = profileSeeds(feedback);
  const day = today();
  const key = [all.map((s) => `${s.id}:${s.weight.toFixed(2)}`).sort().join(","), watchlist.map((w) => w.tmdbId).join(","), day, JSON.stringify(loadLearned())].join("|");
  if (memo?.key !== key) {
    const value = api.tmdbFilmFacts(all.map((s) => s.id)).then((facts) => {
      const known = all.filter((s) => facts[s.id]);
      const rated = known.map((s) => ({ weight: s.weight, thumb: s.thumb, movie: facts[s.id] }));
      const profile = buildProfile(rated, loadLearned());
      const picked = pickSeeds(known, facts, day);
      return {
        profile,
        // What you saved to watch counts too, next to what you rated.
        seeds: picked.some((s) => s.weight > 0) ? [...picked, ...watchlistSeeds(watchlist, day)] : picked,
        facts,
        directors: topDirectors(profile, rated),
      };
    });
    memo = { key, value };
    value.catch(() => {
      if (memo?.key === key) memo = null;
    });
  }
  return { ...(await memo.value), taste };
}

const primary = (f: FilmFacts | undefined) => f?.genreRefs[0]?.id ?? 0;

/** Same number (0–1) all day for an id, another one tomorrow: rows change daily, not on every refresh. */
export function dailyRandom(id: number, day: string): number {
  let h = 2166136261;
  for (const c of `${day}:${id}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 15), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** A few saved films a day as recommendation seeds, weaker than a favourite. */
export function watchlistSeeds(watchlist: WatchItem[], day: string, n = 8): Seed[] {
  return watchlist
    .map((w) => ({ id: w.tmdbId, title: w.title, weight: WEIGHT.watchlist }))
    .sort((a, b) => dailyRandom(a.id, day) - dailyRandom(b.id, day))
    .slice(0, n);
}

/** How far chance can move a film up the seed order: a 4★ can now and then pass a 5★. */
const SHUFFLE = 0.6;

/**
 * Seeds for TMDB recommendations that mirror your whole history: the
 * positive seeds' weight per main genre decides how many seeds each genre
 * gets, so a few recent animated films can't fill every slot. Which of your
 * favourites get the seats changes every day (best films more often). A
 * handful of your strongest dislikes steer away.
 */
export function pickSeeds(seeds: Seed[], facts: Record<string, FilmFacts>, day: string, n = 40, negatives = 8): Seed[] {
  const rank = new Map(seeds.map((s) => [s.id, Math.abs(s.weight) + SHUFFLE * dailyRandom(s.id, day)]));
  const pos = seeds.filter((s) => s.weight > 0).sort((a, b) => rank.get(b.id)! - rank.get(a.id)!);
  const groups = new Map<number, Seed[]>();
  for (const s of pos) {
    const g = primary(facts[s.id]);
    groups.set(g, [...(groups.get(g) ?? []), s]);
  }
  const mass = new Map([...groups].map(([g, l]) => [g, l.reduce((a, s) => a + s.weight, 0)]));
  const total = [...mass.values()].reduce((a, b) => a + b, 0) || 1;
  // Largest remainder: seats per genre proportional to its weight.
  const want = Math.min(n, pos.length);
  const quota = new Map([...mass].map(([g, m]) => [g, (m / total) * want]));
  const seats = new Map([...quota].map(([g, q]) => [g, Math.min(Math.floor(q), groups.get(g)!.length)]));
  let left = want - [...seats.values()].reduce((a, b) => a + b, 0);
  const byRemainder = [...quota].sort((a, b) => (b[1] % 1) - (a[1] % 1) || b[1] - a[1]);
  while (left > 0) {
    let placed = false;
    for (const [g] of byRemainder) {
      if (left <= 0) break;
      if (seats.get(g)! < groups.get(g)!.length) {
        seats.set(g, seats.get(g)! + 1);
        left--;
        placed = true;
      }
    }
    if (!placed) break;
  }
  const chosen = [...groups].flatMap(([g, l]) => l.slice(0, seats.get(g)));
  const neg = seeds.filter((s) => s.weight < 0).sort((a, b) => rank.get(b.id)! - rank.get(a.id)!).slice(0, negatives);
  return [...chosen.sort((a, b) => b.weight - a.weight), ...neg];
}

type Rankable = { id: number; voteAverage?: number; voteCount?: number };

/** TMDB's rating, pulled towards an average film's while few people voted. */
export function quality(m: Rankable): number {
  const votes = m.voteCount ?? 0;
  return m.voteAverage ? (m.voteAverage * votes + AVERAGE_FILM * QUALITY_DOUBT) / (votes + QUALITY_DOUBT) - AVERAGE_FILM : 0;
}
const AVERAGE_FILM = 6.5;
const QUALITY_DOUBT = 200;
/** stars one TMDB point is worth to you (an estimate: tastes agree only partly) */
const QUALITY_WEIGHT = 0.4;

/** Stars above or below your average this film should get from you. */
export const predict = (m: Rankable, profile: Profile, facts: FilmFacts | undefined) =>
  (facts ? profileScore(profile, facts).score : 0) + QUALITY_WEIGHT * quality(m);

/**
 * Re-order a list by your whole taste profile: 30% its own order (TMDB's
 * recommendation strength or popularity), 70% the rating you'd probably give
 * it. Main genres are then spread like in the films you like: a genre that
 * already has more than its share moves back.
 */
export function rerank<T extends Rankable>(items: T[], profile: Profile, facts: Record<string, FilmFacts>, own = 0.3): T[] {
  if (items.length < 2) return items;
  const fit = items.map((m) => predict(m, profile, facts[m.id]));
  const lo = Math.min(...fit);
  const hi = Math.max(...fit);
  const pool = items.map((m, i) => ({ m, g: primary(facts[m.id]), s: (1 - own) * (hi > lo ? (fit[i] - lo) / (hi - lo) : 0.5) + own * (1 - i / items.length) }));
  const out: T[] = [];
  const used = new Map<number, number>();
  while (pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((x, i) => {
      const fair = (profile.genreShare.get(x.g) ?? 0) * (out.length + 1);
      const v = x.s - 0.12 * Math.max(0, (used.get(x.g) ?? 0) - fair);
      if (v > bestScore) {
        bestScore = v;
        best = i;
      }
    });
    const [x] = pool.splice(best, 1);
    used.set(x.g, (used.get(x.g) ?? 0) + 1);
    out.push(x.m);
  }
  return out;
}

/** rerank, fetching the facts it needs (cached on disk); the original order if anything fails. */
export async function personalize<T extends Rankable>(items: T[], full: FullTaste, own?: number): Promise<T[]> {
  return rerank(items, full.profile, await withFacts(items, full), own);
}

async function withFacts(items: { id: number }[], full: FullTaste): Promise<Record<string, FilmFacts>> {
  const missing = items.filter((m) => !full.facts[m.id]).map((m) => m.id);
  const more = missing.length ? await api.tmdbFilmFacts(missing).catch(() => ({}) as Record<string, FilmFacts>) : {};
  return { ...full.facts, ...more };
}

/** Today's directors for the Home row: a few of your best, others tomorrow. */
export const directorsToday = (all: FullTaste["directors"], day: string, n = 5) =>
  all.slice(0, 25).sort((a, b) => dailyRandom(a.id, day) - dailyRandom(b.id, day)).slice(0, n);

/**
 * Films by directors you rate highly that you haven't seen. TMDB finds them
 * by any crew job (producer too), so the facts check who really directed.
 */
export async function directorPicks(full: FullTaste, skip: Set<number>, day: string): Promise<Recommendation[]> {
  const mine = new Map(directorsToday(full.directors, day).map((d) => [d.id, d.name]));
  if (!mine.size) return [];
  const found = await fillPages((p) => api.tmdbBrowse(null, null, p, [...mine.keys()]).then((x) => x.results), (m) => !skip.has(m.id), 80, 8);
  const facts = await withFacts(found, full);
  const by = found.flatMap((m) => {
    const d = facts[m.id]?.crew?.find((c) => c.job === "Director" && mine.has(c.id));
    return d ? [{ ...m, score: 0, because: d.name }] : [];
  });
  return rerank(by, full.profile, facts).slice(0, 30);
}
