import { describe, expect, it, vi } from "vitest";
import { api, type MovieHit } from "./api";
import { searchTitle, splitYear, suggestTitles } from "./findTitle";

const hit = (id: number, title: string, year: number) => ({ id, title, originalTitle: title, year }) as MovieHit;

describe("searchTitle", () => {
  it("splits a year at the end", () => {
    expect(splitYear("Dune 2021")).toEqual({ q: "Dune", year: 2021 });
    expect(splitYear("Dune (2021)")).toEqual({ q: "Dune", year: 2021 });
    expect(splitYear("1917")).toBeNull();
    expect(splitYear("Dune")).toBeNull();
  });
  it("a number that is part of the title finds that movie first", async () => {
    const search = async (_q: string, year?: number) => (year ? [] : [hit(1, "Blade Runner 2049", 2017)]);
    expect((await searchTitle("blade runner 2049", search)).map((h) => h.id)).toEqual([1]);
  });
  it("a year puts the movie from that year first, without repeats", async () => {
    const search = async (_q: string, year?: number) => (year ? [hit(2, "Dune", 2021)] : [hit(3, "Dune", 1984), hit(2, "Dune", 2021)]);
    expect((await searchTitle("Dune 2021", search)).map((h) => h.id)).toEqual([2, 3]);
  });
  it("without a year searches once", async () => {
    const search = vi.fn(async () => [hit(4, "Heat", 1995)]);
    await searchTitle(" Heat ", search);
    expect(search.mock.calls).toEqual([["Heat"]]);
  });
});

describe("suggestTitles", () => {
  it("ignores a half-typed year that finds nothing", async () => {
    vi.spyOn(api, "tmdbSearchTv").mockResolvedValue([]);
    const movies = vi.spyOn(api, "tmdbSearchMovies").mockImplementation(async (q) => (q === "dune" ? [hit(2, "Dune", 2021)] : []));
    for (const typed of ["dune", "dune 2", "dune 20", "dune (202"]) expect((await suggestTitles(typed)).map((h) => h.id)).toEqual([2]);
    movies.mockClear();
    expect(await suggestTitles("dune x")).toEqual([]);
    expect(movies).toHaveBeenCalledTimes(1);
  });
});
