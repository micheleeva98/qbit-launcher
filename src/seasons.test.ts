import { describe, expect, it } from "vitest";
import { currentSeason, resolveTheme, themeForDate } from "./seasons";

describe("seasonal rows", () => {
  it("shows each season only around its date", () => {
    expect(currentSeason(new Date(2026, 11, 9))?.key).toBe("christmas");
    expect(currentSeason(new Date(2027, 0, 6))?.key).toBe("christmas");
    expect(currentSeason(new Date(2027, 0, 7))).toBeNull();
    expect(currentSeason(new Date(2026, 9, 20))?.key).toBe("halloween");
    expect(currentSeason(new Date(2026, 10, 2))?.key).toBe("halloween");
    expect(currentSeason(new Date(2026, 10, 10))).toBeNull();
    expect(currentSeason(new Date(2027, 1, 10))?.key).toBe("valentine");
    expect(currentSeason(new Date(2026, 6, 1))).toBeNull();
  });
});

describe("background themes", () => {
  it("picks holidays first, then the season", () => {
    expect(themeForDate(new Date(2026, 11, 19))).toBe("christmas");
    expect(themeForDate(new Date(2027, 0, 6))).toBe("christmas");
    expect(themeForDate(new Date(2027, 0, 7))).toBe("winter");
    expect(themeForDate(new Date(2027, 1, 10))).toBe("valentine");
    expect(themeForDate(new Date(2027, 1, 15))).toBe("winter");
    expect(themeForDate(new Date(2028, 1, 29))).toBe("winter");
    expect(themeForDate(new Date(2027, 3, 1))).toBe("spring");
    expect(themeForDate(new Date(2027, 6, 15))).toBe("summer");
    expect(themeForDate(new Date(2027, 9, 1))).toBe("autumn");
    expect(themeForDate(new Date(2027, 9, 31))).toBe("halloween");
    expect(themeForDate(new Date(2027, 10, 3))).toBe("autumn");
  });
  it("resolves the setting", () => {
    const d = new Date(2027, 6, 15);
    expect(resolveTheme("off", d)).toBeNull();
    expect(resolveTheme("auto", d)).toBe("summer");
    expect(resolveTheme(undefined, d)).toBe("summer");
    expect(resolveTheme("christmas", d)).toBe("christmas");
    expect(resolveTheme("bogus", d)).toBe("summer");
  });
});
