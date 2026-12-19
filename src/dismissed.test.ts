import { describe, expect, it } from "vitest";
import { continueKey, isDismissed } from "./dismissed";

describe("don't continue", () => {
  it("keys by TMDB id, falls back to the torrent", () => {
    expect(continueKey("tv", 5)).toBe("tv:5");
    expect(continueKey(undefined, 7)).toBe("movie:7");
    expect(continueKey("movie", null, "abc")).toBe("hash:abc");
  });
  it("hides until you play it again", () => {
    const d = { "movie:7": 1000 };
    expect(isDismissed(d, "movie:7", 900)).toBe(true);
    expect(isDismissed(d, "movie:7", 1500)).toBe(false);
    expect(isDismissed(d, "tv:7", 0)).toBe(false);
  });
});
