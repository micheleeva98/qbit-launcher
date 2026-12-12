// Your taste profile from your whole history (every rated film), shared by
// Home and Tonight. Film facts come from a disk cache in Rust, so after the
// first run building it costs no TMDB calls.
import { api, DownloadStatus, FilmFacts, WatchItem } from "./api";
import { buildTaste, profileSeeds, Seed } from "./taste";
import { buildProfile, loadLearned, Profile, profileScore } from "./tonightEngine";
import type { FeedbackState } from "./useFeedback";

export interface FullTaste {
  profile: Profile;
  /** recommendation seeds picked across your genres (see pickSeeds) */
  seeds: Seed[];
  facts: Record<string, FilmFacts>;
}

let memo: { key: string; value: Promise<FullTaste> } | null = null;

export async function tasteProfileAll(
  downloads: DownloadStatus[],
  watchlist: WatchItem[],
  feedback: FeedbackState | null,
): Promise<FullTaste & { taste: ReturnType<typeof buildTaste> }> {
  const taste = buildTaste(downloads, watchlist, feedback);
  const all = profileSeeds(feedback, taste.seeds);
  const key = all.map((s) => `${s.id}:${s.weight.toFixed(2)}`).sort().join(",") + "|" + JSON.stringify(loadLearned());
  if (memo?.key !== key) {
    const value = api.tmdbFilmFacts(all.map((s) => s.id)).then((facts) => {
      const known = all.filter((s) => facts[s.id]);
      return {
        profile: buildProfile(known.map((s) => ({ weight: s.weight, movie: facts[s.id] })), loadLearned()),
        seeds: pickSeeds(known, facts),
        facts,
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

/**
 * Seeds for TMDB recommendations that mirror your whole history: the
 * positive seeds' weight per main genre decides how many seeds each genre
 * gets (best films first), so a few recent animated films can't fill every
 * slot. A handful of your strongest dislikes steer away.
 */
export function pickSeeds(seeds: Seed[], facts: Record<string, FilmFacts>, n = 40, negatives = 8): Seed[] {
  const pos = seeds.filter((s) => s.weight > 0).sort((a, b) => b.weight - a.weight);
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
  const neg = seeds.filter((s) => s.weight < 0).sort((a, b) => a.weight - b.weight).slice(0, negatives);
  return [...chosen.sort((a, b) => b.weight - a.weight), ...neg];
}

/**
 * Re-order a list by your whole taste profile: 30% its own order (TMDB's
 * recommendation strength or popularity), 70% how well it fits you; then
 * spread main genres so one genre can't take over the row.
 */
export function rerank<T extends { id: number }>(items: T[], profile: Profile, facts: Record<string, FilmFacts>): T[] {
  if (items.length < 2) return items;
  const fit = items.map((m) => (facts[m.id] ? profileScore(profile, facts[m.id]).score : 0));
  const lo = Math.min(...fit);
  const hi = Math.max(...fit);
  const pool = items.map((m, i) => ({ m, g: primary(facts[m.id]), s: 0.7 * (hi > lo ? (fit[i] - lo) / (hi - lo) : 0.5) + 0.3 * (1 - i / items.length) }));
  const out: T[] = [];
  const used = new Map<number, number>();
  while (pool.length) {
    let best = 0;
    let bestScore = -Infinity;
    pool.forEach((x, i) => {
      const v = x.s - 0.12 * (used.get(x.g) ?? 0);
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
export async function personalize<T extends { id: number }>(items: T[], full: FullTaste): Promise<T[]> {
  const missing = items.filter((m) => !full.facts[m.id]).map((m) => m.id);
  const more = missing.length ? await api.tmdbFilmFacts(missing).catch(() => ({}) as Record<string, FilmFacts>) : {};
  return rerank(items, full.profile, { ...full.facts, ...more });
}
