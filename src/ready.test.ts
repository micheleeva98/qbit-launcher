import { describe, expect, it } from "vitest";
import { estimateReady, formatDuration, smooth } from "./ready";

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
    expect(e.neededBytes).toBeCloseTo(bitrate * 90, -3);
    expect(e.ready).toBe(false);
    expect(e.etaSec).toBeCloseTo((bitrate * 90) / 5e6, 1);
    expect(estimateReady({ ...base, contiguousBytes: bitrate * 91, speed: 5e6 }).ready).toBe(true);
  });

  it("slow download needs a big head start", () => {
    // 0.4 MB/s * 0.75 safety = 0.3 MB/s; over 6000 s = 1.8 GB -> need 2.2 GB first
    const e = estimateReady({ ...base, contiguousBytes: 1 * GB, speed: 4e5 });
    expect(e.neededBytes).toBeCloseTo(2.2 * GB, -6);
    expect(e.ready).toBe(false);
    expect(e.etaSec).toBeCloseTo((1.2 * GB) / 4e5, 0);
    expect(estimateReady({ ...base, contiguousBytes: 2.3 * GB, speed: 4e5 }).ready).toBe(true);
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
    expect(formatDuration(30)).toBe("< 1 min");
    expect(formatDuration(600)).toBe("10 min");
    expect(formatDuration(5400)).toBe("1 h 30 min");
  });
});
