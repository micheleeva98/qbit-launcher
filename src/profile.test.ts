import { describe, expect, it } from "vitest";
import type { FilmFacts } from "./api";
import { dailyRandom, pickSeeds, predict, quality, rerank, watchlistSeeds } from "./profile";
import { buildProfile, emptyLearned, topDirectors } from "./tonightEngine";

const facts = (genre: number, year = 2010): FilmFacts => ({ collection: null, year, genreRefs: [{ id: genre, name: `G${genre}` }], keywords: [], crew: [], cast: [] });
const ANIM = 16;
const DRAMA = 18;
const THRILLER = 53;

describe("pickSeeds", () => {
  it("gives each genre seats by its weight, not just the top weights", () => {
    // 10 recent animated films at full weight, 300 older dramas/thrillers at 0.5
    const seeds = [
      ...Array.from({ length: 10 }, (_, i) => ({ id: i + 1, title: "a", weight: 1 })),
      ...Array.from({ length: 200 }, (_, i) => ({ id: 100 + i, title: "d", weight: 0.5 })),
      ...Array.from({ length: 100 }, (_, i) => ({ id: 400 + i, title: "t", weight: 0.5 })),
      { id: 999, title: "hated", weight: -1 },
    ];
    const f: Record<string, FilmFacts> = {};
    for (const s of seeds) f[s.id] = facts(s.id <= 10 ? ANIM : s.id < 400 ? DRAMA : THRILLER);
    const picked = pickSeeds(seeds, f, "2026-12-24", 40);
    const count = (g: number) => picked.filter((s) => s.weight > 0 && f[s.id].genreRefs[0].id === g).length;
    expect(picked.filter((s) => s.weight > 0)).toHaveLength(40);
    expect(count(ANIM)).toBeLessThanOrEqual(4); // 10 of 160 weight ≈ 6%
    expect(count(DRAMA)).toBeGreaterThan(count(THRILLER));
    expect(picked.some((s) => s.id === 999)).toBe(true);
  });
});

describe("rerank", () => {
  it("follows your profile and spreads genres", () => {
    const profile = buildProfile([
      { weight: 1, movie: facts(DRAMA) },
      { weight: -1, movie: facts(ANIM) },
    ]);
    const items = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
    const f: Record<string, FilmFacts> = { 1: facts(ANIM), 2: facts(ANIM), 3: facts(ANIM), 4: facts(DRAMA), 5: facts(DRAMA), 6: facts(THRILLER) };
    const out = rerank(items, profile, f).map((m) => m.id);
    expect(out[0]).toBe(4);
    expect(out.slice(0, 3)).not.toContain(1);
  });
});

describe("learned nudges", () => {
  it("can't outweigh a long history", () => {
    const learned = { ...emptyLearned(), f: { g16: 3 } };
    const seeds = Array.from({ length: 1000 }, (_, i) => (i % 2 ? { weight: 1, movie: facts(DRAMA) } : { weight: -0.5, movie: facts(THRILLER) }));
    const p = buildProfile(seeds, learned);
    expect(p.w.get("g18")!).toBeGreaterThan(p.w.get("g16")!);
    expect(p.topGenres[0]).toBe(DRAMA);
  });
});

describe("directors against genres", () => {
  const film = (genre: number, director: number): FilmFacts => ({ ...facts(genre), crew: [{ id: director, name: `D${director}`, job: "Director" }] });
  // 800 dramas slightly above average, 400 thrillers slightly below; one
  // director always 5★ (thrillers), another always 1★ (dramas).
  const seeds = [
    ...Array.from({ length: 800 }, (_, i) => ({ weight: i % 3 ? 0.25 : -0.25, movie: film(DRAMA, 100 + i) })),
    ...Array.from({ length: 400 }, (_, i) => ({ weight: i % 3 ? -0.25 : 0.25, movie: film(THRILLER, 2000 + i) })),
    ...Array.from({ length: 6 }, () => ({ weight: 1, movie: film(THRILLER, 1) })),
    ...Array.from({ length: 6 }, () => ({ weight: -1, movie: film(DRAMA, 2) })),
  ];
  const p = buildProfile(seeds);
  it("a director you love beats the genre of one you hate", () => {
    expect(predict({ id: 1 }, p, film(THRILLER, 1))).toBeGreaterThan(1);
    expect(predict({ id: 2 }, p, film(DRAMA, 2))).toBeLessThan(-0.5);
  });
  it("lists the directors you rate highly", () => {
    expect(topDirectors(p, seeds).map((d) => d.name)).toEqual(["D1"]);
  });
  it("only 👍 still gives a taste", () => {
    const only = buildProfile(Array.from({ length: 200 }, () => ({ weight: 0.75, thumb: true, movie: facts(DRAMA) })));
    expect(only.w.get("g18")!).toBeGreaterThan(0.5);
  });
});

describe("quality", () => {
  it("prefers better rated films, but not on a handful of votes", () => {
    expect(quality({ id: 1, voteAverage: 8, voteCount: 5000 })).toBeGreaterThan(quality({ id: 2, voteAverage: 9.5, voteCount: 10 }));
    expect(quality({ id: 3, voteAverage: 5, voteCount: 5000 })).toBeLessThan(0);
    expect(quality({ id: 4 })).toBe(0);
  });
});

describe("daily rotation", () => {
  const seeds = Array.from({ length: 300 }, (_, i) => ({ id: i + 1, title: "x", weight: 1 }));
  const f = Object.fromEntries(seeds.map((s) => [s.id, facts(DRAMA)]));
  const ids = (day: string) => pickSeeds(seeds, f, day).map((s) => s.id);
  it("same favourites all day, others tomorrow", () => {
    expect(ids("2026-12-24")).toEqual(ids("2026-12-24"));
    const today = new Set(ids("2026-12-24"));
    expect(ids("2026-12-25").filter((x) => today.has(x)).length).toBeLessThan(20);
  });
  it("spreads evenly and picks a few saved films", () => {
    const mean = seeds.reduce((a, s) => a + dailyRandom(s.id, "2026-12-24"), 0) / seeds.length;
    expect(mean).toBeGreaterThan(0.4);
    expect(mean).toBeLessThan(0.6);
    const wl = seeds.map((s) => ({ tmdbId: s.id, title: "x", year: 2000, posterUrl: null, addedAt: 0 }));
    expect(watchlistSeeds(wl, "2026-12-24")).toHaveLength(8);
  });
});
