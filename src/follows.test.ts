import { describe, expect, it } from "vitest";
import { newEpisodes } from "./useFollows";

describe("newEpisodes", () => {
  it("lists the gap since the last known episode", () => {
    expect(newEpisodes("S02E03", { season: 2, episode: 5 })).toEqual([
      { season: 2, episode: 4 },
      { season: 2, episode: 5 },
    ]);
  });
  it("starts a new season from episode 1", () => {
    expect(newEpisodes("S01E10", { season: 2, episode: 1 })).toEqual([{ season: 2, episode: 1 }]);
  });
  it("nothing new, or nothing known yet", () => {
    expect(newEpisodes("S02E05", { season: 2, episode: 5 })).toEqual([]);
    expect(newEpisodes(null, { season: 2, episode: 5 })).toEqual([]);
  });
  it("caps a long gap at 5", () => {
    expect(newEpisodes("S01E01", { season: 1, episode: 20 })).toHaveLength(5);
  });
});
