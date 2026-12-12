import { describe, expect, it } from "vitest";
import type { FilmFacts } from "./api";
import { pickSeeds, rerank } from "./profile";
import { buildProfile, emptyLearned } from "./tonightEngine";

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
    const picked = pickSeeds(seeds, f, 40);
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
    const seeds = Array.from({ length: 1000 }, () => ({ weight: 1, movie: facts(DRAMA) }));
    const p = buildProfile(seeds, learned);
    expect(p.w.get("g18")!).toBeGreaterThan(p.w.get("g16")!);
    expect(p.topGenres[0]).toBe(DRAMA);
  });
});
