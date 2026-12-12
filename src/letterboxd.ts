// Letterboxd export import: watched.csv / ratings.csv (or the export .zip)
// into the Watched list and ratings. Pure helpers here; matching to TMDB
// goes through Rust (tmdb_match_films).
import { unzipSync, strFromU8 } from "fflate";
import type { MovieHit } from "./api";
import type { FeedbackState, Rated } from "./useFeedback";

export interface LbFilm {
  /** Letterboxd short link (boxd.it/…): stable id across exports */
  uri: string;
  title: string;
  year: number | null;
  /** ms, date logged as watched */
  watchedAt: number | null;
  /** 0.5–5 */
  stars: number | null;
  /** ms, date rated */
  ratedAt: number | null;
}

/** Stars at or above this count as 👍, at or below DISLIKE_MAX as 👎; in between is just "seen". */
export const LIKE_MIN = 4;
export const DISLIKE_MAX = 2;

export function starsToRating(stars: number | null | undefined): "liked" | "disliked" | null {
  if (stars == null) return null;
  if (stars >= LIKE_MIN) return "liked";
  if (stars <= DISLIKE_MAX) return "disliked";
  return null;
}

/** RFC 4180 CSV: quoted fields, "" escapes, CRLF, BOM. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "")) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f !== "")) rows.push(row);
  return rows;
}

/** "2024-08-02" → local noon that day (so the month never shifts with time zones). */
function day(s: string | undefined): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? "");
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12).getTime() : null;
}

export type CsvKind = "watched" | "ratings";

/** Which Letterboxd file this is, from its header (null = not one we read). */
export function csvKind(text: string): CsvKind | null {
  const head = parseCsv(text.split(/\r?\n/, 1)[0] ?? "")[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  if (!head.includes("name") || !head.includes("letterboxd uri")) return null;
  return head.includes("rating") ? "ratings" : "watched";
}

/** Films from watched.csv and/or ratings.csv, merged by Letterboxd link. */
export function parseExport(files: { kind: CsvKind; text: string }[]): LbFilm[] {
  const by = new Map<string, LbFilm>();
  for (const { kind, text } of files) {
    const [head, ...rows] = parseCsv(text);
    if (!head) continue;
    const col = (name: string) => head.findIndex((h) => h.trim().toLowerCase() === name);
    const [iDate, iName, iYear, iUri, iRating] = ["date", "name", "year", "letterboxd uri", "rating"].map(col);
    for (const r of rows) {
      const title = r[iName]?.trim();
      if (!title) continue;
      const year = Number(r[iYear]) || null;
      const uri = r[iUri]?.trim() || `${title}|${year ?? ""}`;
      const f = by.get(uri) ?? { uri, title, year, watchedAt: null, stars: null, ratedAt: null };
      const at = day(r[iDate]);
      if (kind === "watched") f.watchedAt = at;
      else {
        const stars = Number(r[iRating]);
        if (stars > 0 && stars <= 5) {
          f.stars = Math.round(stars * 2) / 2;
          f.ratedAt = at;
        }
      }
      by.set(uri, f);
    }
  }
  return [...by.values()];
}

/** Read the files the user picked: CSVs, or the Letterboxd export .zip. */
export async function readPicked(files: File[]): Promise<{ kind: CsvKind; text: string }[]> {
  const out: { kind: CsvKind; text: string }[] = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name)) {
      const all = unzipSync(new Uint8Array(await f.arrayBuffer()), {
        // root files only: deleted/ and orphaned/ hold the same names
        filter: (e) => e.name === "watched.csv" || e.name === "ratings.csv",
      });
      for (const bytes of Object.values(all)) {
        const text = strFromU8(bytes);
        const kind = csvKind(text);
        if (kind) out.push({ kind, text });
      }
    } else {
      const text = await f.text();
      const kind = csvKind(text);
      if (kind) out.push({ kind, text });
    }
  }
  return out;
}

/** Films already imported earlier (by Letterboxd link): no need to look them up again. */
export function knownMatches(state: FeedbackState): Map<string, MovieHit> {
  const m = new Map<string, MovieHit>();
  for (const s of state.seen)
    if (s.lb) m.set(s.lb, { id: s.id, title: s.title, originalTitle: "", year: s.year ?? null, posterUrl: s.posterUrl ?? null, overview: "", popularity: 0, voteCount: 0 });
  return m;
}

export interface ImportResult {
  state: FeedbackState;
  /** new in Watched */
  added: number;
  /** liked / disliked set from stars */
  rated: number;
}

/**
 * Merge matched films into the feedback state. Idempotent: running it again
 * with the same export changes nothing. A 👍/👎 you gave in the app wins over
 * Letterboxd stars; an earlier import's rating follows the new stars.
 */
export function mergeImport(state: FeedbackState, matched: { film: LbFilm; hit: MovieHit }[]): ImportResult {
  const seen = new Map(state.seen.map((s) => [s.id, s]));
  const liked = new Map(state.liked.map((s) => [s.id, s as Rated]));
  const disliked = new Map(state.disliked.map((s) => [s.id, s as Rated]));
  let added = 0;
  let rated = 0;
  for (const { film, hit } of matched) {
    const base = { id: hit.id, title: hit.title, posterUrl: hit.posterUrl, year: hit.year };
    const at = film.watchedAt ?? film.ratedAt ?? Date.now();
    const cur = seen.get(hit.id);
    if (!cur) {
      added++;
      seen.set(hit.id, { ...base, at, lb: film.uri, ...(film.stars != null ? { stars: film.stars } : {}) });
    } else {
      const next: Rated = { ...cur, lb: film.uri };
      if (film.stars != null) next.stars = film.stars;
      else if (cur.lb) delete next.stars;
      if (cur.lb) next.at = at;
      seen.set(hit.id, next);
    }
    // In-app 👍/👎 (no Letterboxd link) is yours: leave it.
    const own = [liked.get(hit.id), disliked.get(hit.id)].some((x) => x && !x.lb);
    if (own) continue;
    const want = starsToRating(film.stars);
    const had = liked.has(hit.id) ? "liked" : disliked.has(hit.id) ? "disliked" : null;
    liked.delete(hit.id);
    disliked.delete(hit.id);
    if (want) {
      const entry: Rated = { ...base, at: film.ratedAt ?? at, lb: film.uri, stars: film.stars! };
      (want === "liked" ? liked : disliked).set(hit.id, entry);
      if (want !== had) rated++;
    }
  }
  return { state: { ...state, seen: [...seen.values()], liked: [...liked.values()], disliked: [...disliked.values()] }, added, rated };
}
