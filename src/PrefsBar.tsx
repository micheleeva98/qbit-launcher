import { LANGUAGE_NAMES } from "./parse";
import { useState } from "react";
import { AdvancedKey, DEFAULT_ADVANCED, Prefs } from "./rank";

export const ADVANCED: { key: Exclude<AdvancedKey, "minSeeds">; label: string; options: [string, string][] }[] = [
  {
    key: "dynamicRange",
    label: "HDR",
    options: [["prefer-sdr", "Prefer SDR"], ["any", "Any"], ["sdr", "SDR only"], ["hdr", "HDR10 / HDR10+"], ["dv", "Dolby Vision"]],
  },
  { key: "codec", label: "Codec", options: [["any", "Any"], ["AVC", "H.264"], ["HEVC", "H.265 / HEVC"], ["AV1", "AV1"]] },
  {
    key: "source",
    label: "Source",
    options: [["any", "Any (no CAM)"], ["remux", "Remux"], ["bluray", "Blu-ray"], ["webdl", "WEB-DL"], ["web", "Any web"]],
  },
  {
    key: "audioFormat",
    label: "Audio format",
    options: [["any", "Any"], ["surround", "5.1 or more"], ["lossless", "Lossless (TrueHD/DTS-HD)"], ["atmos", "Dolby Atmos"]],
  },
  { key: "bitDepth", label: "Bit depth", options: [["any", "Any"], ["10", "10-bit"], ["8", "8-bit"]] },
];

export function advancedLabel(k: AdvancedKey, p: Prefs): string {
  if (k === "minSeeds") return `at least ${p.minSeeds} seeds`;
  const a = ADVANCED.find((x) => x.key === k)!;
  return a.options.find(([v]) => v === p[k])?.[1] ?? String(p[k]);
}

const LANGS = Object.entries(LANGUAGE_NAMES);

export default function PrefsBar({ prefs, onChange }: { prefs: Prefs; onChange: (p: Prefs) => void }) {
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => onChange({ ...prefs, [k]: v });
  const active = (Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).filter((k) => prefs[k] !== DEFAULT_ADVANCED[k]).length;
  const [adv, setAdv] = useState(active > 0);
  return (
    <div className="prefs-wrap">
    <div className="prefs">
      <label>
        Audio
        <select value={prefs.audioLanguage} onChange={(e) => set("audioLanguage", e.target.value)}>
          <option value="any">Any language</option>
          {LANGS.map(([c, n]) => (
            <option key={c} value={c}>{n}</option>
          ))}
        </select>
      </label>
      <label>
        Subtitles
        <select value={prefs.subtitleLanguage} onChange={(e) => set("subtitleLanguage", e.target.value)}>
          <option value="none">Don't care</option>
          {LANGS.map(([c, n]) => (
            <option key={c} value={c}>{n} (preferred)</option>
          ))}
        </select>
      </label>
      <label>
        Quality
        <select value={prefs.resolution} onChange={(e) => set("resolution", e.target.value)}>
          <option value="2160p">Up to 4K</option>
          <option value="1080p">Up to 1080p</option>
          <option value="720p">Up to 720p</option>
          <option value="any">Highest available</option>
        </select>
      </label>
      <label>
        Size
        <select value={prefs.sizeMode} onChange={(e) => set("sizeMode", e.target.value)}>
          <option value="fastest">Fastest to start (est. from seeders)</option>
          <option value="small">Smallest</option>
          <option value="balanced">Balanced</option>
          <option value="best">Best quality</option>
        </select>
      </label>
      <label>
        Max GB
        <input
          type="number"
          min={0}
          step={1}
          placeholder="no limit"
          value={prefs.maxSizeGb || ""}
          onChange={(e) => set("maxSizeGb", Number(e.target.value) || 0)}
        />
      </label>
      <button type="button" className={`link adv-toggle ${active ? "on" : ""}`} onClick={() => setAdv(!adv)}>
        Advanced{active ? ` (${active})` : ""} {adv ? "▴" : "▾"}
      </button>
    </div>
    {adv && (
      <div className="prefs prefs-adv">
        {ADVANCED.map((a) => (
          <label key={a.key}>
            {a.label}
            <select value={prefs[a.key]} onChange={(e) => set(a.key, e.target.value)}>
              {a.options.map(([v, l]) => (
                <option key={v} value={v}>{l}</option>
              ))}
            </select>
          </label>
        ))}
        <label>
          Min seeds
          <input
            type="number"
            min={0}
            step={1}
            placeholder="any"
            value={prefs.minSeeds || ""}
            onChange={(e) => set("minSeeds", Math.max(0, Number(e.target.value) || 0))}
          />
        </label>
        {active > 0 && (
          <button type="button" className="link" onClick={() => onChange({ ...prefs, ...DEFAULT_ADVANCED })}>Reset</button>
        )}
        <span className="muted small adv-note">Strict: releases whose name doesn't say are skipped. CAM copies are always skipped.</span>
      </div>
    )}
    </div>
  );
}
