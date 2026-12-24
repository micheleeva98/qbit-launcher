import type { DownloadStatus } from "./api";
import { estimateReady, smooth, windowMean } from "./ready";
import type { DownloadView } from "./useDownloads";

/** Turns each poll's downloads into what the UI shows: smoothed speed and the
 * "ready to play" estimate. Keeps the samples of earlier polls. */
export function viewMaker(): (list: DownloadStatus[]) => DownloadView[] {
  const speeds = new Map<string, number>();
  const samples = new Map<string, [number, number][]>();
  /** files that were judged ready once: they stay ready, so Play doesn't flip back */
  const wasReady = new Set<string>();
  return (list) =>
    list.map((d): DownloadView => {
      const ema = smooth(speeds.get(d.hash), d.dlspeed);
      speeds.set(d.hash, ema);
      const win = samples.get(d.hash) ?? [];
      samples.set(d.hash, win);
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
        if (ready.ready) wasReady.add(key);
        else if (wasReady.has(key)) ready = { ...ready, ready: true, etaSec: 0 };
      }
      return { ...d, speed, ready };
    });
}
