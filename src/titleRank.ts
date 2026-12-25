// Ranks titles for a search the way people expect: how well the text fits the
// title, plus how famous the title is. TMDB's own order only looks at the text.
import type { MovieHit, PersonHit } from "./api";

export type Found = { kind: "title"; hit: MovieHit } | { kind: "person"; person: PersonHit };

export const isTv = (h: MovieHit) => h.media === "tv";
export const foundKey = (f: Found) => (f.kind === "person" ? `person-${f.person.id}` : `${isTv(f.hit) ? "tv" : "movie"}-${f.hit.id}`);

// ---- text ------------------------------------------------------------------

/** Lowercase words without accents and punctuation, in any alphabet. */
export function words(s: string): string[] {
  return s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’`´]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const ARTICLES = new Set(["the", "a", "an", "il", "lo", "la", "i", "gli", "le", "l", "un", "una", "uno"]);
/** "Rocky II" = "rocky 2" = "rocky two" */
const ROMAN: Record<string, string> = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10", xi: "11", xii: "12", xiii: "13" };
const NUMBERS: Record<string, string> = {
  one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", thirteen: "13",
};
/** Roman figures only after the first word: "X-Men" isn't "10 Men". */
const num = (w: string, first: boolean) => NUMBERS[w] ?? (first ? w : (ROMAN[w] ?? w));
const dropArticle = (w: string[]) => (w.length > 1 && ARTICLES.has(w[0]) ? w.slice(1) : w);

/** "Se7en", "Pr3tty": figures standing in for letters. */
const FIGURES: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "v" };
const plain = (w: string) => (/\p{L}\d\p{L}/u.test(w) ? w.replace(/\d/g, (d) => FIGURES[d] ?? d) : w);

/** A title, or the part of it after a colon or dash, ready to compare. */
interface Phrase {
  words: string[];
  /** the words with their numbers as figures */
  nums: string[];
  /** without spaces, for "spiderman" and "walle" */
  joined: string;
  /** the same with its article, for "thedarkknight" */
  joinedAll: string;
  /** the part after a colon ("Infinity War") */
  part: boolean;
}
interface Names {
  phrases: Phrase[];
  /** "lotr" for The Lord of the Rings */
  initials: string[];
}

const phrase = (all: string[], part: boolean): Phrase => {
  const w = dropArticle(all);
  return { words: w, nums: w.map((x, i) => num(x, i === 0)), joined: w.join(""), joinedAll: all.join(""), part };
};

function names(...titles: string[]): Names {
  const phrases: Phrase[] = [];
  const initials: string[] = [];
  for (const title of new Set(titles.filter(Boolean))) {
    const all = words(title);
    if (!all.length) continue;
    phrases.push(phrase(all, false));
    if (all.some((w) => plain(w) !== w)) phrases.push(phrase(all.map(plain), false));
    const parts = title.split(/\s*:\s+|\s+[-–—]\s+/);
    for (const p of parts.slice(1)) {
      const w = words(p);
      if (w.length) phrases.push(phrase(w, true));
    }
    const head = words(parts[0]);
    for (const w of [head, dropArticle(head)]) if (w.length >= 3) initials.push(w.map((x) => x[0]).join(""));
  }
  return { phrases, initials };
}

/** Edits between two words, a swap of neighbours counting as one. Stops caring above `max`. */
export function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      let d = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d = Math.min(d, before[j - 2] + 1);
      cur.push(d);
      low = Math.min(low, d);
    }
    if (low > max) return max + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

const typosAllowed = (w: string) => (w.length >= 8 ? 2 : w.length >= 4 && !/\d/.test(w) ? 1 : 0);
const TYPO = 0.14;

/** How a typed word fits a title's word: 0 = same, null = not at all. `open`: still being typed, so its start is enough. */
function wordCost(q: string, qNum: string, w: string, wNum: string, open: boolean, typos: boolean): number | null {
  if (q === w || qNum === wNum) return 0;
  if (open && w.startsWith(q)) return 0.05;
  if (!typos) return null;
  const max = typosAllowed(q);
  if (!max) return null;
  let best = edits(q, w, max);
  let start = 0;
  if (open && w.length > q.length)
    for (let n = q.length - 1; n <= q.length + 1; n++) {
      const d = edits(q, w.slice(0, n), max);
      if (d < best) [best, start] = [d, 0.05];
    }
  return best <= max ? best * TYPO + start : null;
}

/** How well the typed words fit one title, 0 to 1; 0 = not a match. */
function fitPhrase(q: string[], p: Phrase, typos: boolean): number {
  const part = p.part ? 0.08 : 0;
  const joined = q.join("");
  const qNums = q.map((w, i) => num(w, i === 0));
  let best = 0;
  if (joined === p.joined || joined === p.joinedAll) return 1 - part;
  if (joined.length >= 3 && p.joined.startsWith(joined)) best = 0.8 - part;
  if (typos && joined.length >= 5) {
    const max = typosAllowed(joined);
    const d = edits(joined, p.joined, max);
    if (d <= max) best = Math.max(best, 1 - part - d * TYPO);
  }
  // the words next to each other, from any word of the title on
  for (let at = 0; at + q.length <= p.words.length; at++) {
    let cost = 0;
    let ok = true;
    for (let i = 0; i < q.length; i++) {
      const c = wordCost(q[i], qNums[i], p.words[at + i], p.nums[at + i], i === q.length - 1, typos);
      if (c === null) {
        ok = false;
        break;
      }
      cost += c;
    }
    if (!ok) continue;
    const whole = at === 0 && q.length === p.words.length;
    const last = p.words[at + q.length - 1];
    const halfTyped = last !== q[q.length - 1] && last.startsWith(q[q.length - 1]);
    best = Math.max(best, (whole ? (halfTyped ? 0.93 : 1) : at === 0 ? 0.88 : 0.7) - part - cost);
  }
  if (best || q.length < 2) return best;
  // the words anywhere in the title, in any order
  let cost = 0;
  const free = p.words.map((w, i) => ({ w, n: p.nums[i] }));
  for (let i = 0; i < q.length; i++) {
    let pick = -1;
    let low = Infinity;
    free.forEach(({ w, n }, k) => {
      const c = wordCost(q[i], qNums[i], w, n, i === q.length - 1, typos);
      if (c !== null && c < low) [low, pick] = [c, k];
    });
    if (pick < 0) {
      // small words are easy to get wrong, and a sequel's number may not be in its title
      if (i > 0 && (q[i].length <= 3 || /^\d+$/.test(qNums[i]))) {
        cost += 0.15;
        continue;
      }
      return 0;
    }
    cost += low;
    free.splice(pick, 1);
  }
  return Math.max(0, 0.65 - part - cost);
}

function fit(q: string[], n: Names, typos: boolean): number {
  if (!q.length) return 0;
  let best = 0;
  const bare = dropArticle(q);
  for (const p of n.phrases) {
    best = Math.max(best, fitPhrase(bare, p, typos));
    // "la la land" and "a star" lose a word that belongs to the title
    if (bare !== q) best = Math.max(best, fitPhrase(q, p, typos));
  }
  if (!best && q.length === 1 && q[0].length >= 3 && n.initials.includes(q[0])) best = 0.6;
  return best;
}

// ---- fame ------------------------------------------------------------------

/** 0 = nobody knows it, about 1 = everybody does. Votes for what lasted, TMDB's popularity for what's new. */
export function fame(h: MovieHit): number {
  // shows get fewer votes than movies
  const votes = Math.log10(1 + h.voteCount * (isTv(h) ? 2 : 1)) / Math.log10(30_000);
  const now = Math.log10(1 + h.popularity) / Math.log10(300);
  return Math.min(1.05, Math.max(votes, 0.8 * now));
}

const personFame = (p: PersonHit) => Math.max(0, ...p.titles.map(fame));

// ---- what was typed --------------------------------------------------------

interface Reading {
  q: string[];
  year?: number;
  tv?: boolean;
}

/** The text as it is, and without a year, "season 2" or "movie" in it. */
export function readings(text: string): Reading[] {
  const all = text.trim();
  const out: Reading[] = [{ q: words(all) }];
  const year = /^(.*\S)\s+\(?((?:19|20)\d\d)\)?$/.exec(all) ?? null;
  const lead = /^((?:19|20)\d\d)\s+(\S.*)$/.exec(all);
  if (year) out.push({ q: words(year[1]), year: Number(year[2]) });
  if (lead) out.push({ q: words(lead[2]), year: Number(lead[1]) });
  const begun = /^(.*\S)\s+\(?(?:19|20)\d?\)?$/.exec(all);
  if (begun) out.push({ q: words(begun[1]) });
  const season = /^(.*\S)\s+(?:s\d{1,2}(?:e\d{1,2})?|(?:season|stagione)(?:\s*\d{1,2})?)$/i.exec(all);
  if (season) out.push({ q: words(season[1]), tv: true });
  const kind = /^(.*\S)\s+(?:(movie|film)|tv show|tv series|tv|show|series|serie(?: tv)?)$/i.exec(all);
  if (kind) out.push({ q: words(kind[1]), tv: !kind[2] });
  return out.filter((r) => r.q.length);
}

/** What to ask TMDB: it only matches whole titles' words, so years and "season 2" go. */
export function toAsk(text: string): { query: string; year?: number }[] {
  const all = text.trim();
  const y = /^(.*\S)\s+\(?((?:19|20)\d\d)\)?$/.exec(all);
  if (y) return [{ query: y[1], year: Number(y[2]) }, { query: all }];
  const bare = all.replace(/\s+(?:\(?(?:19|20)\d?|s\d{1,2}(?:e\d{1,2})?|(?:season|stagione)(?:\s*\d{1,2})?|movie|film|tv show|tv series|tv|show|series|serie(?: tv)?)$/i, "");
  return bare && bare !== all ? [{ query: all }, { query: bare }] : [{ query: all }];
}

function score(rs: Reading[], h: MovieHit, n: Names, typos: boolean, floor: number): number {
  let best = 0;
  for (const r of rs) {
    let s = fit(r.q, n, typos);
    if (!s && r === rs[0]) s = floor;
    if (!s) continue;
    if (r.year) {
      const off = h.year === null ? 9 : Math.abs(h.year - r.year);
      s += off === 0 ? 0.4 : off === 1 ? 0.15 : -0.35;
    }
    if (r.tv !== undefined) s += r.tv === isTv(h) ? 0.05 : -0.3;
    best = Math.max(best, s);
  }
  return best;
}

// ---- lists -----------------------------------------------------------------

export interface KnownTitle {
  hit: MovieHit;
  names: Names;
}
/** Titles prepared once, so every keystroke can go through all of them. */
export const prepare = (hits: MovieHit[]): KnownTitle[] => hits.map((hit) => ({ hit, names: names(hit.title, hit.originalTitle) }));

export interface Live {
  /** TMDB's answers, best first */
  titles: MovieHit[];
  people: PersonHit[];
}

/** TMDB found it under a name we don't have (a translation, an "also known as"). */
const OTHER_NAME = 0.6;
/** Nothing this good without allowing typos: allow them. */
const GOOD_ENOUGH = 1.5;

/**
 * The best answers for `text` among the famous titles and what TMDB returned.
 * `stale`: TMDB was asked something else (you typed on), so its titles have to fit the text by themselves.
 */
export function rankTitles(text: string, known: KnownTitle[], live: Live = { titles: [], people: [] }, stale = false, limit = 20): Found[] {
  const rs = readings(text);
  if (!rs.length) return [];
  const pool = new Map<string, KnownTitle & { floor: number }>();
  const keyOf = (h: MovieHit) => foundKey({ kind: "title", hit: h });
  live.titles.forEach((hit, i) => {
    const k = keyOf(hit);
    if (!pool.has(k)) pool.set(k, { hit, names: names(hit.title, hit.originalTitle), floor: stale ? 0 : Math.max(0.3, OTHER_NAME - i * 0.01) });
  });
  for (const x of known) {
    const k = keyOf(x.hit);
    if (!pool.has(k)) pool.set(k, { ...x, floor: 0 });
  }
  const run = (typos: boolean) => {
    const out = new Map<string, { f: Found; s: number }>();
    for (const [k, { hit, names, floor }] of pool) {
      const s = score(rs, hit, names, typos, floor);
      if (s > 0) out.set(k, { f: { kind: "title", hit }, s: s + fame(hit) });
    }
    for (const person of live.people) {
      const s = fit(rs[0].q, names(person.name), typos);
      if (!s) continue;
      // a first name alone says little about who is meant
      const top = (s >= 0.95 || rs[0].q.length > 1 ? s : s - 0.12) + personFame(person) * 0.9;
      out.set(`person-${person.id}`, { f: { kind: "person", person }, s: top });
      // a full name, or a whole last name, also brings what they're known for
      const surname = rs[0].q[0].length >= 4 && words(person.name).slice(1).includes(rs[0].q[0]);
      if (rs[0].q.length > 1 || surname)
        person.titles.forEach((hit, i) => {
          const k = keyOf(hit);
          const t = s - 0.25 - i * 0.02 + fame(hit) * 0.9;
          if ((out.get(k)?.s ?? 0) < t) out.set(k, { f: { kind: "title", hit }, s: t });
        });
    }
    return [...out.values()].sort((a, b) => b.s - a.s);
  };
  let ranked = run(false);
  if ((ranked[0]?.s ?? 0) < GOOD_ENOUGH) ranked = run(true);
  return ranked.slice(0, limit).map((r) => r.f);
}
