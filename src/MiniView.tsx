import { api, formatSpeed } from "./api";
import { t } from "./i18n";
import { formatDuration } from "./ready";
import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { DOWNLOADS_EVENT, DownloadView } from "./useDownloads";

const DAY = 24 * 3600 * 1000;

/** The small always-on-top window: progress and "ready in" of current
 * downloads. It shows what the main window polls (no second poll). */
export default function MiniView() {
  const [items, setItems] = useState<DownloadView[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const off = listen<{ items: DownloadView[] | null; error: string | null }>(DOWNLOADS_EVENT, (e) => {
      if (e.payload.items) setItems(e.payload.items);
      setError(e.payload.error);
    });
    return () => {
      off.then((f) => f());
    };
  }, []);
  const shown = items.filter((d) => !d.complete || (!d.meta?.watchedAt && (d.meta?.addedAt ?? 0) * 1000 > Date.now() - DAY));
  return (
    <div className="mini">
      {error && <div className="error small">{error}</div>}
      {!shown.length && !error && <div className="muted small">{t("Nothing downloading.")}</div>}
      {shown.map((d) => {
        const m = d.mainFile;
        const ready = d.complete || !!d.ready?.ready;
        const pct = (m ? m.progress : d.progress) * 100;
        const ep = d.meta?.media === "tv" ? d.episodes?.find((e) => e.index === m?.index) : undefined;
        const title = (d.meta?.title ?? d.name) + (ep ? ` · S${String(ep.season).padStart(2, "0")}E${String(ep.episode).padStart(2, "0")}` : "");
        const status = ready
          ? t("Ready to play")
          : d.meta?.queuedAfter
            ? t("Queued")
            : d.paused
              ? t("Paused")
              : d.ready?.etaSec != null
                ? t("ready in ~{t}", { t: formatDuration(d.ready.etaSec) })
                : t("Waiting for peers…");
        return (
          <div key={d.hash} className={`mini-item ${ready ? "is-ready" : ""}`}>
            <div className="mini-title" title={title}>{title}</div>
            <div className="dock-bar"><div style={{ width: `${pct}%` }} /></div>
            <div className="mini-line small">
              <span className={ready ? "ok" : "muted"}>
                {status} · {pct.toFixed(0)}%{!d.complete && !d.paused && d.speed > 0 ? ` · ${formatSpeed(d.speed)}` : ""}
              </span>
              <button className={ready ? "play-cta xs" : "ghost xs"} disabled={!m} onClick={() => api.playDownload(d.hash).catch(() => {})}>▶</button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
