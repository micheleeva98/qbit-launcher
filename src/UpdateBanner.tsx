import { useEffect, useState } from "react";
import { check, Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { api, open } from "./api";
import { t } from "./i18n";

const RELEASES = "https://github.com/micheleeva98/qbit-launcher/releases/latest";

// Checks the public releases feed once at start (and every 12 h). Silent when
// offline or when no feed exists yet; only shows a bar when an update is there.
export default function UpdateBanner() {
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "downloading" | "error">("idle");
  const [progress, setProgress] = useState<{ done: number; total: number | null }>({ done: 0, total: null });
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [portable, setPortable] = useState(false);
  useEffect(() => {
    api.isPortable().then(setPortable).catch(() => {});
  }, []);

  useEffect(() => {
    if (import.meta.env.DEV) return;
    const run = () => check().then((u) => u && setUpdate(u)).catch(() => {});
    const first = setTimeout(run, 5_000);
    const timer = setInterval(run, 12 * 3600_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  async function install() {
    if (!update) return;
    setState("downloading");
    setError(null);
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === "Started") setProgress({ done: 0, total: e.data.contentLength ?? null });
        else if (e.event === "Progress") setProgress((p) => ({ ...p, done: p.done + e.data.chunkLength }));
      });
      await relaunch();
    } catch (e) {
      setState("error");
      setError(String(e));
    }
  }

  if (!update || dismissed) return null;
  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : null;
  return (
    <div className="update-bar">
      <span>
        <b>qBit Launcher {update.version}</b> {t("is available (you have {v}).", { v: update.currentVersion })}
      </span>
      {portable ? (
        <>
          <span className="muted small">{t("Portable version: download the new zip and replace the app file (keep the data folder).")}</span>
          <button onClick={() => open(RELEASES)}>{t("Open download page")}</button>
          <button className="ghost sm" onClick={() => setDismissed(true)}>{t("Later")}</button>
        </>
      ) : state === "downloading" ? (
        <span className="muted">
          {t("Downloading")}
          {pct !== null ? ` ${pct}%` : "…"} {t("The app restarts by itself.")}
        </span>
      ) : (
        <>
          <button onClick={install}>{t("Install and restart")}</button>
          <button className="ghost sm" onClick={() => setDismissed(true)}>{t("Later")}</button>
        </>
      )}
      {error && <span className="error small">{error}</span>}
    </div>
  );
}
