import { describe, expect, it } from "vitest";
import { isStalled } from "./rescue";
import type { DownloadView } from "./useDownloads";

const d = (state: string, extra: Partial<DownloadView> = {}) =>
  ({ hash: "h", state, complete: false, paused: false, dlspeed: 0, numSeeds: 0, meta: null, ...extra }) as unknown as DownloadView;

describe("isStalled", () => {
  it("no seeds and nothing arriving while it should download", () => {
    expect(isStalled(d("stalledDL"))).toBe(true);
    expect(isStalled(d("metaDL"))).toBe(true);
  });
  it("not when qBittorrent is holding it back or checking it", () => {
    for (const s of ["queuedDL", "checkingDL", "checkingResumeData", "moving", "error", "missingFiles"]) expect(isStalled(d(s))).toBe(false);
  });
  it("not when paused, done, seeded or waiting for another download", () => {
    expect(isStalled(d("stoppedDL", { paused: true }))).toBe(false);
    expect(isStalled(d("stalledDL", { complete: true }))).toBe(false);
    expect(isStalled(d("stalledDL", { numSeeds: 2 }))).toBe(false);
    expect(isStalled(d("stoppedDL", { meta: { queuedAfter: "x" } as DownloadView["meta"] }))).toBe(false);
  });
});
