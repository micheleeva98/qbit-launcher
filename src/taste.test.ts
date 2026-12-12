import { describe, expect, it } from "vitest";
import { buildTaste, fitsMood, mixCandidates, moodFocus, recentlyShown, rememberShown } from "./taste";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const ids = (xs: { id: number }[]) => xs.map((x) => x.id);

describe("mixCandidates", () => {
  it("interleaves 2 personal then 1 popular, no duplicates", () => {
    const p = [1, 2, 3, 4].map((id) => ({ id }));
    const q = [10, 2, 11].map((id) => ({ id }));
    expect(ids(mixCandidates(p, q, () => false, new Set()))).toEqual([1, 2, 10, 3, 4, 11]);
  });
  it("drops skipped and puts recently shown last", () => {
    const p = [1, 2, 3].map((id) => ({ id }));
    expect(ids(mixCandidates(p, [{ id: 9 }], (m) => m.id === 2, new Set([1])))).toEqual([9, 3, 1]);
  });
});

describe("recently shown", () => {
  it("remembers for 7 days", () => {
    const s = mem();
    const day = 86400_000;
    rememberShown([5], 0, s);
    rememberShown([6], 3 * day, s);
    expect([...recentlyShown(5 * day, s)].sort()).toEqual([5, 6]);
    expect([...recentlyShown(8 * day, s)]).toEqual([6]);
  });
});

describe("fitsMood", () => {
  const m = { runtime: 95, genreRefs: [{ id: 35 }], voteAverage: 7.5, voteCount: 800, year: 2025 };
  const now = new Date("2026-12-09");
  it("checks runtime against the time you have and the mood cap", () => {
    expect(fitsMood(m, { key: "x", label: "", genres: [] }, 90, now)).toBe(false);
    expect(fitsMood(m, { key: "x", label: "", genres: [], maxRuntime: 90 }, 0, now)).toBe(false);
    expect(fitsMood(m, { key: "x", label: "", genres: [] }, 120, now)).toBe(true);
  });
  it("checks genres, hidden gems and new releases", () => {
    expect(fitsMood(m, { key: "x", label: "", genres: [27] }, 0, now)).toBe(false);
    expect(fitsMood(m, { key: "x", label: "", genres: [], gem: true }, 0, now)).toBe(true);
    expect(fitsMood({ ...m, voteCount: 9000 }, { key: "x", label: "", genres: [], gem: true }, 0, now)).toBe(false);
    expect(fitsMood({ ...m, year: 2019 }, { key: "x", label: "", genres: [], sinceDays: 730 }, 0, now)).toBe(false);
  });
});

describe("Laugh mood", () => {
  const laugh = { key: "laugh", label: "", genres: [35], without: [16] };
  const base = { runtime: 95, voteAverage: 7, voteCount: 900, year: 2015 };
  it("keeps animation out and puts real comedies first", () => {
    expect(fitsMood({ ...base, genreRefs: [{ id: 16 }, { id: 35 }, { id: 10751 }] }, laugh, 0)).toBe(false);
    expect(fitsMood({ ...base, genreRefs: [{ id: 35 }] }, laugh, 0)).toBe(true);
    expect(moodFocus({ genreRefs: [{ id: 35 }, { id: 18 }] }, laugh)).toBe(1);
    expect(moodFocus({ genreRefs: [{ id: 18 }, { id: 35 }] }, laugh)).toBe(0.4);
    expect(moodFocus({ genreRefs: [{ id: 18 }] }, laugh)).toBe(0);
  });
});

describe("buildTaste", () => {
  it("keeps watchlist films in suggestions (still a seed, not excluded)", () => {
    const now = Date.now();
    const { seeds, exclude } = buildTaste([], [{ tmdbId: 42, title: "Saved", year: 2020, posterUrl: null, addedAt: now }], null, now);
    expect(exclude).not.toContain(42);
    expect(seeds.find((s) => s.id === 42)?.weight).toBeGreaterThan(0);
  });
});
