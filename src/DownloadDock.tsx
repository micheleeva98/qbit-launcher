import { useState } from "react";
import { formatDuration } from "./ready";
import { displayTitle, usePlay } from "./LibraryView";
import { useNav } from "./nav";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { t } from "./i18n";

const DAY = 24 * 3600 * 1000;

/** Bottom bar on every page: what's downloading, when it's ready, and Play. */
export default function DownloadDock({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  const { items } = useDownloadsCtx();
  const [hidden, setHidden] = useState(false);
  // Downloading, or finished in the last day and not played yet.
  const shown = items
    .filter((d) => !d.complete || (!d.meta?.watchedAt && (d.meta?.addedAt ?? 0) * 1000 > Date.now() - DAY))
    .slice(0, 3);
  if (!shown.length) return null;
  if (hidden)
    return (
      <button className="dock-tab" onClick={() => setHidden(false)}>
        ▴ {t("{n} downloading", { n: items.filter((d) => !d.complete).length })}
      </button>
    );
  return (
    <div className="dock">
      {shown.map((d) => (
        <DockItem key={d.hash} d={d} />
      ))}
      <div className="dock-side">
        <button className="link small" onClick={onOpenLibrary}>{t("Library")} →</button>
        <button className="link small muted" title={t("Hide")} onClick={() => setHidden(true)}>▾</button>
      </div>
    </div>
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
      {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" /> : <div className="noposter">🎬</div>}
      <div className="dock-info">
        <button className="link dock-title" title={displayTitle(d)} onClick={open}>{displayTitle(d)}</button>
        <div className="dock-bar"><div style={{ width: `${pct}%` }} /></div>
        <div className={`small ${ready ? "ok" : "muted"}`} title={err ?? undefined}>
          {err ? t("Play failed") : `${status} · ${pct.toFixed(0)}%`}
        </div>
      </div>
      <button className={ready ? "play-cta small-cta" : "secondary"} disabled={!m} onClick={play} title={ready ? "" : t("Play anyway")}>
        ▶
      </button>
    </div>
  );
}
