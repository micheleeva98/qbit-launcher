import { describe, expect, it } from "vitest";
import type { NowPlaying } from "./phoneApi";
import { playingInfo } from "./phonePlaying";
import type { DownloadView } from "./useDownloads";

const file = (season: number, episode: number, index: number, progress = 1) => ({ index, name: `Show/S${season}E${episode}.mkv`, season, episode, progress });
const dl = (hash: string, episodes: ReturnType<typeof file>[]) =>
  ({ hash, name: hash, complete: true, meta: { media: "tv", tmdbId: 7, title: "Show" }, mainFile: null, episodes }) as unknown as DownloadView;
const on = (hash: string, name: string) => ({ hash, name, status: null }) as NowPlaying;

describe("playingInfo", () => {
  const items = [dl("a", [file(1, 1, 0), file(1, 2, 1), file(1, 3, 2, 0.4)]), dl("b", [file(2, 1, 0)])];
  it("finds the episodes around the one playing", () => {
    const i = playingInfo(on("a", "Show/S1E2.mkv"), items);
    expect([i.title, i.ep?.key, i.prev?.key, i.next?.key, i.next?.playable]).toEqual(["Show", "S01E02", "S01E01", "S01E03", false]);
  });
  it("crosses seasons, also between downloads", () => {
    expect(playingInfo(on("a", "Show/S1E3.mkv"), items).next).toMatchObject({ key: "S02E01", hash: "b" });
    expect(playingInfo(on("b", "Show/S2E1.mkv"), items).prev).toMatchObject({ key: "S01E03", hash: "a" });
  });
  it("doesn't jump to the next season over episodes still in this one", () => {
    const gap = [dl("a", [file(1, 1, 0), file(1, 3, 1)]), dl("b", [file(2, 1, 0)])];
    expect(playingInfo(on("a", "Show/S1E1.mkv"), gap).next).toBeNull();
  });
  it("a movie, or a download removed meanwhile, has none", () => {
    const m = { ...dl("m", []), meta: { title: "Heat", tmdbId: 1 } } as unknown as DownloadView;
    expect(playingInfo(on("m", "Heat.mkv"), [m])).toMatchObject({ title: "Heat", ep: null, next: null });
    expect(playingInfo(on("x", "a/Heat.1995.mkv"), []).title).toBe("Heat.1995.mkv");
  });
});
