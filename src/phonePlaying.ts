import { epKey } from "./api";
import { EpisodeInLibrary, libraryEpisodes } from "./tv";
import type { DownloadView } from "./useDownloads";
import type { NowPlaying } from "./phoneApi";

export interface PlayingInfo {
  d: DownloadView | null;
  title: string;
  /** TV: what's playing, e.g. "S01E03" */
  ep: { season: number; episode: number; key: string } | null;
  prev: (EpisodeInLibrary & { key: string }) | null;
  /** the following episode, if it's in the library (maybe not playable yet) */
  next: (EpisodeInLibrary & { key: string }) | null;
}

/** What's on, and its neighbour episodes in the library. */
export function playingInfo(p: NowPlaying, items: DownloadView[]): PlayingInfo {
  const d = items.find((x) => x.hash === p.hash) ?? null;
  const file = p.name.split(/[/\\]/).pop() ?? p.name;
  const title = d?.meta?.title || d?.name || file;
  const e = d?.meta?.media === "tv" ? d.episodes.find((x) => x.name === p.name) : undefined;
  if (!d || !e || !d.meta?.tmdbId) return { d, title, ep: null, prev: null, next: null };
  const lib = libraryEpisodes(items, d.meta.tmdbId);
  const at = (key: string | undefined) => (key && lib.has(key) ? { ...lib.get(key)!, key } : null);
  const before = [...lib.keys()].filter((k) => k < epKey(e.season, 1) && k.startsWith(epKey(e.season - 1, 0).slice(0, 3))).sort().pop();
  return {
    d,
    title,
    ep: { season: e.season, episode: e.episode, key: epKey(e.season, e.episode) },
    prev: at(e.episode > 1 ? epKey(e.season, e.episode - 1) : before),
    // the first of the next season only follows the last one of this season,
    // which the library alone can't tell: offered when nothing newer is there
    next: at(epKey(e.season, e.episode + 1)) ?? ([...lib.keys()].some((k) => k > epKey(e.season, e.episode) && k < epKey(e.season + 1, 0)) ? null : at(epKey(e.season + 1, 1))),
  };
}
