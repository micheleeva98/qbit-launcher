import { LANGUAGE_NAMES } from "./parse";
import { Prefs } from "./rank";

const LANGS = Object.entries(LANGUAGE_NAMES);

export default function PrefsBar({ prefs, onChange }: { prefs: Prefs; onChange: (p: Prefs) => void }) {
  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => onChange({ ...prefs, [k]: v });
  return (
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
    </div>
  );
}
