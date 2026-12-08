// Release-name parser: pulls title, year, episode, resolution, source, codec,
// HDR, audio and languages out of names like
// "Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.DV.HDR.HEVC.TrueHD.Atmos.7.1.ITA.ENG-GROUP".
// Heuristic by nature: anything it can't place is left undefined.

export type Resolution = "2160p" | "1080p" | "720p" | "SD";
export type Source = "Remux" | "BluRay" | "WEB-DL" | "WEBRip" | "WEB" | "HDTV" | "DVD" | "CAM";
export type Codec = "AV1" | "HEVC" | "AVC" | "XviD" | "VP9";
export type Hdr = "DV" | "HDR10+" | "HDR";

export interface Parsed {
  title: string;
  year?: number;
  season?: number;
  episode?: number;
  /** last episode for ranges like S01E01-E10 */
  episodeEnd?: number;
  /** season pack / complete series */
  isPack: boolean;
  resolution?: Resolution;
  source?: Source;
  codec?: Codec;
  hdr: Hdr[];
  tenBit: boolean;
  audio: string[];
  /** audio channel layout like "5.1", when named */
  channels?: string;
  /** audio languages, ISO 639-1 codes */
  languages: string[];
  /** subtitle languages, ISO 639-1 codes */
  subtitles: string[];
  multi: boolean;
  group?: string;
}

// Boundary that treats . _ - space [ ] ( ) as separators.
const B = "(?<![a-z0-9])";
const E = "(?![a-z0-9])";
const rx = (body: string) => new RegExp(`${B}(?:${body})${E}`, "i");

interface Rule<T> {
  value: T;
  re: RegExp;
}

const RESOLUTIONS: Rule<Resolution>[] = [
  { value: "2160p", re: rx("2160p|4k|uhd") },
  { value: "1080p", re: rx("1080[pi]|fhd") },
  { value: "720p", re: rx("720p") },
  { value: "SD", re: rx("576p|480p|360p|sd|dvdrip|xvid|divx") },
];

// Order matters: most specific first.
const SOURCES: Rule<Source>[] = [
  { value: "CAM", re: rx("cam|camrip|hdcam|ts|hdts|telesync|tc|telecine|hdtc") },
  { value: "Remux", re: rx("remux") },
  { value: "BluRay", re: rx("blu[ .-]?ray|bdrip|brrip|bdremux|bd|bd25|bd50") },
  { value: "WEB-DL", re: rx("web[ .-]?dl|amzn|nf|dsnp|hmax|atvp|pcok|itunes") },
  { value: "WEBRip", re: rx("web[ .-]?rip") },
  { value: "WEB", re: rx("web") },
  { value: "HDTV", re: rx("hdtv|pdtv|dvb|satrip") },
  { value: "DVD", re: rx("dvd|dvdrip|dvd5|dvd9") },
];

const CODECS: Rule<Codec>[] = [
  { value: "AV1", re: rx("av1") },
  { value: "HEVC", re: rx("x[ .]?265|h[ .]?265|hevc") },
  { value: "AVC", re: rx("x[ .]?264|h[ .]?264|avc") },
  { value: "XviD", re: rx("xvid|divx") },
  { value: "VP9", re: rx("vp9") },
];

const HDRS: Rule<Hdr>[] = [
  { value: "DV", re: rx("dv|dovi|dolby[ .]?vision") },
  { value: "HDR10+", re: /(?<![a-z0-9])(?:hdr10\+|hdr10plus)/i },
  { value: "HDR", re: rx("hdr|hdr10") },
];

const CHANNELS_RE = /(?<![0-9.])([2578])[ .]([01])(?![0-9])/;

const AUDIO: Rule<string>[] = [
  { value: "Atmos", re: rx("atmos") },
  { value: "TrueHD", re: rx("truehd") },
  { value: "DTS-HD", re: rx("dts[ .-]?hd(?:[ .-]?ma)?|dts[ .-]?x") },
  { value: "DTS", re: rx("dts") },
  { value: "DD+", re: rx("ddp(?:[ .]?[257][ .]?[01])?|dd\\+|e[ .-]?ac[ .-]?3") },
  { value: "DD", re: rx("dd(?:[ .]?[257][ .]?[01])?|ac[ .-]?3") },
  { value: "AAC", re: rx("aac(?:[ .]?[257][ .]?[01])?") },
  { value: "FLAC", re: rx("flac") },
  { value: "Opus", re: rx("opus") },
  { value: "MP3", re: rx("mp3") },
];

// Language tokens -> ISO 639-1. Two-letter codes are left out on purpose:
// "it", "de", "en" etc. collide with ordinary title words.
const LANG_BODIES: [string, string][] = [
  ["it", "ita|italian|italiano"],
  ["en", "eng|english"],
  ["fr", "fre|fra|french|truefrench|vff|vfq|vf2|vfi"],
  ["es", "spa|esp|spanish|castellano|latino"],
  ["de", "ger|deu|german|deutsch"],
  ["pt", "por|portuguese|pt[ .-]?br|dublado"],
  ["ru", "rus|russian"],
  ["ja", "jpn|jap|japanese"],
  ["ko", "kor|korean"],
  ["zh", "chi|chs|cht|chinese|mandarin|cantonese"],
  ["hi", "hin|hindi"],
  ["pl", "pol|polish|pl[ .-]?dub"],
  ["nl", "dut|nld|dutch"],
  ["tr", "tur|turkish"],
  ["ar", "ara|arabic"],
  ["sv", "swe|swedish"],
];
const LANGS: Rule<string>[] = LANG_BODIES.map(([value, body]) => ({ value, re: rx(body) }));

export const LANGUAGE_NAMES: Record<string, string> = {
  it: "Italian", en: "English", fr: "French", es: "Spanish", de: "German", pt: "Portuguese",
  ru: "Russian", ja: "Japanese", ko: "Korean", zh: "Chinese", hi: "Hindi", pl: "Polish",
  nl: "Dutch", tr: "Turkish", ar: "Arabic", sv: "Swedish",
};

const LANG_ALT = LANG_BODIES.map(([, b]) => b).join("|");
const SUB_WORD = "sub(?:s|bed|titles?)?";
const SEP = "[ ._-]";
// "SUB ITA", "subita", "Sub.ITA.ENG" (languages after the word win)...
const SUB_AFTER_RE = new RegExp(`${B}${SUB_WORD}${SEP}*(?:${LANG_ALT})(?:${SEP}+(?:${LANG_ALT}))*${E}`, "gi");
// ...then "ITA subs", "ENG Subbed" on what is left.
const SUB_BEFORE_RE = new RegExp(`${B}(?:${LANG_ALT})${SEP}*${SUB_WORD}${E}`, "gi");
const VOST_RE = rx("vost(?:fr)?");
const MULTI_RE = rx("multi(?:[ .-]?(?:audio|lang|sub))?|dual[ .-]?audio");

const YEAR_RE = /(?<![0-9a-z])(19[2-9]\d|20[0-4]\d)(?![0-9a-z])/gi;
const SXE_RE = /(?<![a-z0-9])s(\d{1,2})[ .]?e(\d{1,3})(?:[ .-]*e?(\d{1,3}))?(?![0-9])/i;
const SEASON_RE = /(?<![a-z0-9])(?:s(\d{1,2})(?![0-9e])|(?:season|stagione|saison|temporada|staffel)[ .]?(\d{1,2}))/i;
const NXN_RE = /(?<![a-z0-9])(\d{1,2})x(\d{2,3})(?![0-9])/i;
const PACK_RE = rx("complete|completa|full[ .]?season|season[ .]?pack|integrale");
const EXT_RE = /\.(mkv|mp4|avi|m4v|ts|wmv|mov|iso)$/i;
const OTHER_TAGS = rx(
  "proper|repack|extended|unrated|uncut|remastered|imax|dc|directors[ .]?cut|10[ .-]?bit|8[ .-]?bit|hybrid|internal|limited|dubbed|subbed|multi|dual|complete",
);

function first<T>(rules: Rule<T>[], s: string): { value: T; index: number } | undefined {
  for (const r of rules) {
    const m = r.re.exec(s);
    if (m) return { value: r.value, index: m.index };
  }
  return undefined;
}

function all<T>(rules: Rule<T>[], s: string): T[] {
  return rules.filter((r) => r.re.test(s)).map((r) => r.value);
}

/** Strip site prefixes like "[ www.site.org ] - " or "www.site.org - ". */
function stripPrefix(s: string): string {
  let out = s.trim();
  for (;;) {
    const before = out;
    out = out.replace(/^(?:\[[^\]]*\]|【[^】]*】|\([^)]*www\.[^)]*\))\s*[-–]?\s*/i, "");
    out = out.replace(/^www\.[a-z0-9.-]+\.[a-z]{2,}\s*[-–]?\s*/i, "");
    if (out === before) return out;
  }
}

function cleanTitle(s: string): string {
  return s
    .replace(/[._]/g, " ")
    .replace(/\s+-\s*$/, "")
    .replace(/[\s([{-]+$/, "")
    .replace(/^[\s\-–]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseRelease(raw: string): Parsed {
  const name = stripPrefix(raw.replace(EXT_RE, ""));
  // Remove subtitle mentions before reading audio languages.
  const subtitles = new Set<string>();
  const takeSubs = (m: string) => {
    for (const l of LANGS) if (new RegExp(l.re.source, "gi").test(m)) subtitles.add(l.value);
    return " ";
  };
  const withoutSubs = name.replace(SUB_AFTER_RE, takeSubs).replace(SUB_BEFORE_RE, takeSubs);
  if (VOST_RE.test(name)) subtitles.add("fr");

  const cut: number[] = [];

  // Year: first plausible year that isn't the very start of the name
  // (so "1917.2019.1080p" -> title "1917", year 2019).
  let year: number | undefined;
  for (const m of name.matchAll(YEAR_RE)) {
    if (m.index! > 0) {
      year = Number(m[1]);
      cut.push(m.index!);
      break;
    }
  }

  let season: number | undefined;
  let episode: number | undefined;
  let episodeEnd: number | undefined;
  const sxe = SXE_RE.exec(name) ?? NXN_RE.exec(name);
  if (sxe) {
    season = Number(sxe[1]);
    episode = Number(sxe[2]);
    if (sxe[3] && Number(sxe[3]) > episode) episodeEnd = Number(sxe[3]);
    cut.push(sxe.index);
  } else {
    const sm = SEASON_RE.exec(name);
    if (sm) {
      season = Number(sm[1] ?? sm[2]);
      cut.push(sm.index);
    }
  }
  const packMatch = PACK_RE.exec(name);
  const isPack = (season !== undefined && episode === undefined) || !!packMatch;
  if (packMatch) cut.push(packMatch.index);

  const res = first(RESOLUTIONS, name);
  const src = first(SOURCES, name);
  const codec = first(CODECS, name);
  for (const x of [res, src, codec, first(HDRS, name), first(AUDIO, name), first(LANGS, name)]) {
    if (x && x.index > 0) cut.push(x.index);
  }
  const other = OTHER_TAGS.exec(name);
  if (other && other.index > 0) cut.push(other.index);
  for (const re of [SUB_AFTER_RE, SUB_BEFORE_RE]) {
    const sub = new RegExp(re.source, "i").exec(name);
    if (sub && sub.index > 0) cut.push(sub.index);
  }

  const end = cut.length ? Math.min(...cut) : name.length;
  let title = cleanTitle(name.slice(0, end));
  if (!title) title = cleanTitle(name);

  const groupMatch = /-\s*([A-Za-z0-9][A-Za-z0-9_]{1,24})\s*(?:\[[^\]]*\])?$/.exec(name);
  // Avoid taking a tag (e.g. "-DTS") or language as the group.
  const group =
    groupMatch &&
    !first(AUDIO, groupMatch[1]) &&
    !first(LANGS, groupMatch[1]) &&
    !first(CODECS, groupMatch[1]) &&
    !/^\d+$/.test(groupMatch[1])
      ? groupMatch[1]
      : undefined;

  const languages = all(LANGS, withoutSubs);

  return {
    title,
    year,
    season,
    episode,
    episodeEnd,
    isPack,
    resolution: res?.value,
    source: src?.value === "Remux" || /remux/i.test(name) ? "Remux" : src?.value,
    codec: codec?.value,
    hdr: dedupeHdr(all(HDRS, name)),
    tenBit: /(?<![0-9])10[ .-]?bit/i.test(name),
    audio: dedupeAudio(all(AUDIO, name)),
    channels: CHANNELS_RE.exec(name)?.slice(1, 3).join("."),
    languages,
    subtitles: [...subtitles],
    multi: MULTI_RE.test(withoutSubs) || languages.length > 1,
    group,
  };
}

function dedupeHdr(h: Hdr[]): Hdr[] {
  return h.includes("HDR10+") ? h.filter((x) => x !== "HDR") : h;
}

function dedupeAudio(a: string[]): string[] {
  let out = a;
  if (out.includes("DTS-HD")) out = out.filter((x) => x !== "DTS");
  if (out.includes("DD+")) out = out.filter((x) => x !== "DD");
  return out;
}

/** Key used to group results that belong to the same movie/show. */
export function titleKey(p: Parsed): string {
  const t = p.title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return p.season !== undefined ? `tv:${t}` : `${t}|${p.year ?? ""}`;
}
