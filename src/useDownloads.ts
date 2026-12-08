import { createContext, useContext, useEffect, useRef, useState } from "react";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { api, DownloadStatus } from "./api";
import { estimateReady, ReadyEstimate, smooth } from "./ready";

export interface DownloadView extends DownloadStatus {
  speed: number;
  ready: ReadyEstimate | null;
}

export interface DownloadsCtx {
  items: DownloadView[];
  error: string | null;
  refresh: () => void;
}

export const DownloadsContext = createContext<DownloadsCtx>({ items: [], error: null, refresh: () => {} });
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
export function useDownloads(enabled: boolean): DownloadsCtx {
  const [items, setItems] = useState<DownloadView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const speeds = useRef(new Map<string, number>());
  const notified = useRef(new Set<string>());
  const first = useRef(true);
  const timer = useRef<number | undefined>(undefined);

  async function poll() {
    try {
      const list = await api.listDownloads();
      const views = list.map((d): DownloadView => {
        const speed = smooth(speeds.current.get(d.hash), d.dlspeed);
        speeds.current.set(d.hash, speed);
        const m = d.mainFile;
        const ready = m
          ? estimateReady({
              fileSize: m.size,
              contiguousBytes: m.contiguousBytes,
              tailDone: m.tailDone,
              speed,
              runtimeMin: d.meta?.runtime ?? null,
              complete: d.complete,
            })
          : null;
        return { ...d, speed, ready };
      });
      for (const v of views) {
        if (!v.ready?.ready) continue;
        // Don't notify for things that were already ready when the app opened.
        if (!first.current && !notified.current.has(v.hash)) {
          const title = v.meta?.title ?? v.name;
          notify(`${title} is ready to play`, v.complete ? "Download complete." : "Enough is buffered to start watching (estimate).");
        }
        notified.current.add(v.hash);
      }
      first.current = false;
      setItems(views);
      setError(null);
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

  return { items, error, refresh: () => poll() };
}
