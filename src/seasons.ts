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

// Background themes: a subtle, blurred scene behind the app. "auto" picks one
// by date (northern hemisphere seasons, holidays win over seasons).

export type ThemeKey = "christmas" | "winter" | "valentine" | "spring" | "summer" | "autumn" | "halloween";

/** In the order shown in Settings. Labels are translated with t(). */
export const THEMES: { key: ThemeKey; label: string }[] = [
  { key: "christmas", label: "🎄 Christmas lights" },
  { key: "winter", label: "❄ Winter snow" },
  { key: "valentine", label: "💗 Valentine's Day" },
  { key: "spring", label: "🌸 Spring blossoms" },
  { key: "summer", label: "🏖 Summer beach" },
  { key: "autumn", label: "🍂 Autumn leaves" },
  { key: "halloween", label: "🎃 Halloween" },
];

/** Holidays first, then the season of the month. Same [month, day] ranges as above. */
const THEME_DATES: { key: ThemeKey; from: [number, number]; to: [number, number] }[] = [
  { key: "christmas", from: [12, 1], to: [1, 6] },
  { key: "halloween", from: [10, 24], to: [11, 2] },
  { key: "valentine", from: [2, 7], to: [2, 14] },
  { key: "winter", from: [12, 1], to: [2, 29] },
  { key: "spring", from: [3, 1], to: [5, 31] },
  { key: "summer", from: [6, 1], to: [8, 31] },
  { key: "autumn", from: [9, 1], to: [11, 30] },
];

/** The theme "auto" shows on `now` (local date). */
export function themeForDate(now = new Date()): ThemeKey {
  const md = (now.getMonth() + 1) * 100 + now.getDate();
  for (const s of THEME_DATES) {
    const a = s.from[0] * 100 + s.from[1];
    const b = s.to[0] * 100 + s.to[1];
    if (a <= b ? md >= a && md <= b : md >= a || md <= b) return s.key;
  }
  return "winter";
}

/** The theme to draw for a backgroundTheme setting, or null for none. */
export function resolveTheme(setting: string | undefined, now = new Date()): ThemeKey | null {
  if (setting === "off") return null;
  const picked = THEMES.find((x) => x.key === setting);
  return picked ? picked.key : themeForDate(now);
}
