// "Ready to play" estimate for a sequential download.
//
// Model: playback starts now at position 0 and moves at the movie's average
// bitrate (size / runtime). The download keeps adding to the contiguous
// file at the measured speed (discounted a little for safety). It's safe to
// start when everything still missing arrives before playback ends:
//   downloaded >= size - safeSpeed * runtime
// plus a minimum contiguous buffer from the start. Pieces that arrived out of
// order count as downloaded: with sequential download they sit just ahead of
// the playback position. This is an estimate: speeds change, bitrate isn't
// constant, and players read ahead.

export interface ReadyInput {
  fileSize: number;
  contiguousBytes: number;
  /** all bytes of the file on disk, contiguous or not (defaults to contiguousBytes) */
  downloadedBytes?: number;
  /** last piece downloaded (players often need the end of MP4/MKV files) */
  tailDone: boolean;
  /** smoothed download speed, bytes/s */
  speed: number;
  /** minutes, null if unknown */
  runtimeMin: number | null;
  complete: boolean;
}

export interface ReadyEstimate {
  ready: boolean;
  /** seconds until ready, null if unknown (no speed) */
  etaSec: number | null;
  /** true when runtime was guessed (no TMDB runtime) */
  runtimeGuessed: boolean;
  /** bytes needed on disk before starting */
  neededBytes: number;
}

export const SPEED_SAFETY = 0.9;
export const MIN_BUFFER_SEC = 60;
export const DEFAULT_RUNTIME_MIN = 120;

export function estimateReady(i: ReadyInput): ReadyEstimate {
  const runtimeGuessed = !i.runtimeMin;
  if (i.complete) return { ready: true, etaSec: 0, runtimeGuessed, neededBytes: 0 };
  const runtimeSec = (i.runtimeMin || DEFAULT_RUNTIME_MIN) * 60;
  const bitrate = i.fileSize / runtimeSec; // bytes per second of video
  const safe = Math.max(0, i.speed) * SPEED_SAFETY;
  const minBuffer = Math.min(i.fileSize, bitrate * MIN_BUFFER_SEC);
  const needed = Math.min(i.fileSize, Math.max(minBuffer, i.fileSize - safe * runtimeSec));
  const have = Math.max(i.contiguousBytes, Math.min(i.fileSize, i.downloadedBytes ?? 0));
  const ready = i.tailDone && i.contiguousBytes >= minBuffer && have >= needed;
  if (ready) return { ready, etaSec: 0, runtimeGuessed, neededBytes: needed };
  if (safe <= 0) return { ready, etaSec: null, runtimeGuessed, neededBytes: needed };
  // The tail usually arrives early (first/last piece priority), so it's not modelled.
  const etaSec = Math.max(0, (needed - have) / i.speed, (minBuffer - i.contiguousBytes) / i.speed);
  return { ready, etaSec, runtimeGuessed, neededBytes: needed };
}

/** Play is worth offering: it's ready, or it's stopped with its beginning on
 * disk (Play then restarts the download). */
export function canPlay(d: { complete: boolean; paused: boolean; ready: ReadyEstimate | null; mainFile: { contiguousBytes: number } | null }): boolean {
  return d.complete || !!d.ready?.ready || (d.paused && (d.mainFile?.contiguousBytes ?? 0) > 0);
}

/** Exponential moving average for speeds sampled every poll. */
export function smooth(prev: number | undefined, sample: number, alpha = 0.25): number {
  return prev === undefined ? sample : prev + alpha * (sample - prev);
}

/** Mean of the speed samples from the last `windowSec` seconds; drops older
 * ones from `samples` in place. Steadier than the EMA after a short stall. */
export function windowMean(samples: [number, number][], now: number, sample: number, windowSec = 120): number {
  samples.push([now, sample]);
  while (samples.length && samples[0][0] < now - windowSec) samples.shift();
  return samples.reduce((a, [, v]) => a + v, 0) / samples.length;
}

export function formatDuration(sec: number): string {
  if (sec < 60) return "< 1 min";
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}
