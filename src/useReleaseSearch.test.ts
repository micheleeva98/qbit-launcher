import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, SearchResult } from "./api";
import { setUiLang, t } from "./i18n";
import { searchesIdle, searchReleases } from "./useReleaseSearch";

const r = (fileName: string) => ({ fileName }) as SearchResult;
const LIMIT = "qBittorrent allows at most 5 running searches. Stop one first.";

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(api, "searchStop").mockResolvedValue(undefined as never);
  vi.spyOn(api, "searchDelete").mockResolvedValue(undefined as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  setUiLang("en");
});

describe("searchReleases", () => {
  it("time spent waiting for a slot doesn't count against the search", async () => {
    let id = 0;
    const startedAt = new Map<number, number>();
    vi.spyOn(api, "searchStart").mockImplementation(async () => (startedAt.set(++id, Date.now()), id));
    // every search takes 20 s to find its one result
    vi.spyOn(api, "searchResults").mockImplementation(async (job, offset) => {
      const ready = Date.now() - startedAt.get(job)! >= 20_000;
      return { status: ready ? "Stopped" : "Running", results: ready && !offset ? [r(`r${job}`)] : [], total: ready ? 1 : 0 } as never;
    });
    const done = Promise.all([1, 2, 3, 4, 5].map((q) => searchReleases([`q${q}`], undefined, 30_000).done));
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await done).map((x) => x.length)).toEqual([1, 1, 1, 1, 1]);
    expect(searchesIdle()).toBe(true);
  });
  it("survives a failed poll", async () => {
    vi.spyOn(api, "searchStart").mockResolvedValue(1);
    vi.spyOn(api, "searchResults")
      .mockRejectedValueOnce("timeout")
      .mockResolvedValue({ status: "Stopped", results: [r("a")], total: 1 } as never);
    const { done } = searchReleases(["q"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await done).toHaveLength(1);
  });
  it("retries when qBittorrent is full, in Italian too", async () => {
    setUiLang("it");
    const start = vi.spyOn(api, "searchStart").mockRejectedValueOnce(t(LIMIT)).mockResolvedValue(1);
    vi.spyOn(api, "searchResults").mockResolvedValue({ status: "Stopped", results: [r("a")], total: 1 } as never);
    const { done } = searchReleases(["q"]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await done).toHaveLength(1);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
