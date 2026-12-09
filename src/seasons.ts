// Seasonal rows on Home: "Christmas movies" in December, "Halloween" in
// October... Each season is a TMDB keyword, looked up by name (ids aren't
// hard-coded), shown only around its date.

export interface Season {
  key: string;
  /** row title (translated with t()) */
  title: string;
  /** TMDB keyword to look up */
  keyword: string;
}

/** [month (1-12), day] from, to, inclusive; a range can wrap the new year. */
const SEASONS: (Season & { from: [number, number]; to: [number, number] })[] = [
  { key: "christmas", title: "🎄 Christmas movies", keyword: "christmas", from: [11, 25], to: [1, 6] },
  { key: "halloween", title: "🎃 Halloween movies", keyword: "halloween", from: [10, 1], to: [11, 2] },
  { key: "valentine", title: "💘 Valentine's Day movies", keyword: "valentine's day", from: [2, 1], to: [2, 14] },
];

/** The season `now` falls in (local date), if any. */
export function currentSeason(now = new Date()): Season | null {
  const md = (now.getMonth() + 1) * 100 + now.getDate();
  for (const s of SEASONS) {
    const a = s.from[0] * 100 + s.from[1];
    const b = s.to[0] * 100 + s.to[1];
    const inside = a <= b ? md >= a && md <= b : md >= a || md <= b;
    if (inside) return { key: s.key, title: s.title, keyword: s.keyword };
  }
  return null;
}
