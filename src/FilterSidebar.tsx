import { Filters, Row, applyFilters, facetCounts, langValues, UNKNOWN } from "./filters";
import { LANGUAGE_NAMES } from "./parse";

const RES_ORDER = ["2160p", "1080p", "720p", "SD", UNKNOWN];
const SRC_ORDER = ["Remux", "BluRay", "WEB-DL", "WEBRip", "WEB", "HDTV", "DVD", "CAM", UNKNOWN];
const CODEC_ORDER = ["AV1", "HEVC", "AVC", "VP9", "XviD", UNKNOWN];

type SetKey = "resolutions" | "languages" | "codecs" | "sources";

export default function FilterSidebar({
  rows,
  filters,
  onChange,
}: {
  rows: Row[];
  filters: Filters;
  onChange: (f: Filters) => void;
}) {
  const toggle = (key: SetKey, v: string) => {
    const next = new Set(filters[key]);
    if (next.has(v)) next.delete(v);
    else next.add(v);
    onChange({ ...filters, [key]: next });
  };

  const counts = (key: SetKey, get: (r: Row) => string[]) => facetCounts(applyFilters(rows, filters, key), get);

  const section = (label: string, key: SetKey, values: Map<string, number>, order?: string[], name?: (v: string) => string) => {
    const keys = [...new Set([...values.keys(), ...filters[key]])];
    keys.sort((a, b) =>
      order ? idx(order, a) - idx(order, b) : a === UNKNOWN ? 1 : b === UNKNOWN ? -1 : (values.get(b) ?? 0) - (values.get(a) ?? 0),
    );
    if (!keys.length) return null;
    return (
      <div className="fsec">
        <div className="fhead">
          {label}
          {filters[key].size > 0 && (
            <button className="link small" onClick={() => onChange({ ...filters, [key]: new Set() })}>clear</button>
          )}
        </div>
        <div className="chips">
          {keys.map((v) => (
            <button key={v} className={`chip ${filters[key].has(v) ? "on" : ""}`} onClick={() => toggle(key, v)}>
              {v === UNKNOWN ? "unknown" : name ? name(v) : v}
              <span className="n">{values.get(v) ?? 0}</span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  return (
    <aside className="sidebar">
      <input
        className="ftext"
        placeholder="Filter names…"
        value={filters.text}
        onChange={(e) => onChange({ ...filters, text: e.target.value })}
      />
      {section("Resolution", "resolutions", counts("resolutions", (r) => (r.p.resolution ? [r.p.resolution] : [])), RES_ORDER)}
      {section("Audio language", "languages", counts("languages", (r) => langValues(r.p)), undefined, (v) =>
        v === "multi" ? "Multi" : LANGUAGE_NAMES[v] ?? v,
      )}
      {section("Codec", "codecs", counts("codecs", (r) => (r.p.codec ? [r.p.codec] : [])), CODEC_ORDER)}
      {section("Source", "sources", counts("sources", (r) => (r.p.source ? [r.p.source] : [])), SRC_ORDER)}
      <div className="fsec">
        <label className="row small">
          <input type="checkbox" checked={filters.hdrOnly} onChange={(e) => onChange({ ...filters, hdrOnly: e.target.checked })} />
          HDR / Dolby Vision only
        </label>
        <label className="row small">
          <input type="checkbox" checked={filters.hideCam} onChange={(e) => onChange({ ...filters, hideCam: e.target.checked })} />
          Hide CAM / TS
        </label>
      </div>
      <div className="fsec">
        <label className="small">
          Min seeds
          <input
            type="number"
            min={0}
            value={filters.minSeeds || ""}
            onChange={(e) => onChange({ ...filters, minSeeds: Number(e.target.value) || 0 })}
          />
        </label>
        <label className="small">
          Max size (GB)
          <input
            type="number"
            min={0}
            step={0.5}
            value={filters.maxSizeGb || ""}
            onChange={(e) => onChange({ ...filters, maxSizeGb: Number(e.target.value) || 0 })}
          />
        </label>
      </div>
    </aside>
  );
}

function idx(order: string[], v: string) {
  const i = order.indexOf(v);
  return i < 0 ? order.length : i;
}
