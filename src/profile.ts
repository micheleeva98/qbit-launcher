// Your taste profile from your whole history (every rated film), shared by
// Home and Tonight. Film facts come from a disk cache in Rust, so after the
// first run building it costs no TMDB calls.
import { api, DownloadStatus, WatchItem } from "./api";
import { buildTaste, profileSeeds } from "./taste";
import { buildProfile, loadLearned, Profile, profileScore } from "./tonightEngine";
import type { FeedbackState } from "./useFeedback";

let memo: { key: string; profile: Promise<Profile> } | null = null;

export async function tasteProfileAll(
  downloads: DownloadStatus[],
  watchlist: WatchItem[],
  feedback: FeedbackState | null,
): Promise<{ profile: Profile; taste: ReturnType<typeof buildTaste> }> {
  const taste = buildTaste(downloads, watchlist, feedback);
  const seeds = profileSeeds(feedback, taste.seeds);
  const key = seeds.map((s) => `${s.id}:${s.weight.toFixed(2)}`).sort().join(",") + "|" + JSON.stringify(loadLearned());
  if (memo?.key !== key) {
    const profile = api.tmdbFilmFacts(seeds.map((s) => s.id)).then((facts) =>
      buildProfile(
        seeds.filter((s) => facts[s.id]).map((s) => ({ weight: s.weight, movie: facts[s.id] })),
        loadLearned(),
      ),
    );
    memo = { key, profile };
    profile.catch(() => {
      if (memo?.key === key) memo = null;
    });
  }
  return { profile: await memo.profile, taste };
}

/**
 * Re-order TMDB's "people who liked X also liked" list by your whole taste
 * profile: half how strongly TMDB recommends it, half how well it fits you.
 */
export function rerank<T extends { id: number }>(items: T[], profile: Profile, facts: Record<string, FeatureSourceLike>): T[] {
  if (items.length < 2) return items;
  const fit = items.map((m) => (facts[m.id] ? profileScore(profile, facts[m.id]).score : 0));
  const lo = Math.min(...fit);
  const hi = Math.max(...fit);
  const scored = items.map((m, i) => ({ m, s: 0.5 * (hi > lo ? (fit[i] - lo) / (hi - lo) : 0.5) + 0.5 * (1 - i / items.length) }));
  return scored.sort((a, b) => b.s - a.s).map((x) => x.m);
}
type FeatureSourceLike = Parameters<typeof profileScore>[1];
