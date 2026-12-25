import { describe, expect, it } from "vitest";
import type { MovieHit, PersonHit } from "./api";
import { edits, prepare, rankTitles, toAsk, words } from "./titleRank";

let id = 0;
const m = (title: string, year: number, voteCount: number, popularity = 5, x: Partial<MovieHit> = {}): MovieHit => ({
  id: ++id, media: "movie", title, originalTitle: title, year, posterUrl: null, overview: "", popularity, voteCount, ...x,
});
const tv = (title: string, year: number, voteCount: number, popularity = 20) => m(title, year, voteCount, popularity, { media: "tv" });

// vote counts are rough: only their order of size matters
const FAMOUS = [
  m("Tenet", 2020, 10500), m("The Revenant", 2015, 18500), m("Revenge", 2017, 1500), m("Star Wars: Episode III - Revenge of the Sith", 2005, 14000),
  m("Interstellar", 2014, 38000), m("Inception", 2010, 38000), m("Into the Wild", 2007, 9000), m("The Intern", 2015, 7500),
  m("Dune", 2021, 14000), m("Dune", 1984, 3300), m("Dune: Part Two", 2024, 7500), m("The Dark Knight", 2008, 34000), m("Dark", 2017, 300),
  m("Spider-Man", 2002, 19500), m("Spider-Man: No Way Home", 2021, 21000), m("Spider", 2002, 600), m("Se7en", 1995, 22000), m("Seven Samurai", 1954, 4000),
  m("Avengers: Infinity War", 2018, 31000), m("Avengers: Endgame", 2019, 27000), m("The Lord of the Rings: The Fellowship of the Ring", 2001, 26000),
  m("The Lord of the Rings: The Return of the King", 2003, 25000), m("Harry Potter and the Philosopher's Stone", 2001, 28000), m("Harry Potter and the Prisoner of Azkaban", 2004, 22000),
  m("Rocky", 1976, 8000), m("Rocky II", 1979, 4000), m("Blade Runner", 1982, 14500), m("Blade Runner 2049", 2017, 14500), m("Wonder Woman", 2017, 20000), m("Wonder Woman 1984", 2020, 8000),
  m("WALL·E", 2008, 19500), m("It", 2017, 19500), m("It Follows", 2015, 7000), m("Up", 2009, 21000), m("La La Land", 2016, 17500), m("Lady Bird", 2017, 8500),
  m("X-Men", 2000, 11500), m("La città incantata", 2001, 17000, 40, { originalTitle: "千と千尋の神隠し" }), m("Il padrino", 1972, 21500, 60, { originalTitle: "The Godfather" }),
  tv("Game of Thrones", 2011, 25000, 150), tv("Breaking Bad", 2008, 16000, 120), tv("The Office", 2005, 4500, 90), tv("The Bear", 2022, 1100, 40), tv("Dark", 2017, 7000, 40), tv("Dune: Prophecy", 2024, 800, 60),
];
const known = prepare(FAMOUS);
/** the first results as "title year" */
const top = (q: string, live = { titles: [] as MovieHit[], people: [] as PersonHit[] }, n = 1) =>
  rankTitles(q, known, live).slice(0, n).map((f) => (f.kind === "person" ? f.person.name : `${f.hit.title} ${f.hit.year}`));

describe("rankTitles", () => {
  it.each([
    // half-typed
    ["tene", "Tenet 2020"], ["reve", "The Revenant 2015"], ["inters", "Interstellar 2014"], ["int", "Interstellar 2014"], ["the rev", "The Revenant 2015"],
    ["game of thr", "Game of Thrones 2011"], ["breaking", "Breaking Bad 2008"], ["the dark kn", "The Dark Knight 2008"], ["spider", "Spider-Man: No Way Home 2021"],
    // whole titles, long or short
    ["it", "It 2017"], ["up", "Up 2009"], ["dune", "Dune 2021"], ["the bear", "The Bear 2022"], ["la la land", "La La Land 2016"],
    // part of a title, another language, no spaces, initials
    ["infinity war", "Avengers: Infinity War 2018"], ["return of the king", "The Lord of the Rings: The Return of the King 2003"], ["knight", "The Dark Knight 2008"],
    ["the godfather", "Il padrino 1972"], ["citta incantata", "La città incantata 2001"], ["千と", "La città incantata 2001"],
    ["walle", "WALL·E 2008"], ["wall-e", "WALL·E 2008"], ["xmen", "X-Men 2000"], ["thedarkknight", "The Dark Knight 2008"], ["seven", "Se7en 1995"],
    ["lotr", "The Lord of the Rings: The Fellowship of the Ring 2001"], ["got", "Game of Thrones 2011"],
    // typos
    ["intersteller", "Interstellar 2014"], ["incpetion", "Inception 2010"], ["avangers endgame", "Avengers: Endgame 2019"], ["the revanant", "The Revenant 2015"], ["braking bad", "Breaking Bad 2008"],
    ["harry poter", "Harry Potter and the Philosopher's Stone 2001"], ["lord of rings", "The Lord of the Rings: The Fellowship of the Ring 2001"],
    // years, numbers, "season 2"
    ["dune 1984", "Dune 1984"], ["dune (2021)", "Dune 2021"], ["dune 20", "Dune 2021"], ["blade runner 2049", "Blade Runner 2049 2017"], ["wonder woman 1984", "Wonder Woman 1984 2020"], ["wonder woman 2017", "Wonder Woman 2017"],
    ["rocky 2", "Rocky II 1979"], ["dune part 2", "Dune: Part Two 2024"], ["the office season 3", "The Office 2005"], ["breaking bad s02", "Breaking Bad 2008"], ["dark tv show", "Dark 2017"],
  ])("%s → %s", (q, want) => expect(top(q)).toEqual([want]));

  it("famous titles stay above obscure ones TMDB puts first", () => {
    const junk = [m("Tene", 2011, 0, 0.1), m("Tenebre", 1982, 700, 3), m("Teneke", 1998, 1, 0.1), m("Reve", 2001, 0, 0.1), m("La Reve", 2014, 2, 0.2)];
    expect(top("tene", { titles: junk, people: [] }, 3)).toEqual(["Tenet 2020", "Tenebre 1982", "Tene 2011"]);
    expect(top("reve", { titles: junk, people: [] })).toEqual(["The Revenant 2015"]);
  });
  it("new releases with few votes count by today's popularity", () => {
    const live = { titles: [m("Tennessee Nights", 1999, 40, 0.5), m("Tenfold", 2026, 12, 250)], people: [] };
    expect(top("ten", live, 2)).toEqual(["Tenet 2020", "Tenfold 2026"]);
  });
  it("a title TMDB knows by another name still shows", () => {
    expect(top("spirited away", { titles: [FAMOUS.find((h) => h.title === "La città incantata")!], people: [] })).toEqual(["La città incantata 2001"]);
  });
  it("answers to an earlier text have to fit the new one", () => {
    const old = { titles: [m("Something Else", 2020, 9000)], people: [] };
    expect(rankTitles("qwxz", known, old, true)).toEqual([]);
    expect(rankTitles("qwxz", known, old)).toHaveLength(1);
  });
  it("finds people, with what they're known for", () => {
    const nolan = { id: 525, name: "Christopher Nolan", profileUrl: null, titles: [FAMOUS[5], FAMOUS[4]] };
    const nobody = { id: 9, name: "Dune Smith", profileUrl: null, titles: [] };
    expect(top("christopher nolan", { titles: [], people: [nolan] }, 3)).toEqual(["Christopher Nolan", "Inception 2010", "Interstellar 2014"]);
    expect(top("nolan", { titles: [m("Nolan", 2012, 1, 0.1)], people: [nolan] }, 3)).toEqual(["Christopher Nolan", "Inception 2010", "Interstellar 2014"]);
    expect(top("dune", { titles: [], people: [nobody] })).toEqual(["Dune 2021"]);
  });
  it("nothing for nonsense", () => {
    expect(rankTitles("zzqqxx", known)).toEqual([]);
    expect(rankTitles("  - ", known)).toEqual([]);
  });
});

describe("search text", () => {
  it("words", () => expect(words("L'été & WALL·E")).toEqual(["lete", "and", "wall", "e"]));
  it("edits count a swap once and give up early", () => {
    expect(edits("incpetion", "inception", 2)).toBe(1);
    expect(edits("abc", "xyz", 1)).toBe(2);
  });
  it("asks TMDB without the year or season", () => {
    expect(toAsk("Dune 2021")).toEqual([{ query: "Dune", year: 2021 }, { query: "Dune 2021" }]);
    expect(toAsk("the office season 3")).toEqual([{ query: "the office season 3" }, { query: "the office" }]);
    expect(toAsk(" Heat ")).toEqual([{ query: "Heat" }]);
  });
});
