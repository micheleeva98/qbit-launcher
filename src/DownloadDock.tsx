import { Icon } from "./Icon";
import { useState } from "react";
import { Settings } from "./api";
import SpeedMenu from "./SpeedMenu";
import { formatDuration } from "./ready";
import { displayTitle, usePlay } from "./LibraryView";
import { useNav } from "./nav";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { t } from "./i18n";

const DAY = 24 * 3600 * 1000;

/** Footer on every page: what's downloading (with ▶ when ready), and the
 * mini window / TV mode switches. */
export default function DownloadDock({
  onOpenLibrary,
  showItems,
  mini,
  onToggleMini,
  tvMode,
  onToggleTv,
  settings,
  onSaveSettings,
}: {
  onOpenLibrary: () => void;
  showItems: boolean;
  mini: boolean;
  onToggleMini: () => void;
  tvMode: boolean;
  onToggleTv: () => void;
  settings: Settings;
  onSaveSettings: (s: Settings) => void;
}) {
  const { items } = useDownloadsCtx();
  const [hidden, setHidden] = useState(false);
  // Downloading, or finished in the last day and not played yet.
  const shown = showItems
    ? items.filter((d) => !d.complete || (!d.meta?.watchedAt && (d.meta?.addedAt ?? 0) * 1000 > Date.now() - DAY)).slice(0, 3)
    : [];
  const downloading = items.filter((d) => !d.complete).length;
  return (
    <footer className="dock">
      {shown.length > 0 && !hidden && shown.map((d) => <DockItem key={d.hash} d={d} />)}
      {shown.length > 0 && hidden && (
        <button className="ghost xs" onClick={() => setHidden(false)}>▴ {t("{n} downloading", { n: downloading })}</button>
      )}
      <div className="dock-side">
        {shown.length > 0 && (
          <>
            <button className="ghost xs" title={t("Open library")} onClick={onOpenLibrary}><Icon name="library" size={16} /></button>
            {!hidden && <button className="ghost xs" title={t("Hide the downloads from this bar")} onClick={() => setHidden(true)}><Icon name="chevronDown" size={16} /></button>}
          </>
        )}
        <SpeedMenu settings={settings} onSave={onSaveSettings} />
        <button className={`ghost xs ${mini ? "on" : ""}`} title={t("Mini window: download progress, always on top")} onClick={onToggleMini}>
          <Icon name="mini" size={16} />
        </button>
        <button className={`ghost xs ${tvMode ? "on" : ""}`} title={t("TV mode: big screen, arrow keys or remote (F11)")} onClick={onToggleTv}>
          <Icon name="tv" size={16} />
        </button>
      </div>
    </footer>
  );
}

function DockItem({ d }: { d: DownloadView }) {
  const { err, play } = usePlay(d);
  const nav = useNav();
  const m = d.mainFile;
  const ready = d.complete || (d.ready?.ready ?? false);
  const pct = (m ? m.progress : d.progress) * 100;
  let status: string;
  if (ready) status = t("Ready to play");
  else if (d.meta?.queuedAfter) status = t("Queued");
  else if (d.paused) status = t("Paused");
  else if (!m) status = t("Getting torrent info…");
  else if (d.ready?.etaSec != null) status = t("ready in ~{t}", { t: formatDuration(d.ready.etaSec) });
  else status = t("Waiting for peers…");
  const open = () => {
    const id = d.meta?.tmdbId;
    if (id) nav.go(d.meta?.media === "tv" ? { kind: "tv", id } : { kind: "id", id });
  };
  return (
    <div className={`dock-item ${ready ? "is-ready" : ""}`}>
      {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" /> : <div className="noposter"><Icon name="film" size={24} /></div>}
      <div className="dock-info">
        <button className="link dock-title" title={displayTitle(d)} onClick={open}>{displayTitle(d)}</button>
        <div className="dock-bar"><div style={{ width: `${pct}%` }} /></div>
        <div className={`small dock-status ${ready ? "ok" : "muted"}`} title={err ?? status}>
          {err ? t("Play failed") : `${status} · ${pct.toFixed(0)}%`}
        </div>
      </div>
      <button className={ready ? "play-cta small-cta" : "secondary"} disabled={!m} onClick={play} title={ready ? "" : t("Play anyway")}>
        <Icon name="play" size={14} />
      </button>
    </div>
  );
}
