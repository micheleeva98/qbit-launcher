// Replacing a bad or dead release with the next-best one: used by the ⋮ menu
// ("bad release") and automatically for downloads stuck with no seeds.
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api, DownloadMeta, epKey } from "./api";
import { t } from "./i18n";
import { episodeQueries, Prefs, Ranked, rankEpisodeReleases, rankReleases, releaseKey } from "./rank";
import { tvMeta } from "./tv";
import { BlocklistCtx, BlockReason } from "./useBlocklist";
import { DownloadView } from "./useDownloads";
import { queriesFor, searchReleases } from "./useReleaseSearch";

const isSeasonPack = (r: Ranked) => r.p.isPack && r.p.episode === undefined;

/** Block this download's release, find the next-best one, start it and delete the old one. */
export async function replaceRelease(d: DownloadView, reason: BlockReason, prefs: Prefs, blocklist: BlocklistCtx): Promise<string> {
  const m = d.meta;
  const old = m?.releaseName || d.name;
  const block = () => blocklist.block({ name: old, reason, title: m?.title ?? d.name, tmdbId: m?.tmdbId ?? null });
  // A release you marked bad is blocked whatever happens next. A stalled one
  // only once a replacement has started: a failed search (offline, search
  // plugins down) mustn't block a release that may come back.
  if (reason !== "stalled") block();
  if (!m?.tmdbId) {
    if (reason === "stalled") return t("No seeds, but the app doesn't know which movie this is, so it was kept.");
    await api.removeDownload(d.hash, true);
    return t("Blocked and removed. Search it again to pick another release.");
  }
  // same languages as the original download
  const p: Prefs = { ...prefs, audioLanguage: m.audioLanguage ?? prefs.audioLanguage, subtitleLanguage: m.subtitleLanguage ?? prefs.subtitleLanguage };
  const notOld = (name: string) => releaseKey(name) !== releaseKey(old);
  /** starts the best one that isn't this same torrent under another name (it would be deleted below) */
  const startOther = async (releases: Ranked[], meta: (r: Ranked) => DownloadMeta) => {
    for (const r of releases.filter((r) => notOld(r.fileName)).slice(0, 4))
      if ((await api.startDownload(r.fileUrl, r.engineName ?? null, meta(r))) !== d.hash) return r;
    return null;
  };
  let started = false;
  if (m.media === "tv") {
    const show = await api.tmdbTv(m.tmdbId);
    const season = m.season ?? 1;
    // the whole old download goes: replace every episode you still want from it
    const wanted = (m.wantedEpisodes ?? []).filter((e) => !m.watchedEpisodes?.includes(e));
    const todo = wanted.length ? wanted.map((e) => Number(e.split("E")[1])) : [m.episode ?? null];
    const count = show.seasons.find((s) => s.number === season)?.episodeCount ?? 0;
    const ref = { title: show.title, originalTitle: show.originalTitle, altTitles: show.altTitles, year: show.year, runtime: show.runtime };
    // find them all before starting any
    const found: { episode: number | null; releases: (Ranked & { pack?: boolean })[] }[] = [];
    for (const episode of todo) {
      const results = await searchReleases(episodeQueries(show, season, episode), undefined, 60_000).done;
      const out = rankEpisodeReleases(results, ref, season, episode, p, count);
      const releases = (episode === null ? out.packs : out.best).filter((r) => notOld(r.fileName));
      if (!releases.length) break;
      found.push({ episode, releases });
    }
    if (found.length === todo.length) {
      const left = new Set(todo);
      started = true;
      for (const { episode, releases } of found) {
        if (!left.has(episode)) continue;
        const r = await startOther(releases, (r) => {
          const meta = tvMeta(show, r, season, episode, p, !!(r as { pack?: boolean }).pack);
          // a season pack can bring the other wanted episodes too
          return meta.wantedEpisodes?.length && isSeasonPack(r) ? { ...meta, wantedEpisodes: [...left].map((e) => epKey(season, e!)) } : meta;
        });
        if (!r) {
          started = false;
          break;
        }
        if (isSeasonPack(r)) left.clear();
        else left.delete(episode);
      }
    }
  } else {
    const movie = await api.tmdbMovie(m.tmdbId);
    const results = await searchReleases(queriesFor(movie), undefined, 60_000).done;
    const out = rankReleases(
      results,
      { title: movie.title, originalTitle: movie.originalTitle, altTitles: movie.altTitles, year: movie.year, runtime: movie.runtime },
      p,
    );
    started = !!(await startOther(out.ranked, (r) => ({
      tmdbId: movie.id,
      title: movie.title,
      year: movie.year,
      posterUrl: movie.posterUrl,
      backdropUrl: movie.backdropUrl,
      runtime: movie.runtime,
      releaseName: r.fileName,
      audioLanguage: p.audioLanguage,
      subtitleLanguage: p.subtitleLanguage,
      certification: movie.certification,
    })));
  }
  if (!started)
    return reason === "stalled"
      ? t("No other release matches your preferences, so the stalled download was kept.")
      : t("Blocked. No other release matches your preferences, so the old download was kept.");
  if (reason === "stalled") block();
  await api.removeDownload(d.hash, true);
  return t("Blocked and replaced with the next-best release.");
}

export interface RescueNote {
  hash: string;
  title: string;
  text: string;
  at: number;
}

export interface RescueCtx {
  notes: RescueNote[];
  /** hashes being replaced right now */
  busy: string[];
  replace: (d: DownloadView, reason: BlockReason) => Promise<void>;
  dismiss: (hash: string) => void;
}

export const RescueContext = createContext<RescueCtx>({ notes: [], busy: [], replace: async () => {}, dismiss: () => {} });
export const useRescueCtx = () => useContext(RescueContext);

/** qBittorrent states where no progress is expected: waiting in its queue,
 * checking files, moving, or a problem a new release wouldn't fix. */
const WAITING_STATES = ["queuedDL", "queuedUP", "checkingDL", "checkingUP", "checkingResumeData", "moving", "error", "missingFiles", "allocating"];

/** A download is dead: it should be downloading, but nothing arrives and nobody seeds (or no torrent info at all). */
export function isStalled(d: DownloadView): boolean {
  return !d.complete && !d.paused && !d.meta?.queuedAfter && d.dlspeed === 0 && d.numSeeds === 0 && !WAITING_STATES.includes(d.state);
}

/** Watches downloads; one stalled for `afterMin` minutes is replaced (once).
 * `online` false (qBittorrent has no connection): nothing counts as stalled. */
export function useRescue(items: DownloadView[], afterMin: number, prefs: Prefs | null, blocklist: BlocklistCtx, online = true): RescueCtx {
  const [notes, setNotes] = useState<RescueNote[]>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const since = useRef(new Map<string, number>());
  const tried = useRef(new Set<string>());
  const running = useRef(false);

  async function replace(d: DownloadView, reason: BlockReason) {
    if (!prefs) return;
    tried.current.add(d.hash);
    setBusy((b) => [...b, d.hash]);
    const title = d.meta?.title ?? d.name;
    const ep = d.meta?.media === "tv" && d.meta.season != null && d.meta.episode != null ? ` · ${epKey(d.meta.season, d.meta.episode)}` : "";
    try {
      const text = await replaceRelease(d, reason, prefs, blocklist);
      setNotes((n) => [{ hash: d.hash, title: title + ep, text, at: Date.now() }, ...n.filter((x) => x.hash !== d.hash)].slice(0, 5));
    } catch (e) {
      setNotes((n) => [{ hash: d.hash, title: title + ep, text: String(e), at: Date.now() }, ...n].slice(0, 5));
    } finally {
      setBusy((b) => b.filter((h) => h !== d.hash));
    }
  }

  useEffect(() => {
    const now = Date.now();
    for (const d of items) {
      if (!online || !isStalled(d)) {
        since.current.delete(d.hash);
        continue;
      }
      if (!since.current.has(d.hash)) since.current.set(d.hash, now);
    }
    if (afterMin <= 0 || running.current) return;
    // only downloads the launcher can search again (it knows the movie/show)
    const dead = items.find((d) => isStalled(d) && !!d.meta?.tmdbId && !tried.current.has(d.hash) && now - (since.current.get(d.hash) ?? now) >= afterMin * 60_000);
    if (!dead) return;
    running.current = true;
    replace(dead, "stalled").finally(() => (running.current = false));
  }, [items, afterMin, online]);

  return { notes, busy, replace, dismiss: (h) => setNotes((n) => n.filter((x) => x.hash !== h)) };
}
