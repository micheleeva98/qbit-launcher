/**
 * Read pages until there are `want` items you haven't seen (or `maxPages`
 * pages, or an empty page). With a long watched list most of page 1 is
 * films you've seen, which left rows half empty.
 */
export async function fillPages<T extends { id: number }>(
  page: (n: number) => Promise<T[] | null | undefined>,
  keep: (m: T) => boolean,
  want = 20,
  maxPages = 6,
): Promise<T[]> {
  const out: T[] = [];
  const ids = new Set<number>();
  for (let n = 1; n <= maxPages && out.length < want; n++) {
    const items = (await page(n).catch(() => null)) ?? [];
    for (const m of items)
      if (!ids.has(m.id) && keep(m)) {
        ids.add(m.id);
        out.push(m);
      }
    if (!items.length) break;
  }
  return out;
}
