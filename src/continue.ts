import { epKey, PlayPosition } from "./api";
import type { DownloadView } from "./useDownloads";

export interface Entry {
  key: string;
  d: DownloadView;
  /** file index (TV episode); undefined = the movie */
  file?: number;
  /** "S01E03" for TV */
  ep?: string;
  pos: PlayPosition | null;
  at: number;
}

/** Where you stopped (VLC), and the next episode of a show you're watching. */
export function continueEntries(items: DownloadView[]): Entry[] {
  const out: Entry[] = [];
  for (const d of items) {
    const m = d.meta;
    if (!m) continue;
    const tv = m.media === "tv";
    for (const [name, pos] of Object.entries(m.positions ?? {})) {
      const e = tv ? d.episodes?.find((x) => x.name === name) : undefined;
      if (tv && !e) continue;
      if (!tv && d.mainFile?.name !== name) continue;
      out.push({ key: `${d.hash}:${name}`, d, file: e?.index, ep: e ? epKey(e.season, e.episode) : undefined, pos, at: pos.at });
    }
    // TV: next unwatched episode, once one was played and the next is playable
    if (tv && m.watchedEpisodes?.length && d.mainFile) {
      const e = d.episodes?.find((x) => x.index === d.mainFile!.index);
      const k = e && epKey(e.season, e.episode);
      const playable = d.mainFile.progress >= 1 || !!d.ready?.ready;
      if (e && k && playable && !m.watchedEpisodes.includes(k) && !m.positions?.[e.name])
        out.push({ key: `${d.hash}:next`, d, file: e.index, ep: k, pos: null, at: m.lastPlayedAt ?? m.watchedAt ?? 0 });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}
