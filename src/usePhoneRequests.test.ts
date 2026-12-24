import { afterEach, describe, expect, it, vi } from "vitest";
import { api, Settings } from "./api";
import { DEFAULT_ADVANCED } from "./rank";
import { handlePhoneRequest, PhoneDeps } from "./usePhoneRequests";

afterEach(() => vi.restoreAllMocks());
const prefs = { audioLanguage: "any", subtitleLanguage: "none", resolution: "1080p", sizeMode: "balanced", maxSizeGb: 0, ...DEFAULT_ADVANCED };
const deps = (extra: Partial<PhoneDeps> = {}): PhoneDeps => ({
  connected: true,
  settings: { prefs } as unknown as Settings,
  items: [],
  refresh: () => {},
  watchlist: { add: vi.fn(), remove: vi.fn() },
  feedback: { setEpisodes: vi.fn() },
  ...extra,
});
const heat = { id: 1, title: "Heat", originalTitle: "Heat", altTitles: [], year: 1995, runtime: 170 };
const setup = (names: string[]) => {
  vi.spyOn(api, "tmdbMovie").mockResolvedValue(heat as never);
  vi.spyOn(api, "searchStart").mockResolvedValue(1);
  vi.spyOn(api, "searchStop").mockResolvedValue(undefined as never);
  vi.spyOn(api, "searchDelete").mockResolvedValue(undefined as never);
  const results = names.map((fileName) => ({ fileName, fileSize: 9e9, nbSeeders: 100, nbLeechers: 0, fileUrl: "u", descrLink: "", siteUrl: "" }));
  vi.spyOn(api, "searchResults").mockResolvedValue({ status: "Stopped", results, total: results.length } as never);
  return vi.spyOn(api, "startDownload").mockResolvedValue("h" as never);
};

describe("phone requests", () => {
  it("downloads the best release with your preferences", async () => {
    const start = setup(["Heat.1995.720p.BluRay.x264-A", "Heat.1995.1080p.BluRay.x264-B"]);
    const r = await handlePhoneRequest({ key: "movie:1", kind: "movie", id: 1 }, deps());
    expect(r.ok).toBe(true);
    expect(start.mock.calls[0][2]).toMatchObject({ tmdbId: 1, releaseName: "Heat.1995.1080p.BluRay.x264-B" });
  });
  it("says so when nothing fits, or it's already there", async () => {
    const start = setup([]);
    expect((await handlePhoneRequest({ key: "movie:1", kind: "movie", id: 1 }, deps())).ok).toBe(false);
    const items = [{ meta: { tmdbId: 1 } }] as unknown as PhoneDeps["items"];
    expect(await handlePhoneRequest({ key: "movie:1", kind: "movie", id: 1 }, deps({ items }))).toEqual({ ok: true, text: "Already in your library." });
    expect(start).not.toHaveBeenCalled();
  });
  it("changes the watchlist", async () => {
    setup([]);
    const d = deps();
    await handlePhoneRequest({ key: "watch:1", kind: "watchlist", id: 1, on: true }, d);
    await handlePhoneRequest({ key: "watch:1", kind: "watchlist", id: 1, on: false }, d);
    expect(d.watchlist.add).toHaveBeenCalledWith(heat);
    expect(d.watchlist.remove).toHaveBeenCalledWith(1);
  });
});
