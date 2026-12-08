import { describe, expect, it } from "vitest";
import { IT } from "./i18n.it";
import { setUiLang, t, tn } from "./i18n";
import { nearest } from "./tvmode";

const sources = import.meta.glob(["./*.ts", "./*.tsx", "!./*.test.ts", "!./i18n*"], { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;
const keys = new Set<string>();
for (const s of Object.values(sources)) {
  for (const m of s.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
  for (const m of s.matchAll(/\btn\(\s*[^,]+,\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"/g)) {
    keys.add(JSON.parse(`"${m[1]}"`));
    keys.add(JSON.parse(`"${m[2]}"`));
  }
}
const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

describe("Italian translation", () => {
  it("covers every UI string", () => {
    expect(keys.size).toBeGreaterThan(300);
    expect([...keys].filter((k) => !(k in IT))).toEqual([]);
  });
  it("keeps the same {placeholders}", () => {
    expect(Object.entries(IT).filter(([k, v]) => vars(k).join() !== vars(v).join())).toEqual([]);
  });
  it("translates and fills placeholders, falls back to English", () => {
    setUiLang("it");
    expect(t("Season {n}", { n: 2 })).toBe("Stagione 2");
    expect(tn(1, "{n} seed", "{n} seeds")).toBe("1 seed");
    expect(t("not a key")).toBe("not a key");
    setUiLang("en");
    expect(t("Season {n}", { n: 2 })).toBe("Season 2");
  });
});

describe("TV mode navigation", () => {
  const r = (x: number, y: number, w = 100, h = 40) =>
    ({ left: x, top: y, right: x + w, bottom: y + h, width: w, height: h, x, y }) as DOMRect;
  const el = (name: string) => ({ name }) as unknown as HTMLElement;
  const a = el("a"), b = el("b"), c = el("c"), d = el("d");
  const grid = [
    { el: a, r: r(0, 0) },
    { el: b, r: r(120, 0) },
    { el: c, r: r(0, 60) },
    { el: d, r: r(240, 60) },
  ];
  it("moves to the nearest element in each direction", () => {
    expect(nearest(r(0, 0), "right", grid.slice(1))).toBe(b);
    expect(nearest(r(0, 0), "down", grid.slice(1))).toBe(c);
    expect(nearest(r(120, 0), "down", [grid[0], grid[2], grid[3]])).toBe(c);
    expect(nearest(r(0, 60), "up", [grid[1], grid[3]])).toBe(b);
    expect(nearest(r(0, 0), "left", grid.slice(1))).toBeNull();
  });
});
