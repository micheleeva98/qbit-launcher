import { describe, expect, it } from "vitest";
import type { TmdbItem } from "./api";
import { buildProfile, cachedRelease, cacheRelease, learn, likeFits, loadLearned, minutesUntil, scoreMovie } from "./tonightEngine";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const movie = (id: number, o: Partial<TmdbItem> = {}): TmdbItem =>
  ({ id, title: `M${id}`, year: 2010, runtime: 110, voteAverage: 7, voteCount: 1000, genreRefs: [], keywords: [], crew: [], cast: [], ...o }) as TmdbItem;

describe("taste profile", () => {
  const heat = movie(1, { genreRefs: [{ id: 80, name: "Crime" }], crew: [{ id: 9, name: "Michael Mann", job: "Director" }] });
  const romcom = movie(2, { genreRefs: [{ id: 10749, name: "Romance" }] });
  const p = buildProfile([{ weight: 1, movie: heat }, { weight: -0.8, movie: romcom }]);
  it("scores liked features up and disliked down, with a reason", () => {
    const collateral = movie(3, { genreRefs: [{ id: 80, name: "Crime" }], crew: [{ id: 9, name: "Michael Mann", job: "Director" }] });
    const nb = movie(4, { genreRefs: [{ id: 10749, name: "Romance" }] });
    const a = scoreMovie(p, collateral);
    expect(a.score).toBeGreaterThan(scoreMovie(p, nb).score);
    expect(a.because?.name).toBe("Michael Mann");
    expect(p.topGenres).toEqual([80]);
  });
  it("learning nudges the profile", () => {
    const s = mem();
    learn(romcom, "started", s);
    learn(romcom, "started", s);
    learn(romcom, "started", s);
    const l = loadLearned(s);
    expect(l.f.g10749).toBeCloseTo(1.5);
    expect(l.starts).toHaveLength(3);
    const p2 = buildProfile([{ weight: 1, movie: heat }, { weight: -0.8, movie: romcom }], l);
    expect(p2.w.get("g10749")!).toBeGreaterThan(p.w.get("g10749")!);
  });
});

describe("finish by", () => {
  it("counts minutes until the time, minus a start delay, rolling past midnight", () => {
    const now = new Date(2026, 11, 9, 21, 0);
    expect(minutesUntil("23:30", now)).toBe(140);
    expect(minutesUntil("00:30", now, 0)).toBe(210);
  });
});

describe("like X but", () => {
  const seed = { runtime: 150, year: 2000 };
  it("applies each option", () => {
    const comedy = movie(5, { runtime: 100, year: 2015, genreRefs: [{ id: 35, name: "" }] });
    const horror = movie(6, { runtime: 140, year: 1990, genreRefs: [{ id: 27, name: "" }] });
    expect(likeFits(comedy, seed, ["shorter", "lighter", "newer"])).toBe(true);
    expect(likeFits(horror, seed, ["shorter"])).toBe(false);
    expect(likeFits(horror, seed, ["darker", "older"])).toBe(true);
    expect(likeFits(horror, seed, ["lighter"])).toBe(false);
  });
});

describe("release cache", () => {
  it("expires after a day and depends on prefs", () => {
    const s = mem();
    cacheRelease(7, "a", null, 0, s);
    expect(cachedRelease(7, "a", 1000, s)).not.toBeNull();
    expect(cachedRelease(7, "b", 1000, s)).toBeNull();
    expect(cachedRelease(7, "a", 25 * 3600_000, s)).toBeNull();
  });
});

import { isWildcard, safeRank, wildGenre } from "./tonightEngine";

describe("safe vs wildcard", () => {
  const anim = movie(10, { genreRefs: [{ id: 16, name: "Animation" }, { id: 35, name: "Comedy" }] });
  const scifi = movie(11, { genreRefs: [{ id: 878, name: "Sci-Fi" }] });
  // likes sci-fi most, animation a fair bit too
  const p = buildProfile([{ weight: 1, movie: scifi }, { weight: 1, movie: scifi }, { weight: 0.6, movie: movie(12, { genreRefs: [{ id: 16, name: "Animation" }] }) }]);
  it("a movie in a genre you like is never a wildcard (Toy Story 3 case)", () => {
    expect(isWildcard({ voteAverage: 7.8, genreRefs: anim.genreRefs }, p, false)).toBe(false);
  });
  it("well rated and outside your genres is", () => {
    const western = { voteAverage: 7.5, genreRefs: [{ id: 37, name: "Western" }] };
    expect(isWildcard(western, p, false)).toBe(true);
    expect(isWildcard({ ...western, voteAverage: 6.5 }, p, false)).toBe(false);
    expect(wildGenre(western, p)).toBe("Western");
  });
  it("without a taste profile only hidden gems are wild", () => {
    const empty = buildProfile([]);
    expect(isWildcard({ voteAverage: 8, genreRefs: [] }, empty, false)).toBe(false);
    expect(isWildcard({ voteAverage: 8, genreRefs: [] }, empty, true)).toBe(true);
  });
  it("better rated safe picks go first (Planet 51 case)", () => {
    expect(safeRank(1, 7.0)).toBeGreaterThan(safeRank(1.5, 5.9));
  });
});
