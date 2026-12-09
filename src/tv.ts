import { t } from "./i18n";
// TV helpers: what's in the library for a show, starting an episode/season
// download, and queuing the next episode automatically.
import { api, DownloadMeta, epKey, SearchResult, TmdbItem } from "./api";
import { episodeQueries, Prefs, rankEpisodeReleases, Ranked } from "./rank";
import { searchReleases } from "./useReleaseSearch";
import { getShowLangs, withShowLangs } from "./showPrefs";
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

/** The episode is already in the library or being downloaded. */
export function haveEpisode(items: DownloadView[], showId: number, season: number, episode: number): boolean {
  const key = epKey(season, episode);
  return items.some(
    (d) =>
      d.meta?.media === "tv" &&
      d.meta.tmdbId === showId &&
      ((d.meta.season === season && d.meta.episode === episode) ||
        d.episodes?.some((e) => epKey(e.season, e.episode) === key) ||
        // a whole-season pack still getting its file list from peers
        (!d.mainFile && d.meta.season === season && d.meta.episode == null && !d.meta.wantedEpisodes?.length)),
  );
}

/**
 * Start one episode: from a season pack already in the library, else the
 * best release (from a pack only that episode is downloaded). `after`: add it
 * stopped, to start once that download's current file is done. Returns a
 * short message for the UI.
 */
export async function downloadEpisode(
  show: TmdbItem,
  season: number,
  episode: number,
  prefs: Prefs,
  items: DownloadView[],
  after?: string | null,
): Promise<string> {
  return (await tryDownloadEpisode(show, season, episode, prefs, items, after)).note;
}

/** Like downloadEpisode; `started` false when no release was found (yet). */
export async function tryDownloadEpisode(
  show: TmdbItem,
  season: number,
  episode: number,
  prefs: Prefs,
  items: DownloadView[],
  after?: string | null,
): Promise<{ started: boolean; note: string }> {
  const key = epKey(season, episode);
  const langs = withShowLangs(prefs, await getShowLangs(show.id));
  const pack = packWith(items, show.id, key);
  if (pack) {
    await api.wantEpisode(pack.hash, key);
    return { started: true, note: t("{e} is downloading.", { e: key }) };
  }
  const count = show.seasons.find((s) => s.number === season)?.episodeCount ?? (await api.tmdbSeason(show.id, season)).length;
  const results: SearchResult[] = await searchReleases(episodeQueries(show, season, episode), undefined, 60_000).done;
  const out = rankEpisodeReleases(
    results,
    { title: show.title, originalTitle: show.originalTitle, altTitles: show.altTitles, year: show.year, runtime: show.runtime },
    season,
    episode,
    langs,
    count,
  );
  const best = out.best[0];
  if (!best) return { started: false, note: t("{e}: no release found yet.", { e: key }) };
  await api.startDownload(best.fileUrl, best.engineName ?? null, tvMeta(show, best, season, episode, langs, best.pack), after);
  return {
    started: true,
    note: after ? t("{e} will download right after the current episode.", { e: key }) : t("{e} is downloading.", { e: key }),
  };
}

/**
 * After an episode is played: find the next one and start it. If the
 * current download isn't finished, the next one waits for it, so it doesn't
 * slow down what you're watching. Returns a short message, or null when
 * nothing was needed.
 */
export async function queueNextEpisode(
  meta: DownloadMeta,
  season: number,
  episode: number,
  prefs: Prefs,
  items: DownloadView[],
  after?: string | null,
): Promise<string | null> {
  if (meta.media !== "tv" || !meta.tmdbId) return null;
  const show = await api.tmdbTv(meta.tmdbId);
  const next = await nextEpisode(show, season, episode);
  if (!next || haveEpisode(items, show.id, next.season, next.episode)) return null;
  // a pack already downloads in order: no need to wait
  const fromPack = !!packWith(items, show.id, epKey(next.season, next.episode));
  return t("Next episode: {m}", { m: await downloadEpisode(show, next.season, next.episode, prefs, items, fromPack ? null : after) });
}
