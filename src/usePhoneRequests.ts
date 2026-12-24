import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, epKey, Settings } from "./api";
import { t } from "./i18n";
import { rankEpisodeReleases, rankReleases, episodeQueries } from "./rank";
import { getShowLangs, withShowLangs } from "./showPrefs";
import { haveEpisode, queueNextEpisode, tryDownloadEpisode, tvMeta } from "./tv";
import type { DownloadView } from "./useDownloads";
import type { FeedbackCtx } from "./useFeedback";
import { queriesFor, searchReleases } from "./useReleaseSearch";
import type { WatchlistCtx } from "./useWatchlist";

/** What the phone page can ask for; `key` marks the button it came from. */
export type PhoneRequest = { key: string } & (
  | { kind: "movie"; id: number }
  | { kind: "episode"; id: number; season: number; episode: number }
  | { kind: "season"; id: number; season: number }
  | { kind: "watchlist"; id: number; on: boolean }
);

export interface PhoneDeps {
  connected: boolean;
  settings: Settings | null;
  items: DownloadView[];
  refresh: () => void;
  watchlist: Pick<WatchlistCtx, "add" | "remove">;
  feedback: Pick<FeedbackCtx, "setEpisodes">;
}

type Result = { ok: boolean; text: string };

/** Does what a phone asked, with your preferences, as if it was clicked here. */
export async function handlePhoneRequest(r: PhoneRequest, d: PhoneDeps): Promise<Result> {
  const prefs = d.settings!.prefs;
  if (r.kind === "watchlist") {
    if (r.on) d.watchlist.add(await api.tmdbMovie(r.id));
    else d.watchlist.remove(r.id);
    return { ok: true, text: r.on ? t("Added to your watchlist.") : t("Removed from your watchlist.") };
  }
  if (r.kind === "movie") {
    if (d.items.some((x) => x.meta?.tmdbId === r.id && x.meta.media !== "tv")) return { ok: true, text: t("Already in your library.") };
    const m = await api.tmdbMovie(r.id);
    const results = await searchReleases(queriesFor(m), undefined, 60_000).done;
    const best = rankReleases(results, { title: m.title, originalTitle: m.originalTitle, altTitles: m.altTitles, year: m.year, runtime: m.runtime }, prefs).ranked[0];
    if (!best) return { ok: false, text: results.length ? t("No release matches your preferences.") : t("No release found by your plugins.") };
    await api.startDownload(best.fileUrl, best.engineName ?? null, {
      tmdbId: m.id,
      title: m.title,
      year: m.year,
      posterUrl: m.posterUrl,
      backdropUrl: m.backdropUrl,
      runtime: m.runtime,
      releaseName: best.fileName,
      audioLanguage: prefs.audioLanguage,
      subtitleLanguage: prefs.subtitleLanguage,
      certification: m.certification,
    });
    return { ok: true, text: t("{e} is downloading.", { e: m.title }) };
  }
  const show = await api.tmdbTv(r.id);
  if (r.kind === "episode") {
    if (haveEpisode(d.items, r.id, r.season, r.episode)) return { ok: true, text: t("Already in your library.") };
    const x = await tryDownloadEpisode(show, r.season, r.episode, prefs, d.items);
    return { ok: x.started, text: x.note };
  }
  const label = t("Season {n}", { n: r.season });
  const langs = withShowLangs(prefs, await getShowLangs(r.id));
  const count = show.seasons.find((s) => s.number === r.season)?.episodeCount ?? 0;
  const results = await searchReleases(episodeQueries(show, r.season, null), undefined, 60_000).done;
  const ref = { title: show.title, originalTitle: show.originalTitle, altTitles: show.altTitles, year: show.year, runtime: show.runtime };
  const pack = rankEpisodeReleases(results, ref, r.season, null, langs, count).packs[0];
  if (!pack) return { ok: false, text: t("{e}: no release found yet.", { e: label }) };
  await api.startDownload(pack.fileUrl, pack.engineName ?? null, tvMeta(show, pack, r.season, null, langs));
  return { ok: true, text: t("{e} is downloading.", { e: label }) };
}

/** Listens for the phone page's requests (phone.rs hands them over). */
export function usePhoneRequests(deps: PhoneDeps) {
  const ref = useRef(deps);
  ref.current = deps;
  /** in progress: a second tap doesn't download it twice */
  const busy = useRef(new Set<string>());

  useEffect(() => {
    if (!deps.connected) return; // not taken: the phone is told so
    const offs = [
      listen<{ id: number; request: PhoneRequest }>("phone-command", async ({ payload: { id, request } }) => {
        if (busy.current.has(request.key)) return void api.phoneReply(id, true, t("Already on it."));
        busy.current.add(request.key);
        try {
          await api.phoneReply(id, null);
          const r = await handlePhoneRequest(request, ref.current);
          await api.phoneReply(id, r.ok, r.text);
          ref.current.refresh();
        } catch (e) {
          api.phoneReply(id, false, e instanceof Error ? e.message : String(e)).catch(() => {});
        } finally {
          busy.current.delete(request.key);
        }
      }),
      // an episode was started from the phone: same follow-up as Play here
      listen<{ hash: string; file: number | null }>("phone-played", ({ payload }) => {
        const { items, settings, feedback, refresh } = ref.current;
        refresh();
        const d = items.find((x) => x.hash === payload.hash);
        const ep = d?.episodes?.find((e) => e.index === (payload.file ?? d.mainFile?.index));
        const m = d?.meta;
        if (!d || !ep || m?.media !== "tv" || !m.tmdbId) return;
        feedback.setEpisodes({ id: m.tmdbId, title: m.title, posterUrl: m.posterUrl, year: m.year }, [epKey(ep.season, ep.episode)], true);
        if (settings?.autoNextEpisode) queueNextEpisode(m, ep.season, ep.episode, settings.prefs, items, ep.progress >= 1 ? null : d.hash).catch(() => {});
      }),
    ];
    return () => offs.forEach((p) => p.then((f) => f()));
  }, [deps.connected]);
}
