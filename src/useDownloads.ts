import { t } from "./i18n";
import { parseRelease } from "./parse";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { api, DownloadStatus } from "./api";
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
  refresh: () => void;
  retrySubtitle: (hash: string) => void;
  /** subtitle out of sync: get the next-best one (and reload VLC) */
  nextSubtitle: (hash: string) => void;
}

export const DownloadsContext = createContext<DownloadsCtx>({
  items: [],
  error: null,
  freeSpace: null,
  refresh: () => {},
  retrySubtitle: () => {},
  nextSubtitle: () => {},
});
export const useDownloadsCtx = () => useContext(DownloadsContext);

const POLL_MS = 1500;

async function notify(title: string, body: string) {
  try {
    let ok = await isPermissionGranted();
    if (!ok) ok = (await requestPermission()) === "granted";
    if (ok) sendNotification({ title, body });
  } catch {
    // notifications unavailable: the in-app badge still shows it
  }
}

/** Polls the launcher's downloads, smooths speeds, estimates readiness, notifies once when ready. */
/** `quiet`: no notifications, subtitles or info lookups (the mini window). */
export function useDownloads(enabled: boolean, subtitlesConfigured: boolean, quiet = false): DownloadsCtx {
  const [items, setItems] = useState<DownloadView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [freeSpace, setFreeSpace] = useState<number | null>(null);
  const [subs, setSubs] = useState<Record<string, SubState>>({});
  const subsRef = useRef(subs);
  subsRef.current = subs;
  const subsConfigured = useRef(subtitlesConfigured);
  subsConfigured.current = subtitlesConfigured;
  const lastSpace = useRef(0);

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
      if (!id) {
        const p = parseRelease(v.meta?.releaseName || v.name);
        if (!p.title) return;
        const hits = await api.tmdbSearchMovies(p.title, p.year);
        id = hits[0]?.id ?? null;
      }
      if (!id) return;
      const m = v.meta?.media === "tv" ? await api.tmdbTv(id) : await api.tmdbMovie(id);
      await api.fillMeta(v.hash, {
        tmdbId: m.id,
        title: m.title,
        year: m.year,
        posterUrl: m.posterUrl,
        backdropUrl: m.backdropUrl,
        runtime: m.runtime,
        releaseName: v.name,
        certification: m.certification,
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
  const first = useRef(true);
  const timer = useRef<number | undefined>(undefined);

  async function poll() {
    try {
      const list = await api.listDownloads();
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
      for (const v of views) {
        if (!v.ready?.ready) continue;
        // Don't notify for things that were already ready when the app opened.
        if (!quiet && !first.current && !notified.current.has(v.hash)) {
          const title = v.meta?.title ?? v.name;
          notify(t("{x} is ready to play", { x: title }), v.complete ? t("Download complete.") : t("Enough is buffered to start watching (estimate)."));
        }
        notified.current.add(v.hash);
      }
      first.current = false;
      // Subtitles: once the movie is playable (both ends are on disk, so the
      // file hash works), fetch them once if the user asked for a language.
      for (const v of views) {
        const want = v.meta?.subtitleLanguage && v.meta.subtitleLanguage !== "none";
        const tv = v.meta?.media === "tv";
        const key = tv && v.mainFile ? `${v.hash}#${v.mainFile.index}` : v.hash;
        if (want && subsConfigured.current && v.ready?.ready && (tv || !v.meta?.subtitlePath) && !subsRef.current[key]) {
          getSubtitle(v.hash, tv ? v.mainFile?.index : undefined);
        }
      }
      for (const v of views) {
        if (quiet) break;
        if ((!v.meta?.posterUrl || !v.meta?.runtime) && !filling.current.has(v.hash)) fillInfo(v);
      }
      setItems(views);
      setError(null);
      if (Date.now() - lastSpace.current > 30_000) {
        lastSpace.current = Date.now();
        api.freeSpace().then(setFreeSpace).catch(() => {});
      }
    } catch (e) {
      setError(String(e));
    }
  }

  function schedule() {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      await poll();
      schedule();
    }, POLL_MS);
  }

  useEffect(() => {
    if (!enabled) return;
    poll().then(schedule);
    return () => window.clearTimeout(timer.current);
  }, [enabled]);

  const withSubs = items.map((v) => {
    const st = subs[v.meta?.media === "tv" && v.mainFile ? `${v.hash}#${v.mainFile.index}` : v.hash];
    if (st) return { ...v, sub: st };
    if (v.meta?.subtitlePath && v.meta.media !== "tv") return { ...v, sub: { state: "ok", info: t("Subtitles downloaded") } as SubState };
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
    refresh: () => poll(),
    retrySubtitle: (h) => subFor(h, false),
    nextSubtitle: (h) => subFor(h, true),
  };
}
