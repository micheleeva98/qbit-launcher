import { Icon } from "./Icon";
import { t } from "./i18n";
import { LANGUAGE_NAMES } from "./parse";
import { createContext, useEffect, useState } from "react";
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
  if (k === "minSeeds") return t("at least {n} seeds", { n: p.minSeeds });
  const a = ADVANCED.find((x) => x.key === k)!;
  const l = a.options.find(([v]) => v === p[k])?.[1];
  return l ? t(l) : String(p[k]);
}

const LANGS = Object.entries(LANGUAGE_NAMES);

const RES_SHORT: Record<string, string> = { "2160p": "≤4K", "1080p": "≤1080p", "720p": "≤720p", any: "Best res" };
const MODE_SHORT: Record<string, string> = { fastest: "Fastest", small: "Smallest", balanced: "Balanced", best: "Best quality" };

/** One-line summary of the release preferences, e.g. "EN · ≤4K · Fastest". */
export function prefsSummary(p: Prefs): string {
  const adv = (Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).filter((k) => p[k] !== DEFAULT_ADVANCED[k]).length;
  return [
    p.audioLanguage === "any" ? t("Any audio") : p.audioLanguage.toUpperCase(),
    p.subtitleLanguage !== "none" ? t("{l} subs", { l: p.subtitleLanguage.toUpperCase() }) : null,
    t(RES_SHORT[p.resolution] ?? p.resolution),
    t(MODE_SHORT[p.sizeMode] ?? p.sizeMode),
    p.maxSizeGb ? t("≤{n} GB", { n: p.maxSizeGb }) : null,
    adv ? t("+{n} filters", { n: adv }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Header pill that opens the release preferences panel. */
export function PrefsPill({ prefs, open, onToggle }: { prefs: Prefs; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`prefs-pill ${open ? "on" : ""}`} title={t("Release preferences: language, quality, priority")} onClick={onToggle}>
      <Icon name="sliders" size={15} />
      <span className="prefs-pill-text">{prefsSummary(prefs)}</span>
      <span className="prefs-pill-caret">{open ? "▴" : "▾"}</span>
    </button>
  );
}

export default function PrefsBar({ prefs, onChange }: { prefs: Prefs; onChange: (p: Prefs) => void }) {
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => onChange({ ...prefs, [k]: v });
  const active = (Object.keys(DEFAULT_ADVANCED) as AdvancedKey[]).filter((k) => prefs[k] !== DEFAULT_ADVANCED[k]).length;
  const [adv, setAdv] = useState(active > 0);
  return (
    <div className="prefs-wrap">
    <div className="prefs">
      <label>
        {t("Audio")}
        <select value={prefs.audioLanguage} onChange={(e) => set("audioLanguage", e.target.value)}>
          <option value="any">{t("Any language")}</option>
          {LANGS.map(([c, n]) => (
            <option key={c} value={c}>{t(n)}</option>
          ))}
        </select>
      </label>
      <label>
        {t("Subtitles")}
        <select value={prefs.subtitleLanguage} onChange={(e) => set("subtitleLanguage", e.target.value)}>
          <option value="none">{t("Don't care")}</option>
          {LANGS.map(([c, n]) => (
            <option key={c} value={c}>{t("{l} (preferred)", { l: t(n) })}</option>
          ))}
        </select>
      </label>
      <label>
        {t("Quality")}
        <select value={prefs.resolution} onChange={(e) => set("resolution", e.target.value)}>
          <option value="2160p">{t("Up to 4K")}</option>
          <option value="1080p">{t("Up to 1080p")}</option>
          <option value="720p">{t("Up to 720p")}</option>
          <option value="any">{t("Highest available")}</option>
        </select>
      </label>
      <label>
        {t("Release priority")}
        <select value={prefs.sizeMode} title={t("What decides between releases that match your filters")} onChange={(e) => set("sizeMode", e.target.value)}>
          <option value="fastest">{t("Fastest to start (est. from seeders)")}</option>
          <option value="small">{t("Smallest file")}</option>
          <option value="balanced">{t("Balanced")}</option>
          <option value="best">{t("Best quality")}</option>
        </select>
      </label>
      <label>
        {t("Max GB")}
        <input
          type="number"
          min={0}
          step={1}
          placeholder={t("no limit")}
          value={prefs.maxSizeGb || ""}
          onChange={(e) => set("maxSizeGb", Number(e.target.value) || 0)}
        />
      </label>
      <button type="button" className={`link adv-toggle ${active ? "on" : ""}`} onClick={() => setAdv(!adv)}>
        {t("Advanced")}{active ? ` (${active})` : ""} {adv ? "▴" : "▾"}
      </button>
    </div>
    {adv && (
      <div className="prefs prefs-adv">
        {ADVANCED.map((a) => (
          <label key={a.key}>
            {t(a.label)}
            <select value={prefs[a.key]} onChange={(e) => set(a.key, e.target.value)}>
              {a.options.map(([v, l]) => (
                <option key={v} value={v}>{t(l)}</option>
              ))}
            </select>
          </label>
        ))}
        <label>
          {t("Min seeds")}
          <input
            type="number"
            min={0}
            step={1}
            placeholder={t("any")}
            value={prefs.minSeeds || ""}
            onChange={(e) => set("minSeeds", Math.max(0, Number(e.target.value) || 0))}
          />
        </label>
        <div className="adv-foot small">
          <span className="muted">{t("Strict filters skip releases whose name doesn't say. “Prefer SDR” only ranks. CAM copies are always skipped.")}</span>
          {active > 0 && (
            <button type="button" className="link" onClick={() => onChange({ ...prefs, ...DEFAULT_ADVANCED })}>{t("Reset")}</button>
          )}
        </div>
      </div>
    )}
    </div>
  );
}

/** Counts "Apply" presses: pages show what the new preferences changed. */
export const PrefsAppliedContext = createContext(0);

const samePrefs = (a: Prefs, b: Prefs) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Preferences on a movie or show page: changes wait for Apply, which re-picks
 * the release (so the Download & play button switches to the new best match).
 */
export function PrefsEditor({ prefs, onApply }: { prefs: Prefs; onApply: (p: Prefs) => void }) {
  const [draft, setDraft] = useState(prefs);
  // saved from elsewhere (e.g. a "Drop …" button): start from that
  useEffect(() => setDraft(prefs), [prefs]);
  const dirty = !samePrefs(draft, prefs);
  useEffect(() => {
    if (!dirty) return;
    const enter = (e: KeyboardEvent) => {
      if (e.key === "Enter" && (e.target as HTMLElement | null)?.closest(".prefs-wrap")) {
        e.preventDefault();
        onApply(draft);
      }
    };
    window.addEventListener("keydown", enter);
    return () => window.removeEventListener("keydown", enter);
  }, [dirty, draft]);
  return (
    <div className="prefs-editor">
      <PrefsBar prefs={draft} onChange={setDraft} />
      {dirty && (
        <div className="prefs-apply">
          <span className="small grow">{t("Preferences changed. Apply them to pick the release again.")}</span>
          <button type="button" className="ghost sm" onClick={() => setDraft(prefs)}>{t("Discard")}</button>
          <button type="button" className="sm" onClick={() => onApply(draft)}>{t("Apply")}</button>
        </div>
      )}
    </div>
  );
}
