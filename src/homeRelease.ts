import type { TmdbItem } from "./api";

/** Earliest release dates in any country ("YYYY-MM-DD"), from TMDB. */
export interface ReleaseInfo {
  /** TMDB's main release date */
  first: string | null;
  cinema: string | null;
  digital: string | null;
  physical: string | null;
}

export interface HomeRelease {
  /** "unreleased": not even in cinemas; "dated": a home release is scheduled;
   * "undated": recent, and TMDB lists no home release (which doesn't prove there is none) */
  status: "unreleased" | "dated" | "undated";
  cinema: string | null;
  digital: string | null;
  physical: string | null;
}

/** After this long, a missing home release date is more likely a gap in TMDB than a wait. */
const RECENT_DAYS = 180;

export function localDay(d = new Date()): string {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
}

/** What to say about a movie that isn't out to watch at home yet; null = it is out, or there's nothing sure to say. */
export function homeRelease(m: Pick<TmdbItem, "mediaType" | "releases">, today = localDay()): HomeRelease | null {
  const r = m.releases;
  if (m.mediaType === "tv" || !r) return null;
  const { cinema, digital, physical } = r;
  if ([digital, physical].some((d) => d && d <= today)) return null;
  const opened = cinema ?? r.first;
  const dates = { cinema, digital, physical };
  if (opened && opened > today) return { status: "unreleased", ...dates };
  if (digital || physical) return { status: "dated", ...dates };
  if (!opened) return null;
  const age = (Date.parse(today) - Date.parse(opened)) / 864e5;
  return age <= RECENT_DAYS ? { status: "undated", ...dates } : null;
}
