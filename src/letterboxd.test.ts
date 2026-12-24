import { describe, expect, it } from "vitest";
import { csvKind, knownMatches, mergeImport, parseCsv, parseExport, starsToRating } from "./letterboxd";
import type { MovieHit } from "./api";
import type { FeedbackState } from "./useFeedback";
import { buildTaste } from "./taste";

const WATCHED = `Date,Name,Year,Letterboxd URI
2018-08-15,Mad Max: Fury Road,2015,https://boxd.it/a
2018-08-15,"Crazy, Stupid, Love.",2011,https://boxd.it/b
2024-03-01,Some Film,2020,https://boxd.it/c
`;
const RATINGS = `﻿Date,Name,Year,Letterboxd URI,Rating\r
2024-08-02,Mad Max: Fury Road,2015,https://boxd.it/a,4.5\r
2020-10-07,"Crazy, Stupid, Love.",2011,https://boxd.it/b,2\r
2021-01-01,Only Rated,1999,https://boxd.it/d,3\r
`;

const hit = (id: number, title = `M${id}`): MovieHit => ({ id, title, originalTitle: title, year: 2000, posterUrl: null, overview: "", popularity: 0, voteCount: 0 });
const empty = (): FeedbackState => ({ liked: [], disliked: [], seen: [], tv: [] });

describe("Letterboxd CSV", () => {
  it("parses quotes, commas and CRLF", () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3')).toEqual([
      ["a", "b, c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });
  it("tells the files apart", () => {
    expect(csvKind(WATCHED)).toBe("watched");
    expect(csvKind(RATINGS)).toBe("ratings");
    expect(csvKind("Date,Name\n")).toBe(null);
  });
  it("merges both files by link", () => {
    const films = parseExport([
      { kind: "watched", text: WATCHED },
      { kind: "ratings", text: RATINGS },
    ]);
    expect(films).toHaveLength(4);
    const mad = films.find((f) => f.uri === "https://boxd.it/a")!;
    expect(mad).toMatchObject({ title: "Mad Max: Fury Road", year: 2015, stars: 4.5 });
    expect(new Date(mad.watchedAt!).getFullYear()).toBe(2018);
    expect(new Date(mad.ratedAt!).getMonth()).toBe(7);
    expect(films.find((f) => f.uri === "https://boxd.it/b")!.title).toBe("Crazy, Stupid, Love.");
  });
  it("maps stars to 👍/👎", () => {
    expect([5, 4, 3.5, 2.5, 2, 0.5, null].map(starsToRating)).toEqual(["liked", "liked", null, null, "disliked", "disliked", null]);
  });
});

describe("mergeImport", () => {
  const films = parseExport([
    { kind: "watched", text: WATCHED },
    { kind: "ratings", text: RATINGS },
  ]);
  const matched = films.map((film, i) => ({ film, hit: hit(i + 1) }));

  it("adds to Watched and rates from stars", () => {
    const r = mergeImport(empty(), matched);
    expect(r.added).toBe(4);
    expect(r.state.seen).toHaveLength(4);
    expect(r.state.liked.map((x) => x.id)).toEqual([1]);
    expect(r.state.disliked.map((x) => x.id)).toEqual([2]);
    expect(r.state.seen.find((x) => x.id === 4)!.stars).toBe(3);
  });

  it("is idempotent", () => {
    const once = mergeImport(empty(), matched).state;
    const twice = mergeImport(once, matched);
    expect(twice.state).toEqual(once);
    expect(twice.added).toBe(0);
    expect(twice.rated).toBe(0);
  });

  it("keeps ratings given in the app, follows new stars for imported ones", () => {
    const start = empty();
    start.disliked.push({ id: 1, title: "M1", at: 5 }); // you 👎'd it in the app
    start.seen.push({ id: 1, title: "M1", at: 5 });
    const r = mergeImport(start, matched).state;
    expect(r.disliked.some((x) => x.id === 1)).toBe(true);
    expect(r.liked.some((x) => x.id === 1)).toBe(false);
    expect(r.seen.find((x) => x.id === 1)!.at).toBe(5);
    // re-rated on Letterboxd: 2★ → 4★
    const again = matched.map((m) => (m.hit.id === 2 ? { ...m, film: { ...m.film, stars: 4 } } : m));
    const r2 = mergeImport(r, again).state;
    expect(r2.liked.some((x) => x.id === 2)).toBe(true);
    expect(r2.disliked.some((x) => x.id === 2)).toBe(false);
  });

  it("remembers matches so a re-import skips TMDB", () => {
    const st = mergeImport(empty(), matched).state;
    expect(knownMatches(st).get("https://boxd.it/a")!.id).toBe(1);
  });

  it("old top ratings still count for taste, old unrated films fade out", () => {
    const st = mergeImport(empty(), matched).state;
    const now = new Date(2026, 11, 12).getTime();
    const { seeds, exclude } = buildTaste([], [], st, now);
    const w = (id: number) => seeds.find((s) => s.id === id)?.weight;
    expect(w(1)).toBeGreaterThan(0.05); // 4.5★ from 2024
    expect(w(2)).toBeLessThan(0); // 2★
    expect(w(3)).toBeUndefined(); // watched 2024, unrated: faded
    expect(exclude).toEqual(expect.arrayContaining([1, 2, 3, 4]));
  });

  it("a recent 3★ watch is not a 'more like this' seed", () => {
    const now = new Date(2026, 11, 12).getTime();
    const st = empty();
    st.seen.push({ id: 7, title: "Meh", at: now - 86400_000, stars: 3 }, { id: 8, title: "Great", at: now - 86400_000, stars: 5 }, { id: 9, title: "Unrated", at: now - 86400_000 });
    const { seeds } = buildTaste([], [], st, now);
    const w = (id: number) => seeds.find((s) => s.id === id)?.weight ?? 0;
    expect(w(7)).toBeLessThan(0.25);
    expect(w(8)).toBeGreaterThan(0.9);
    expect(w(9)).toBeGreaterThan(0.9);
  });
});

describe("taste profile from the whole history", () => {
  it("every rating counts the same, wherever it came from and however old", async () => {
    const { profileSeeds } = await import("./taste");
    const old = new Date(2018, 7, 15).getTime();
    const st = empty();
    st.seen.push({ id: 1, title: "A", at: old, stars: 5 }, { id: 2, title: "B", at: old, stars: 3 }, { id: 3, title: "C", at: old, stars: 1 });
    st.disliked.push({ id: 3, title: "C", at: old, stars: 1, lb: "x" });
    st.seen.push({ id: 4, title: "In app", at: Date.now() }); // watched here, unrated
    st.liked.push({ id: 5, title: "App 👍", at: Date.now() });
    st.liked.push({ id: 6, title: "LB 4.5", at: old, stars: 4.5, lb: "y" });
    const w = new Map(profileSeeds(st).map((s) => [s.id, s.weight]));
    expect(w.get(1)).toBe(1);
    expect(w.get(2)).toBe(0); // 3★: average, but known
    expect(w.get(3)).toBe(-1);
    expect(w.has(4)).toBe(false);
    expect(w.get(5)).toBe(w.get(6)); // app 👍 = 4.5★
  });
  it("effects are in stars, however many films there are", async () => {
    const { buildProfile } = await import("./tonightEngine");
    const movie = { genreRefs: [{ id: 18, name: "Drama" }], year: 2000 };
    const p = buildProfile(Array.from({ length: 2000 }, (_, i) => ({ weight: i % 2 ? 1 : 0.5, movie })));
    expect(Math.abs(p.w.get("g18")!)).toBeLessThan(2);
    expect(p.topGenres).toEqual([18]);
  });
});
