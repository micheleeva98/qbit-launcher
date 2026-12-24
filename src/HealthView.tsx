import { useEffect, useState } from "react";
import { api, formatSize, HealthItem } from "./api";
import { t } from "./i18n";

const NAME: Record<HealthItem["id"], string> = {
  qbittorrent: "qBittorrent",
  plugins: "Search plugins",
  python: "Python (needed by search plugins)",
  tmdb: "TMDB (posters, plots, trailers)",
  opensubtitles: "OpenSubtitles",
  player: "Video player",
  disk: "Disk space",
  data: "Saved data",
  background: "Background tasks",
};

/** What to do when a check fails. */
const FIX: Record<HealthItem["id"], string> = {
  qbittorrent: "Open qBittorrent, then Tools → Options → Web UI: tick “Web User Interface”, and check the address, username and password in Settings → Change connection.",
  plugins: "In qBittorrent: View → Search Engine, then the Search tab → Search plugins… → Install a new one (or tick an installed one).",
  python: "Search plugins need Python. Install it from python.org (tick “Add Python to PATH”), then restart qBittorrent.",
  tmdb: "Get a free API key at themoviedb.org → Settings → API, and paste it in Settings.",
  opensubtitles: "Optional. Add an API key, username and password in Settings to get subtitles automatically.",
  player: "Install VLC (videolan.org) so the launcher can pick the audio/subtitle language and resume where you stopped.",
  disk: "Free some space: delete watched downloads in the Library (🧹 Free up), or turn on cleanup when space is low in Settings.",
  data: "A saved file was damaged (e.g. the PC switched off while saving) and was restored from its backup copy, so the last few changes may be missing. The damaged copy is kept next to it as .broken-….",
  background: "Cleanup, stop-seeding and the episode queue haven't run recently. Restart the app; if it keeps happening, check the qBittorrent connection.",
};

const ICON: Record<HealthItem["status"], string> = { ok: "✅", warn: "⚠️", error: "❌", off: "⚪" };

export default function HealthView({ onBack }: { onBack: () => void }) {
  const [items, setItems] = useState<HealthItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = () => {
    setItems(null);
    setError(null);
    api.healthCheck().then(setItems).catch((e) => setError(String(e)));
  };
  useEffect(run, []);
  const detail = (i: HealthItem) => {
    if (i.id === "disk" && /^\d+$/.test(i.detail)) return t("{s} free", { s: formatSize(Number(i.detail)) });
    if (i.id === "player" && i.status === "warn" && i.detail) return t("{p} (not VLC: no language choice or resume)", { p: i.detail });
    if (i.id === "opensubtitles" && i.status === "off") return t("Not set up");
    if (i.id === "data") return i.detail ? t("Restored from backup: {f}", { f: i.detail }) : t("No damaged files");
    if (i.id === "background") return i.detail ? t("Last run {n} s ago", { n: i.detail }) : t("Not run yet");
    return i.detail;
  };
  return (
    <div className="settings-wrap"><div className="settings health">
      <div className="settings-top">
        <h1>{t("Health check")}</h1>
        <button className="ghost sm" onClick={run} disabled={!items && !error}>↻ {t("Check again")}</button>
        <button className="secondary sm" onClick={onBack}>{t("Back")}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {!items && !error && <div className="muted">{t("Checking…")}</div>}
      {items?.map((i) => (
        <div key={i.id} className={`health-row st-${i.status}`}>
          <span className="health-icon">{ICON[i.status]}</span>
          <div>
            <b>{t(NAME[i.id])}</b>
            {detail(i) && <div className="muted small health-detail">{detail(i)}</div>}
            {(i.status === "error" || i.status === "warn" || i.status === "off") && <div className="small health-fix">{t(FIX[i.id])}</div>}
          </div>
        </div>
      ))}
    </div></div>
  );
}
