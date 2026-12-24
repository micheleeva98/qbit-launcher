import { t, tn } from "./i18n";
import { parseRelease } from "./parse";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { api, DownloadStatus, epKey } from "./api";
import { estimateReady, ReadyEstimate, smooth, windowMean } from "./ready";

export type SubState = { state: "fetching" } | { state: "ok"; info: string } | { state: "error"; error: string };

export interface DownloadView extends DownloadStatus {
  speed: number;
  ready: ReadyEstimate | null;
  sub?: SubState;
}

export interface DownloadsCtx {
  items: DownloadView[];
  error: string | null;
  /** bytes free on qBittorrent's download disk (null = unknown) */
  freeSpace: number | null;
  /** qBittorrent's connection ("disconnected" = no internet); null = unknown */
  connection: string | null;
  refresh: () => void;
  retrySubtitle: (hash: string) => void;
  /** subtitle out of sync: get the next-best one (and reload VLC) */
  nextSubtitle: (hash: string) => void;
}

export const DownloadsContext = createContext<DownloadsCtx>({
  items: [],
  error: null,
  freeSpace: null,
  connection: null,
  refresh: () => {},
  retrySubtitle: () => {},
  nextSubtitle: () => {},
});
export const useDownloadsCtx = () => useContext(DownloadsContext);

/** Poll fast while something downloads, slower when idle or in the background. */
const POLL_MS = 1500;
const IDLE_MS = 5000;
const HIDDEN_IDLE_MS = 15000;
/** Event with each poll's result, for the mini window (it doesn't poll itself). */
export const DOWNLOADS_EVENT = "downloads-update";

export async function notify(title: string, body: string) {
  try {
    let ok = await isPermissionGranted();
    if (!ok) ok = (await requestPermission()) === "granted";
    if (ok) sendNotification({ title, body });
  } catch {
    // notifications unavailable: the in-app badge still shows it
  }
}

/** Polls the launcher's downloads, smooths speeds, estimates readiness, notifies once when ready. */
export function useDownloads(enabled: boolean, subtitlesConfigured: boolean): DownloadsCtx {
  const [items, setItems] = useState<DownloadView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [freeSpace, setFreeSpace] = useState<number | null>(null);
  const [connection, setConnection] = useState<string | null>(null);
  const busy = useRef(false);
  const [subs, setSubs] = useState<Record<string, SubState>>({});
  const subsRef = useRef(subs);
  subsRef.current = subs;
  const subsConfigured = useRef(subtitlesConfigured);
  subsConfigured.current = subtitlesConfigured;

  // keyed by hash (movies) or hash#fileIndex (TV episodes)
  async function getSubtitle(hash: string, file?: number, next = false) {
    const key = file === undefined ? hash : `${hash}#${file}`;
    setSubs((x) => ({ ...x, [key]: { state: "fetching" } }));
    try {
      const f = next ? await api.nextSubtitle(hash, file) : await api.fetchSubtitle(hash, file);
      let info =
        (f.hashMatch ? t("Subtitles from OpenSubtitles (exact match for this file)") : t("Subtitles from OpenSubtitles, made for “{r}”", { r: f.release })) +
        (f.total > 1 ? ` · ${t("{i} of {n}", { i: f.rank, n: f.total })}` : "") +
        (f.remaining != null ? ` · ${t("{n} downloads left today", { n: f.remaining })}` : "");
      if (next && "reloaded" in f) info += ` · ${f.reloaded ? t("VLC reloaded at the same point") : t("Press Play again to use it")}`;
      setSubs((x) => ({ ...x, [key]: { state: "ok", info } }));
    } catch (e) {
      setSubs((x) => ({ ...x, [key]: { state: "error", error: String(e) } }));
    }
  }
  // Downloads missing their poster/info (e.g. info lost, or added before this
  // version): look the movie up on TMDB once per session and store it.
  const filling = useRef(new Set<string>());
  async function fillInfo(v: DownloadStatus) {
    filling.current.add(v.hash);
    try {
      let id = v.meta?.tmdbId ?? null;
      const p = parseRelease(v.meta?.releaseName || v.name);
      // info lost entirely: a season/episode tag means a TV show (searching movies would mislabel it)
      const tv = v.meta?.media === "tv" || (!v.meta?.media && p.season !== undefined);
      if (!id) {
        if (!p.title) return;
        const hits = tv ? await api.tmdbSearchTv(p.title, p.year) : await api.tmdbSearchMovies(p.title, p.year);
        id = hits[0]?.id ?? null;
      }
      if (!id) return;
      const m = tv ? await api.tmdbTv(id) : await api.tmdbMovie(id);
      await api.fillMeta(v.hash, {
        tmdbId: m.id,
        title: m.title,
        year: m.year,
        posterUrl: m.posterUrl,
        backdropUrl: m.backdropUrl,
        runtime: m.runtime,
        releaseName: v.name,
        certification: m.certification,
        media: tv ? "tv" : "movie",
      });
    } catch {
      // no TMDB key / not found: keep the plain name
    }
  }
  const speeds = useRef(new Map<string, number>());
  const samples = useRef(new Map<string, [number, number][]>());
  /** files that were judged ready once: they stay ready, so Play doesn't flip back */
  const wasReady = useRef(new Set<string>());
  const notified = useRef(new Set<string>());
  // (persisted: see loadNotified)
  const first = useRef(true);
  const timer = useRef<number | undefined>(undefined);

  async function poll() {
    if (busy.current) return;
    busy.current = true;
    try {
      const snap = await api.listDownloads();
      const list = snap.items;
      const views = list.map((d): DownloadView => {
        const ema = smooth(speeds.current.get(d.hash), d.dlspeed);
        speeds.current.set(d.hash, ema);
        const win = samples.current.get(d.hash) ?? [];
        samples.current.set(d.hash, win);
        // A short stall shouldn't push "ready" out: trust the 2-minute average
        // when it's higher than the quick-reacting one.
        const speed = Math.max(ema, windowMean(win, Date.now() / 1000, d.dlspeed));
        const m = d.mainFile;
        let ready = m
          ? estimateReady({
              fileSize: m.size,
              contiguousBytes: m.contiguousBytes,
              downloadedBytes: m.progress * m.size,
              tailDone: m.tailDone,
              speed,
              runtimeMin: d.meta?.runtime ?? null,
              complete: d.complete,
            })
          : null;
        if (m && ready) {
          const key = `${d.hash}:${m.index}`;
          if (ready.ready) wasReady.current.add(key);
          else if (wasReady.current.has(key)) ready = { ...ready, ready: true, etaSec: 0 };
        }
        return { ...d, speed, ready };
      });
      // "Ready to play" once per file (each episode of a pack gets its own).
      // Files that became ready while the app was closed are announced when it
      // opens: what was already announced is remembered between runs.
      if (first.current) for (const k of loadNotified()) notified.current.add(k);
      const fresh: { v: DownloadView; key: string }[] = [];
      for (const v of views) {
        if (!v.ready?.ready) continue;
        const key = `${v.hash}:${v.mainFile?.index ?? 0}`;
        if (!notified.current.has(key)) fresh.push({ v, key });
        notified.current.add(key);
      }
      // First run with this feature: remember what's there without announcing it all.
      const seeded = first.current && localStorage.getItem(NOTIFIED_KEY) === null;
      const label = (v: DownloadView) => {
        const ep = v.meta?.media === "tv" ? v.episodes?.find((e) => e.index === v.mainFile?.index) : undefined;
        return (v.meta?.title ?? v.name) + (ep ? ` · ${epKey(ep.season, ep.episode)}` : "");
      };
      if (!seeded && fresh.length > 2) {
        notify(tn(fresh.length, "{n} download is ready to play", "{n} downloads are ready to play"), fresh.map((f) => label(f.v)).join(", "));
      } else if (!seeded) {
        for (const { v } of fresh)
          notify(t("{x} is ready to play", { x: label(v) }), v.complete ? t("Download complete.") : t("Enough is buffered to start watching (estimate)."));
      }
      if (fresh.length || first.current) saveNotified(notified.current, new Set(views.map((v) => v.hash)));
      first.current = false;
      // Subtitles: once the movie is playable (both ends are on disk, so the
      // file hash works), fetch them once if the user asked for a language.
      for (const v of views) {
        const want = v.meta?.subtitleLanguage && v.meta.subtitleLanguage !== "none";
        const tv = v.meta?.media === "tv";
        const key = tv && v.mainFile ? `${v.hash}#${v.mainFile.index}` : v.hash;
        // a subtitle in this language came with the release: no OpenSubtitles download (saves the daily quota)
        if (want && !v.hasBundledSubtitle && !v.hasSubtitleFile && !v.fullyWatched && subsConfigured.current && v.ready?.ready && (tv || !v.meta?.subtitlePath) && !subsRef.current[key]) {
          getSubtitle(v.hash, tv ? v.mainFile?.index : undefined);
        }
      }
      for (const v of views) {
        if ((!v.meta?.posterUrl || !v.meta?.runtime) && !filling.current.has(v.hash)) fillInfo(v);
      }
      setItems(views);
      setError(null);
      setFreeSpace(snap.freeSpace);
      setConnection(snap.connection);
      active.current = views.some((v) => !v.complete && !v.paused);
      emit(DOWNLOADS_EVENT, { items: views, error: null }).catch(() => {});
    } catch (e) {
      setError(String(e));
      emit(DOWNLOADS_EVENT, { items: null, error: String(e) }).catch(() => {});
    } finally {
      busy.current = false;
    }
  }

  const active = useRef(true);
  const on = useRef(false);
  function schedule() {
    window.clearTimeout(timer.current);
    if (!on.current) return; // disconnected while a poll was running
    const ms = active.current ? POLL_MS : document.hidden ? HIDDEN_IDLE_MS : IDLE_MS;
    timer.current = window.setTimeout(async () => {
      await poll();
      schedule();
    }, ms);
  }

  useEffect(() => {
    if (!enabled) return;
    on.current = true;
    poll().then(schedule);
    // back in front: refresh now instead of waiting for the slow timer
    const onVisible = () => !document.hidden && poll().then(schedule);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      on.current = false;
      window.clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);

  const withSubs = items.map((v) => {
    const st = subs[v.meta?.media === "tv" && v.mainFile ? `${v.hash}#${v.mainFile.index}` : v.hash];
    if (st) return { ...v, sub: st };
    if (v.hasBundledSubtitle) return { ...v, sub: { state: "ok", info: t("Subtitles included in the release") } as SubState };
    if (v.hasSubtitleFile || (v.meta?.subtitlePath && v.meta.media !== "tv")) return { ...v, sub: { state: "ok", info: t("Subtitles downloaded") } as SubState };
    return v;
  });
  const subFor = (h: string, next: boolean) => {
    const v = items.find((x) => x.hash === h);
    getSubtitle(h, v?.meta?.media === "tv" ? v.mainFile?.index : undefined, next);
  };
  return {
    items: withSubs,
    error,
    freeSpace,
    connection,
    refresh: () => {
      active.current = true;
      poll().then(schedule);
    },
    retrySubtitle: (h) => subFor(h, false),
    nextSubtitle: (h) => subFor(h, true),
  };
}

/** "ready to play" notifications already shown, kept between runs */
const NOTIFIED_KEY = "notifiedReady";

function loadNotified(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(NOTIFIED_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** keeps only keys of downloads that still exist, so the list doesn't grow forever */
function saveNotified(keys: Set<string>, hashes: Set<string>) {
  try {
    localStorage.setItem(NOTIFIED_KEY, JSON.stringify([...keys].filter((k) => hashes.has(k.split(":")[0]))));
  } catch {
    /* storage blocked: worst case a repeat notification */
  }
}
