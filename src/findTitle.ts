import { api, type MovieHit } from "./api";
import { normTitle } from "./rank";

/** "Dune 2021" / "Dune (2021)" -> title and year; null when there's no year at the end. */
export function splitYear(text: string): { q: string; year: number } | null {
  const m = /^(.*?)\s+\(?((?:19|20)\d\d)\)?$/.exec(text.trim());
  return m && m[1] ? { q: m[1], year: Number(m[2]) } : null;
}

/**
 * A number at the end can be the year or part of the title ("Blade Runner
 * 2049", "Wonder Woman 1984"), so both are searched: a title that is exactly
 * what was typed wins, then the ones from that year, then anything else.
 */
export async function searchTitle<T extends MovieHit>(text: string, search: (q: string, year?: number) => Promise<T[]>): Promise<T[]> {
  const y = splitYear(text);
  if (!y) return search(text.trim());
  const [byYear, full] = await Promise.all([search(y.q, y.year), search(text.trim()).catch(() => [] as T[])]);
  const typed = normTitle(text);
  const exact = full.filter((h) => normTitle(h.title) === typed || normTitle(h.originalTitle) === typed);
  const out = new Map<number, T>();
  for (const h of [...exact, ...byYear, ...full]) if (!out.has(h.id)) out.set(h.id, h);
  return [...out.values()];
}

/** Movies and TV shows in one list: the more popular top hit first. */
export function mergeHits(movies: MovieHit[], shows: MovieHit[]): MovieHit[] {
  const tv = shows.map((s) => ({ ...s, media: "tv" }));
  const tvFirst = tv.length > 0 && (!movies.length || tv[0].popularity > movies[0].popularity * 1.2);
  const merged: MovieHit[] = [];
  const [a, b] = tvFirst ? [tv, movies] : [movies, tv];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i]) merged.push(a[i]);
    if (b[i] && i < 3) merged.push(b[i]);
  }
  return merged;
}

/** Movies and TV shows for what was typed, best match first. */
export async function searchAll(text: string): Promise<MovieHit[]> {
  const [movies, shows] = await Promise.all([searchTitle(text, api.tmdbSearchMovies), searchTitle(text, api.tmdbSearchTv).catch(() => [] as MovieHit[])]);
  return mergeHits(movies, shows);
}

/** `searchAll` for text still being typed: a year begun but not finished ("dune 20") is ignored when it finds nothing. */
export async function suggestTitles(text: string): Promise<MovieHit[]> {
  const hits = await searchAll(text);
  const begun = /^(.*\S)\s+\(?(?:[12]|19\d?|20\d?)$/.exec(text.trim());
  return hits.length || !begun ? hits : searchAll(begun[1]);
}
