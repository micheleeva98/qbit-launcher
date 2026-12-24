import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { DEFAULT_ADVANCED, Prefs } from "./rank";
import { isStalled, replaceRelease } from "./rescue";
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

describe("replaceRelease", () => {
  afterEach(() => vi.restoreAllMocks());
  const prefs: Prefs = { audioLanguage: "any", subtitleLanguage: "none", resolution: "1080p", sizeMode: "balanced", maxSizeGb: 0, ...DEFAULT_ADVANCED };
  const old = d("stalledDL", { hash: "old", name: "x", meta: { tmdbId: 1, title: "Heat", releaseName: "Heat.1995.1080p.BluRay.x264-OLD" } as DownloadView["meta"] });
  const setup = (hashes: string[]) => {
    vi.spyOn(api, "tmdbMovie").mockResolvedValue({ id: 1, title: "Heat", originalTitle: "Heat", altTitles: [], year: 1995, runtime: 170 } as never);
    vi.spyOn(api, "searchStart").mockResolvedValue(1);
    vi.spyOn(api, "searchStop").mockResolvedValue(undefined as never);
    vi.spyOn(api, "searchDelete").mockResolvedValue(undefined as never);
    const results = ["A", "B"].map((g, i) => ({ fileName: `Heat.1995.1080p.BluRay.x264-${g}`, fileSize: 9e9, nbSeeders: 200 - i * 100, nbLeechers: 0, fileUrl: g, descrLink: "", siteUrl: "" }));
    vi.spyOn(api, "searchResults").mockResolvedValue({ status: "Stopped", results, total: 2 } as never);
    const start = vi.spyOn(api, "startDownload");
    for (const h of hashes) start.mockResolvedValueOnce(h as never);
    start.mockResolvedValue("old" as never);
    const remove = vi.spyOn(api, "removeDownload").mockResolvedValue(undefined as never);
    return { start, remove, block: vi.fn() };
  };
  it("skips the same torrent under another name", async () => {
    const { start, remove, block } = setup(["old", "new"]);
    await replaceRelease(old, "stalled", prefs, { block } as never);
    expect(start).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledWith("old", true);
    expect(block).toHaveBeenCalledTimes(1);
  });
  it("keeps the download when only that same torrent is found", async () => {
    const { remove, block } = setup([]);
    await replaceRelease(old, "stalled", prefs, { block } as never);
    expect(remove).not.toHaveBeenCalled();
    expect(block).not.toHaveBeenCalled();
  });
});
