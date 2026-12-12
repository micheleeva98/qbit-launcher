import { describe, expect, it } from "vitest";
import { fillPages } from "./fill";

describe("fillPages", () => {
  const pages = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10], []].map((p) => p.map((id) => ({ id })));
  const page = async (n: number) => pages[n - 1];
  it("reads more pages until enough unseen", async () => {
    const seen = new Set([1, 2, 3, 5, 6]);
    expect((await fillPages(page, (m) => !seen.has(m.id), 4)).map((m) => m.id)).toEqual([4, 7, 8, 9, 10]);
  });
  it("stops at an empty page or the page cap", async () => {
    expect(await fillPages(page, () => true, 99)).toHaveLength(10);
    expect(await fillPages(page, () => true, 99, 1)).toHaveLength(4);
  });
});
