import { t, tn } from "./i18n";
// Picks the best release for a movie given the user's preferences.
// Everything here works from release names + seeds + size, so it is a
// heuristic: names can lie or omit things (subtitles especially).

import { SearchResult } from "./api";
import { LANGUAGE_NAMES, Parsed, parseRelease, Resolution } from "./parse";

export interface Prefs {
  /** ISO 639-1 or "any" */
  audioLanguage: string;
  /** ISO 639-1 or "none" */
  subtitleLanguage: string;
  /** "2160p" | "1080p" | "720p" | "any" */
  resolution: string;
  /** "small" | "balanced" | "best" | "fastest" */
  sizeMode: string;
  /** GB, 0 = no limit */
  maxSizeGb: number;
  // ---- advanced (hard filters; a release whose name doesn't say is excluded,
  // except for SDR and 8-bit, which are what an untagged release usually is)
  /** "any" | "sdr" | "hdr" (HDR10/HDR10+, DV hybrids ok) | "dv" */
  dynamicRange: string;
  /** "any" | "AVC" | "HEVC" | "AV1" */
  codec: string;
  /** "any" | "remux" | "bluray" (incl. remux) | "webdl" | "web" (any web) */
  source: string;
  /** "any" | "surround" (5.1+) | "lossless" | "atmos" */
  audioFormat: string;
  /** "any" | "10" | "8" */
  bitDepth: string;
  /** 0 = any (at least 1) */
  minSeeds: number;
}

export const DEFAULT_ADVANCED = {
  dynamicRange: "prefer-sdr",
  codec: "any",
  source: "any",
  audioFormat: "any",
  bitDepth: "any",
  minSeeds: 0,
} satisfies Partial<Prefs>;

export interface MovieRef {
  title: string;
  originalTitle: string;
  altTitles: string[];
  year: number | null;
  /** minutes */
  runtime: number | null;
}

export interface Ranked extends SearchResult {
  p: Parsed;
  score: number;
  /** short human-readable reasons, best first */
  reasons: string[];
  /** estimated average bitrate (Mbps), when runtime is known */
  mbps: number | null;
}

export type Blocker = "audioLanguage" | "resolution" | "maxSizeGb" | AdvancedKey;
export type AdvancedKey = keyof typeof DEFAULT_ADVANCED;

export interface RankOutput {
  /** releases that match the movie and all preferences, best first */
  ranked: Ranked[];
  /** releases that are this movie (any prefs) */
  matchedCount: number;
  /** results that were some other title / TV / CAM / dead */
  otherCount: number;
  /** when nothing passes: how many would pass if this one preference were relaxed */
  blockers: { pref: Blocker; wouldMatch: number }[];
}

const RES_RANK: Record<string, number> = { "2160p": 4, "1080p": 3, "720p": 2, SD: 1 };
const ROMAN: Record<string, string> = { ii: "2", iii: "3", iv: "4", v: "5", vi: "6", vii: "7", viii: "8", ix: "9", x: "10" };

export function normTitle(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .map((w) => ROMAN[w] ?? w)
    .join(" ");
}

function titleSet(m: MovieRef): Set<string> {
  const out = new Set<string>();
  for (const t of [m.title, m.originalTitle, ...m.altTitles]) {
    if (!t) continue;
    const n = normTitle(t);
    out.add(n);
    out.add(n.replace(/ /g, ""));
    // "The Matrix" <-> "Matrix"
    if (n.startsWith("the ")) out.add(n.slice(4));
  }
  return out;
}

function hasTitle(titles: Set<string>, title: string): boolean {
  const n = normTitle(title);
  return titles.has(n) || titles.has(n.replace(/ /g, "")) || (n.startsWith("the ") && titles.has(n.slice(4)));
}

/** Parse a release name knowing the title: tag words inside the title aren't tags. */
function parseFor(name: string, matches: (p: Parsed) => boolean): Parsed {
  const full = parseRelease(name, true);
  return matches(full) ? full : parseRelease(name);
}

export function matchesMovie(p: Parsed, m: MovieRef, titles = titleSet(m)): boolean {
  if (p.season !== undefined) return false;
  // the "year" can be the end of the title ("Wonder.Woman.1984.1080p")
  if (p.year && p.year !== m.year && hasTitle(titles, `${p.title} ${p.year}`)) return true;
  if (!hasTitle(titles, p.title)) return false;
  if (p.year && m.year && Math.abs(p.year - m.year) > 1) return false;
  return true;
}

function passesAudio(p: Parsed, prefs: Prefs) {
  if (prefs.audioLanguage === "any" || p.languages.includes(prefs.audioLanguage)) return true;
  // Scene/P2P releases with no language tag are English by convention.
  return prefs.audioLanguage === "en" && p.languages.length === 0;
}

function passesRes(p: Parsed, prefs: Prefs) {
  if (prefs.resolution === "any") return true;
  // unknown resolution: allowed, scored low
  return !p.resolution || RES_RANK[p.resolution] <= RES_RANK[prefs.resolution];
}

function passesSize(r: SearchResult, prefs: Prefs) {
  return !prefs.maxSizeGb || r.fileSize <= 0 || r.fileSize <= prefs.maxSizeGb * 1e9;
}

const LOSSLESS = ["TrueHD", "DTS-HD", "FLAC"];
const isDvOnly = (p: Parsed) => p.hdr.includes("DV") && !p.hdr.some((h) => h !== "DV");

export function passesAdvanced(k: AdvancedKey, r: SearchResult, p: Parsed, prefs: Prefs): boolean {
  const v = prefs[k] ?? DEFAULT_ADVANCED[k];
  if (v === "any" || v === 0 || v === "prefer-sdr") return true;
  switch (k) {
    case "dynamicRange":
      if (v === "sdr") return p.hdr.length === 0;
      if (v === "hdr") return p.hdr.some((h) => h !== "DV");
      return p.hdr.includes("DV");
    case "codec":
      return p.codec === v;
    case "source":
      if (v === "remux") return p.source === "Remux";
      if (v === "bluray") return p.source === "BluRay" || p.source === "Remux";
      if (v === "webdl") return p.source === "WEB-DL";
      return p.source === "WEB-DL" || p.source === "WEBRip" || p.source === "WEB";
    case "audioFormat":
      if (v === "atmos") return p.audio.includes("Atmos");
      if (v === "lossless") return p.audio.some((a) => LOSSLESS.includes(a));
      return (
        (!!p.channels && Number(p.channels[0]) >= 5) ||
        p.audio.some((a) => a === "Atmos" || LOSSLESS.includes(a) || a === "DTS")
      );
    case "bitDepth":
      return v === "10" ? p.tenBit : !p.tenBit;
    case "minSeeds":
      return r.nbSeeders >= (v as number);
  }
}

const TARGET_MBPS: Record<string, number> = { "2160p": 16, "1080p": 6, "720p": 3, SD: 1.5 };
const SOURCE_SCORE: Record<string, number> = { Remux: 8, BluRay: 8, "WEB-DL": 7, WEB: 5, WEBRip: 4, HDTV: 0, DVD: -4 };

function score(r: SearchResult, p: Parsed, prefs: Prefs, runtime: number | null): { score: number; reasons: string[]; mbps: number | null } {
  const reasons: string[] = [];
  let s = 0;

  // Seeds decide whether streaming is even possible.
  const seeds = Math.max(0, r.nbSeeders);
  // For "smallest" / "best quality", past ~100 seeds more don't matter much:
  // otherwise seed counts drown out the priority you picked.
  const capSeeds = prefs.sizeMode === "small" || prefs.sizeMode === "best";
  s += 30 * Math.log10(1 + (capSeeds ? Math.min(seeds, 100) : seeds));
  if (seeds < 5) reasons.push(tn(seeds, "only {n} seed: may be slow", "only {n} seeds: may be slow"));

  // Resolution
  const rr = p.resolution ? RES_RANK[p.resolution] : 0;
  if (prefs.resolution === "any") {
    s += [0, -5, 5, 18, 20][rr];
  } else {
    const diff = RES_RANK[prefs.resolution] - rr;
    s += p.resolution ? [25, 5, -10, -20][Math.min(diff, 3)] : -12;
    if (diff > 0 && p.resolution) reasons.push(t("{r} (below your {c})", { r: p.resolution, c: prefs.resolution }));
  }

  if (p.source) s += SOURCE_SCORE[p.source] ?? 0;

  // Size / compression
  const gb = r.fileSize > 0 ? r.fileSize / 1e9 : null;
  const mbps = gb && runtime ? (r.fileSize * 8) / (runtime * 60) / 1e6 : null;
  const efficient = p.codec === "HEVC" || p.codec === "AV1";
  if (prefs.sizeMode === "small") {
    if (gb) s -= 2.5 * gb;
    if (efficient) s += 6;
  } else if (prefs.sizeMode === "balanced") {
    const target = TARGET_MBPS[p.resolution ?? "1080p"];
    if (mbps) s -= 8 * Math.abs(Math.log2(mbps / target));
    else if (gb) s -= 8 * Math.abs(Math.log2(gb / ((target * 2 * 3600) / 8000)));
    if (efficient) s += 3;
  } else if (prefs.sizeMode === "fastest") {
    // Time to "ready to play" ~ size of the buffer / download speed. Speed is
    // unknown before starting, so seeders stand in for it (estimate).
    s += 25 * Math.log10(1 + seeds);
    if (mbps) s -= 1.2 * mbps;
    else if (gb) s -= 1.5 * gb;
    if (efficient) s += 3;
  } else {
    if (mbps) s += 5 * Math.log2(Math.max(mbps, 1));
    else if (gb) s += 4 * Math.log2(Math.max(gb, 1));
    if (p.source === "Remux") s += 6;
    if (p.hdr.length) s += 3;
  }

  // Languages
  if (prefs.audioLanguage !== "any" && p.languages.includes(prefs.audioLanguage))
    reasons.unshift(t("{l} audio", { l: t(LANGUAGE_NAMES[prefs.audioLanguage] ?? prefs.audioLanguage) }));
  if (prefs.subtitleLanguage !== "none") {
    if (p.subtitles.includes(prefs.subtitleLanguage)) {
      s += 10;
      reasons.push(t("{l} subtitles", { l: t(LANGUAGE_NAMES[prefs.subtitleLanguage] ?? prefs.subtitleLanguage) }));
    } else if (p.languages.includes(prefs.subtitleLanguage)) {
      s += 4; // audio already in that language
    }
  }
  if (!p.year) s -= 5; // weaker title match
  // "Prefer SDR": names without an HDR/DV tag are SDR in practice; they look right on any screen.
  if (prefs.dynamicRange === "prefer-sdr") {
    if (p.hdr.length === 0) s += 8;
    else s -= 8;
  }
  // Dolby Vision without an HDR10 layer (profile 5) often shows purple/green
  // colours in VLC and on non-DV screens: avoid unless asked for.
  if (isDvOnly(p) && prefs.dynamicRange !== "dv") {
    s -= 15;
    reasons.push(t("Dolby Vision only: colours may be wrong in VLC"));
  }

  return { score: s, reasons, mbps };
}

// ---- blocklist ----------------------------------------------------------------

let blocked = new Set<string>();
/** Release names compared without case, dots, dashes or spaces. */
export const releaseKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Releases marked bad (fake, broken, out of sync): never picked or listed. */
export function setBlocked(names: string[]) {
  blocked = new Set(names.map(releaseKey));
}
export const isBlocked = (name: string) => blocked.has(releaseKey(name));

/**
 * Release priority "small" / "best": a bonus from where each release sits
 * among the candidates by bitrate (or size when the runtime is unknown), so
 * the choice reliably decides between well-seeded releases. `size` gives the
 * size to compare (per episode for packs).
 */
const PRIORITY_BONUS = 28;
function applyPriority<T extends { score: number; mbps: number | null; fileSize: number; p: Parsed }>(xs: T[], prefs: Prefs, size: (x: T) => number = (x) => x.fileSize): T[] {
  if (prefs.sizeMode !== "small" && prefs.sizeMode !== "best") return xs;
  // "Prefer SDR": the bonus goes to SDR releases only (when there are any),
  // so a bigger HDR file doesn't win just by being bigger.
  const sdr = xs.filter((x) => x.p.hdr.length === 0);
  const eligible = prefs.dynamicRange === "prefer-sdr" && sdr.length ? sdr : xs;
  const val = (x: T) => x.mbps ?? size(x) / 1e9;
  const sorted = [...new Set(eligible.map(val))].sort((a, b) => a - b);
  if (sorted.length < 2) return xs;
  return xs.map((x) => {
    if (!eligible.includes(x)) return x;
    const pct = sorted.indexOf(val(x)) / (sorted.length - 1);
    return { ...x, score: x.score + PRIORITY_BONUS * (prefs.sizeMode === "small" ? 1 - pct : pct) };
  });
}

export function rankReleases(results: SearchResult[], movie: MovieRef, prefs: Prefs): RankOutput {
  const titles = titleSet(movie);
  const seen = new Set<string>();
  const matched: { r: SearchResult; p: Parsed }[] = [];
  let otherCount = 0;
  for (const r of results) {
    const dedupe = `${r.fileName}|${r.fileSize}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    if (isBlocked(r.fileName)) {
      otherCount++;
      continue;
    }
    const p = parseFor(r.fileName, (x) => matchesMovie(x, movie, titles));
    if (!matchesMovie(p, movie, titles) || p.source === "CAM" || r.nbSeeders === 0) {
      otherCount++;
      continue;
    }
    matched.push({ r, p });
  }

  const checks: Record<Blocker, (x: { r: SearchResult; p: Parsed }) => boolean> = {
    audioLanguage: (x) => passesAudio(x.p, prefs),
    resolution: (x) => passesRes(x.p, prefs),
    maxSizeGb: (x) => passesSize(x.r, prefs),
    ...(Object.fromEntries(
      (Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).map((k) => [k, (x: { r: SearchResult; p: Parsed }) => passesAdvanced(k, x.r, x.p, prefs)]),
    ) as Record<AdvancedKey, (x: { r: SearchResult; p: Parsed }) => boolean>),
  };
  const keys = Object.keys(checks) as Blocker[];
  const passing = matched.filter((x) => keys.every((k) => checks[k](x)));

  const ranked = applyPriority(
    passing.map(({ r, p }) => ({ ...r, p, ...score(r, p, prefs, movie.runtime) })),
    prefs,
  ).sort((a, b) => b.score - a.score);

  const blockers = passing.length
    ? []
    : keys
        .map((k) => ({ pref: k, wouldMatch: matched.filter((x) => keys.every((o) => o === k || checks[o](x))).length }))
        .filter((b) => b.wouldMatch > 0)
        .sort((a, b) => b.wouldMatch - a.wouldMatch);

  return { ranked, matchedCount: matched.length, otherCount, blockers };
}

export function describe(r: Ranked): string {
  const p = r.p;
  const bits = [
    p.resolution as Resolution | undefined,
    p.languages.length ? p.languages.map((l) => l.toUpperCase()).join("/") : undefined,
    p.subtitles.length ? `SUB ${p.subtitles.map((l) => l.toUpperCase()).join("/")}` : undefined,
    p.codec,
    p.source,
    p.hdr.length ? p.hdr.join("/") : undefined,
    p.tenBit ? "10-bit" : undefined,
    p.audio.length ? p.audio.join("/") + (p.channels ? ` ${p.channels}` : "") : p.channels,
  ];
  return bits.filter(Boolean).join(" · ");
}

// ---- TV ---------------------------------------------------------------------

export interface EpisodeRankOutput {
  /** single-episode releases (or ranges) containing the episode, best first */
  singles: Ranked[];
  /** whole-season packs, best first */
  packs: Ranked[];
  /** episode only: singles and packs (only that episode downloaded) ranked
   * together on the per-episode size, best first */
  best: (Ranked & { pack: boolean })[];
  matchedCount: number;
  blockers: { pref: Blocker; wouldMatch: number }[];
}

/**
 * Releases of one episode (episode != null) or a whole season (episode == null)
 * of a show. Season packs are offered in both cases. Same preferences and
 * scoring as movies; a pack's bitrate is estimated over the whole season.
 */
export function rankEpisodeReleases(
  results: SearchResult[],
  show: MovieRef,
  season: number,
  episode: number | null,
  prefs: Prefs,
  episodesInSeason: number,
): EpisodeRankOutput {
  const titles = titleSet(show);
  const seen = new Set<string>();
  const matched: { r: SearchResult; p: Parsed; pack: boolean }[] = [];
  for (const r of results) {
    const key = `${r.fileName}|${r.fileSize}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isBlocked(r.fileName)) continue;
    const p = parseFor(r.fileName, (x) => hasTitle(titles, x.title));
    if (p.season !== season || p.source === "CAM" || r.nbSeeders === 0) continue;
    if (!hasTitle(titles, p.title)) continue;
    const pack = p.episode === undefined;
    if (!pack) {
      if (episode === null) continue;
      if (episode < p.episode! || episode > (p.episodeEnd ?? p.episode!)) continue;
    }
    matched.push({ r, p, pack });
  }
  const epRuntime = show.runtime;
  const checks: Record<Blocker, (x: { r: SearchResult; p: Parsed; pack: boolean }) => boolean> = {
    audioLanguage: (x) => passesAudio(x.p, prefs),
    resolution: (x) => passesRes(x.p, prefs),
    // for packs, compare the average episode size
    maxSizeGb: (x) => passesSize(x.pack ? { ...x.r, fileSize: x.r.fileSize / Math.max(1, episodesInSeason) } : x.r, prefs),
    ...(Object.fromEntries(
      (Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).map((k) => [k, (x: { r: SearchResult; p: Parsed }) => passesAdvanced(k, x.r, x.p, prefs)]),
    ) as Record<AdvancedKey, (x: { r: SearchResult; p: Parsed }) => boolean>),
  };
  const keys = Object.keys(checks) as Blocker[];
  const passing = matched.filter((x) => keys.every((k) => checks[k](x)));
  const rank = (xs: typeof passing) =>
    applyPriority(
      xs.map(({ r, p, pack }) => {
        const runtime = epRuntime ? (pack ? epRuntime * Math.max(1, episodesInSeason) : epRuntime * ((p.episodeEnd ?? p.episode ?? 0) - (p.episode ?? 0) + 1)) : null;
        return { ...r, p, ...score(r, p, prefs, runtime) };
      }),
      prefs,
    ).sort((a, b) => b.score - a.score);
  const blockers = passing.length
    ? []
    : keys
        .map((k) => ({ pref: k, wouldMatch: matched.filter((x) => keys.every((o) => o === k || checks[o](x))).length }))
        .filter((b) => b.wouldMatch > 0)
        .sort((a, b) => b.wouldMatch - a.wouldMatch);
  // One episode out of a pack: score it as that episode (average size), with a
  // small penalty (file names must be matched once the torrent's files are known).
  const n = Math.max(1, episodesInSeason);
  const best =
    episode === null
      ? []
      : passing
          .map(({ r, p, pack: seasonPack }) => {
            // episodes in the torrent: the season, a range (E01-E10), or one
            const span = seasonPack ? n : Math.max(1, (p.episodeEnd ?? p.episode ?? 0) - (p.episode ?? 0) + 1);
            const pack = span > 1;
            const sc = score(pack ? { ...r, fileSize: r.fileSize / span } : r, p, prefs, epRuntime ?? null);
            return {
              ...r,
              p,
              ...sc,
              score: sc.score - (pack ? 3 : 0),
              reasons: pack ? [t("from a season pack: only this episode is downloaded"), ...sc.reasons] : sc.reasons,
              pack,
              span,
            };
          });
  const bestRanked = applyPriority(best, prefs, (x) => x.fileSize / x.span)
    .sort((a, b) => b.score - a.score)
    .map(({ span: _span, ...x }) => x);
  return {
    best: bestRanked,
    singles: rank(passing.filter((x) => !x.pack)),
    packs: rank(passing.filter((x) => x.pack)),
    matchedCount: matched.length,
    blockers,
  };
}

/** Search queries for an episode / season: "Show S01E03" and "Show S01". */
export function episodeQueries(show: { title: string; originalTitle: string }, season: number, episode: number | null): string[] {
  const s = `S${String(season).padStart(2, "0")}`;
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [show.originalTitle, show.title]) {
    const q = t.replace(/[:\-–—,!?.]/g, " ").replace(/\s+/g, " ").trim();
    if (!q || seen.has(normTitle(q))) continue;
    seen.add(normTitle(q));
    if (episode !== null) out.push(`${q} ${s}E${String(episode).padStart(2, "0")}`);
    out.push(`${q} ${s}`);
  }
  return out;
}
