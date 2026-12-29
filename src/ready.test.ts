import { describe, expect, it } from "vitest";
import { canPlay, estimateReady, formatDuration, smooth, windowMean } from "./ready";

const GB = 1e9;
// 4 GB, 100 min movie -> bitrate ~ 0.667 MB/s
const base = { fileSize: 4 * GB, runtimeMin: 100, tailDone: true, complete: false };

describe("estimateReady", () => {
  it("complete is ready", () => {
    expect(estimateReady({ ...base, contiguousBytes: 0, speed: 0, complete: true }).ready).toBe(true);
  });

  it("fast download only needs the minimum buffer", () => {
    const bitrate = (4 * GB) / 6000;
    const e = estimateReady({ ...base, contiguousBytes: 0, speed: 5e6 });
    expect(e.neededBytes).toBeCloseTo(bitrate * 60, -3);
    expect(e.ready).toBe(false);
    expect(e.etaSec).toBeCloseTo((bitrate * 60) / 5e6, 1);
    expect(estimateReady({ ...base, contiguousBytes: bitrate * 61, speed: 5e6 }).ready).toBe(true);
  });

  it("slow download needs a big head start", () => {
    // 0.4 MB/s * 0.9 safety = 0.36 MB/s; over 6000 s = 2.16 GB -> need 1.84 GB first
    const e = estimateReady({ ...base, contiguousBytes: 1 * GB, speed: 4e5 });
    expect(e.neededBytes).toBeCloseTo(1.84 * GB, -6);
    expect(e.ready).toBe(false);
    expect(e.etaSec).toBeCloseTo((0.84 * GB) / 4e5, 0);
    expect(estimateReady({ ...base, contiguousBytes: 1.85 * GB, speed: 4e5 }).ready).toBe(true);
  });

  it("counts out-of-order pieces, but still needs a contiguous start", () => {
    expect(estimateReady({ ...base, contiguousBytes: 1 * GB, downloadedBytes: 1.9 * GB, speed: 4e5 }).ready).toBe(true);
    const e = estimateReady({ ...base, contiguousBytes: 0, downloadedBytes: 3 * GB, speed: 4e5 });
    expect(e.ready).toBe(false);
    expect(e.etaSec).toBeGreaterThan(0);
  });

  it("not ready without the tail, and unknown ETA at zero speed", () => {
    expect(estimateReady({ ...base, tailDone: false, contiguousBytes: 3 * GB, speed: 1e7 }).ready).toBe(false);
    expect(estimateReady({ ...base, contiguousBytes: 0, speed: 0 }).etaSec).toBeNull();
  });

  it("guesses runtime when unknown", () => {
    expect(estimateReady({ ...base, runtimeMin: null, contiguousBytes: 0, speed: 1e6 }).runtimeGuessed).toBe(true);
  });
});

describe("helpers", () => {
  it("smooths and formats", () => {
    expect(smooth(undefined, 10)).toBe(10);
    expect(smooth(10, 20)).toBe(12.5);
    const w: [number, number][] = [];
    windowMean(w, 0, 100);
    windowMean(w, 60, 200);
    expect(windowMean(w, 150, 300)).toBe(250); // sample at t=0 dropped
    expect(formatDuration(30)).toBe("< 1 min");
    expect(formatDuration(600)).toBe("10 min");
    expect(formatDuration(5400)).toBe("1 h 30 min");
  });
});

describe("canPlay", () => {
  const d = { complete: false, paused: false, ready: null, mainFile: { contiguousBytes: 5 } };
  it("a stopped download with its beginning on disk, but not one still buffering or empty", () => {
    expect(canPlay({ ...d, paused: true })).toBe(true);
    expect(canPlay(d)).toBe(false);
    expect(canPlay({ ...d, paused: true, mainFile: { contiguousBytes: 0 } })).toBe(false);
    expect(canPlay({ ...d, paused: true, mainFile: null })).toBe(false);
    expect(canPlay({ ...d, complete: true, mainFile: null })).toBe(true);
  });
});
