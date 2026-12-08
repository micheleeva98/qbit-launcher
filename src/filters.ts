import { Parsed } from "./parse";
import { SearchResult } from "./api";

export interface Row extends SearchResult {
  p: Parsed;
  key: string;
}

export const UNKNOWN = "?";

export interface Filters {
  text: string;
  resolutions: Set<string>;
  languages: Set<string>;
  codecs: Set<string>;
  sources: Set<string>;
  hdrOnly: boolean;
  hideCam: boolean;
  minSeeds: number;
  /** GB, 0 = no limit */
  maxSizeGb: number;
  /** title group keys; empty = all */
  titles: Set<string>;
}

export function emptyFilters(preferredLanguages: string[] = [], hideCam = true): Filters {
  return {
    text: "",
    resolutions: new Set(),
    languages: new Set(preferredLanguages),
    codecs: new Set(),
    sources: new Set(),
    hdrOnly: false,
    hideCam,
    minSeeds: 0,
    maxSizeGb: 0,
    titles: new Set(),
  };
}

const inSet = (set: Set<string>, v: string | undefined) => set.size === 0 || set.has(v ?? UNKNOWN);

export function langValues(p: Parsed): string[] {
  const v = [...p.languages];
  if (p.multi) v.push("multi");
  return v.length ? v : [UNKNOWN];
}

export function matchLanguage(set: Set<string>, p: Parsed): boolean {
  return set.size === 0 || langValues(p).some((l) => set.has(l));
}

export function applyFilters(rows: Row[], f: Filters, skip?: keyof Filters): Row[] {
  const text = f.text.trim().toLowerCase();
  return rows.filter((r) => {
    const p = r.p;
    if (skip !== "titles" && f.titles.size && !f.titles.has(r.key)) return false;
    if (skip !== "resolutions" && !inSet(f.resolutions, p.resolution)) return false;
    if (skip !== "codecs" && !inSet(f.codecs, p.codec)) return false;
    if (skip !== "sources" && !inSet(f.sources, p.source)) return false;
    if (skip !== "languages" && !matchLanguage(f.languages, p)) return false;
    if (f.hdrOnly && p.hdr.length === 0) return false;
    if (f.hideCam && p.source === "CAM") return false;
    if (f.minSeeds > 0 && r.nbSeeders < f.minSeeds) return false;
    if (f.maxSizeGb > 0 && r.fileSize > f.maxSizeGb * 1e9) return false;
    if (text && !r.fileName.toLowerCase().includes(text)) return false;
    return true;
  });
}

/** Count values for a facet over rows filtered by every *other* facet. */
export function facetCounts(rows: Row[], get: (r: Row) => string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const vals = get(r);
    for (const v of vals.length ? vals : [UNKNOWN]) m.set(v, (m.get(v) ?? 0) + 1);
  }
  return m;
}
