import { describe, expect, it } from "vitest";
import { currentSeason } from "./seasons";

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
