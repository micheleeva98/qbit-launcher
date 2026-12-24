import { describe, expect, it } from "vitest";
import { countShown, MAX_DAYS, REST_DAYS, resting } from "./ignored";

const DAY = 86400_000;
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};
const noon = new Date(2026, 11, 1, 12).getTime();

describe("ignored suggestions", () => {
  it("rest after enough different days, then come back", () => {
    const s = mem();
    for (let i = 0; i < 10; i++) countShown([1], noon, s); // same day: counts once
    expect(resting(noon + DAY, s).has(1)).toBe(false);
    for (let d = 1; d < MAX_DAYS; d++) countShown([1], noon + d * DAY, s);
    const last = noon + (MAX_DAYS - 1) * DAY;
    expect(resting(last, s).has(1)).toBe(false); // stays put for the rest of that day
    expect(resting(last + DAY, s).has(1)).toBe(true);
    expect(resting(last + REST_DAYS * DAY, s).has(1)).toBe(false);
    countShown([1], last + REST_DAYS * DAY, s);
    expect(resting(last + (REST_DAYS + 1) * DAY, s).has(1)).toBe(false);
  });
});
