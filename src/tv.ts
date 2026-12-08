import { t } from "./i18n";
// TV helpers: what's in the library for a show, starting an episode/season
// download, and queuing the next episode automatically.
import { api, DownloadMeta, epKey, SearchResult, TmdbItem } from "./api";
import { episodeQueries, Prefs, rankEpisodeReleases, Ranked } from "./rank";
import { searchReleases } from "./useReleaseSearch";
import type { DownloadView } from "./useDownloads";

export interface EpisodeInLibrary {
  hash: string;
  fileIndex: number;
  progress: number;
  /** file complete, or it's the download's current file and the buffer is ready */
  playable: boolean;
  /** seconds until playable (estimate), when it's the file being downloaded */
  etaSec: number | null;
}

/** Episodes of a show available in the library: "S01E03" -> where it is. */
export function libraryEpisodes(items: DownloadView[], showId: number): Map<string, EpisodeInLibrary> {
  const out = new Map<string, EpisodeInLibrary>();
  for (const d of items) {
    if (d.meta?.media !== "tv" || d.meta.tmdbId !== showId) continue;
    for (const e of d.episodes ?? []) {
      const k = epKey(e.season, e.episode);
      const playable = e.progress >= 1 || (d.mainFile?.index === e.index && !!d.ready?.ready);
      const cur = out.get(k);
      if (!cur || (playable && !cur.playable) || e.progress > cur.progress)
        out.set(k, {
          hash: d.hash,
          fileIndex: e.index,
          progress: e.progress,
          playable,
          etaSec: d.mainFile?.index === e.index ? (d.ready?.etaSec ?? null) : null,
        });
    }
  }
  return out;
}

/** A season pack in the library that has this episode but isn't downloading it. */
export function packWith(items: DownloadView[], showId: number, key: string): DownloadView | null {
  return (
    items.find(
      (d) =>
        d.meta?.media === "tv" &&
        d.meta.tmdbId === showId &&
        (d.packEpisodes ?? []).includes(key) &&
        !(d.episodes ?? []).some((e) => epKey(e.season, e.episode) === key),
    ) ?? null
  );
}

/** `onlyThisEpisode`: from a pack or range, download just this episode's file. */
export function tvMeta(show: TmdbItem, r: Ranked, season: number, episode: number | null, prefs: Prefs, onlyThisEpisode = false): DownloadMeta {
  return {
    wantedEpisodes: onlyThisEpisode && episode !== null ? [epKey(season, episode)] : [],
    tmdbId: show.id,
    media: "tv",
    season,
    episode,
    title: show.title,
    year: show.year,
    posterUrl: show.posterUrl,
    backdropUrl: show.backdropUrl,
    runtime: show.runtime,
    releaseName: r.fileName,
    audioLanguage: prefs.audioLanguage,
    subtitleLanguage: prefs.subtitleLanguage,
    certification: show.certification,
  };
}

/** The episode after (season, episode), if TMDB says it has aired. */
export async function nextEpisode(show: TmdbItem, season: number, episode: number): Promise<{ season: number; episode: number; count: number } | null> {
  const today = new Date().toISOString().slice(0, 10);
  const aired = (d: string | null) => !!d && d <= today;
  const eps = await api.tmdbSeason(show.id, season);
  const next = eps.find((e) => e.episode === episode + 1);
  if (next) return aired(next.airDate) ? { season, episode: episode + 1, count: eps.length } : null;
  if (!show.seasons.some((s) => s.number === season + 1)) return null;
  const nextSeason = await api.tmdbSeason(show.id, season + 1);
  const first = nextSeason.find((e) => e.episode === 1);
  return first && aired(first.airDate) ? { season: season + 1, episode: 1, count: nextSeason.length } : null;
}

/**
 * After an episode is played: find the next one and start it (from a season
 * pack already in the library, else the best release; from a pack only that
 * episode is downloaded). Returns a short
 * message for the UI, or null when nothing was needed.
 */
export async function queueNextEpisode(meta: DownloadMeta, season: number, episode: number, prefs: Prefs, items: DownloadView[]): Promise<string | null> {
  if (meta.media !== "tv" || !meta.tmdbId) return null;
  const show = await api.tmdbTv(meta.tmdbId);
  const next = await nextEpisode(show, season, episode);
  if (!next) return null;
  const key = epKey(next.season, next.episode);
  const queued = items.some(
    (d) =>
      d.meta?.media === "tv" &&
      d.meta.tmdbId === show.id &&
      ((d.meta.season === next.season && d.meta.episode === next.episode) || d.episodes?.some((e) => epKey(e.season, e.episode) === key)),
  );
  if (queued) return null;
  const pack = packWith(items, show.id, key);
  if (pack) {
    await api.wantEpisode(pack.hash, key);
    return t("Next episode {e} is downloading.", { e: key });
  }
  const results: SearchResult[] = await searchReleases(episodeQueries(show, next.season, next.episode), undefined, 60_000).done;
  const out = rankEpisodeReleases(
    results,
    { title: show.title, originalTitle: show.originalTitle, altTitles: show.altTitles, year: show.year, runtime: show.runtime },
    next.season,
    next.episode,
    prefs,
    next.count,
  );
  const best = out.best[0];
  if (!best) return t("Next episode {e}: no release found yet.", { e: key });
  await api.startDownload(best.fileUrl, best.engineName ?? null, tvMeta(show, best, next.season, next.episode, prefs, best.pack));
  return t("Next episode {e} is downloading.", { e: key });
}
