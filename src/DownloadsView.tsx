import { useState } from "react";
import { api, formatSize, formatSpeed } from "./api";
import { formatDuration } from "./ready";
import { DownloadView, useDownloadsCtx } from "./useDownloads";

export default function DownloadsView({ highlight }: { highlight: string | null }) {
  const { items, error } = useDownloadsCtx();
  if (error) return <div className="notice error">Can't read downloads from qBittorrent: {error}</div>;
  if (!items.length) return <div className="notice muted">Nothing here yet. Search a movie and press Download &amp; play.</div>;
  return (
    <div className="downloads">
      {items.map((d) => (
        <DownloadCard key={d.hash} d={d} highlight={d.hash === highlight} />
      ))}
      <p className="muted small">
        “Ready to play” is an estimate from your current download speed and the movie's length. If playback catches up
        with the download, pause for a minute. Play uses VLC when installed, with your audio and subtitle language.
      </p>
    </div>
  );
}

function DownloadCard({ d, highlight }: { d: DownloadView; highlight: boolean }) {
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const m = d.mainFile;
  const title = d.meta?.title ?? d.name;
  const ready = d.ready?.ready ?? false;
  const failed = d.state === "error" || d.state === "missingFiles";

  const act = (f: () => Promise<unknown>) => () => {
    setErr(null);
    setInfo(null);
    f().catch((e) => setErr(String(e)));
  };

  const wantsLang = (d.meta?.audioLanguage ?? "any") !== "any" || (d.meta?.subtitleLanguage ?? "none") !== "none";
  async function play() {
    const r = await api.playDownload(d.hash);
    if (r.player === "default" && wantsLang)
      setInfo("Opened in your default player, which picks its own audio track. Install VLC so the launcher can choose the language.");
    else if (r.player !== "default" && r.languageForced)
      setInfo(`Opened in ${r.player === "vlc" ? "VLC" : "mpv"} with your language. If the release has no track in that language, the player uses its default.`);
  }

  let status: string;
  if (failed) status = `qBittorrent error (${d.state})`;
  else if (d.complete) status = "Downloaded";
  else if (d.paused) status = "Paused";
  else if (!m) status = "Getting torrent info from peers…";
  else if (ready) status = "Ready to play";
  else if (d.ready?.etaSec != null) status = `Buffering · ready in ~${formatDuration(d.ready.etaSec)} (estimate)`;
  else status = d.numSeeds > 0 ? "Connecting to peers…" : "Waiting for peers…";

  const fileProgress = m ? m.progress : d.progress;
  const bufferPct = m && m.size > 0 ? Math.min(100, (m.contiguousBytes / m.size) * 100) : 0;
  const neededPct = m && d.ready && m.size > 0 ? Math.min(100, (d.ready.neededBytes / m.size) * 100) : 0;

  return (
    <div className={`dl ${highlight ? "hl" : ""} ${ready ? "is-ready" : ""}`}>
      {d.meta?.posterUrl ? <img className="dl-poster" src={d.meta.posterUrl} alt="" /> : <div className="dl-poster noposter">🎬</div>}
      <div className="dl-body">
        <div className="dl-title">
          {title} {d.meta?.year && <span className="muted">({d.meta.year})</span>}
        </div>
        <div className={`dl-status ${ready ? "ok" : failed ? "error" : ""}`}>{status}</div>
        <div className="bar" title={`${(fileProgress * 100).toFixed(1)}% downloaded, ${bufferPct.toFixed(1)}% playable from the start`}>
          <div className="bar-total" style={{ width: `${fileProgress * 100}%` }} />
          <div className="bar-buffer" style={{ width: `${bufferPct}%` }} />
          {!d.complete && neededPct > 0 && <div className="bar-needed" style={{ left: `${neededPct}%` }} />}
        </div>
        <div className="muted small">
          {(fileProgress * 100).toFixed(1)}% of {formatSize(m?.size ?? d.size)}
          {!d.complete && !d.paused && ` · ${formatSpeed(d.speed)} · ${d.numSeeds} seeds`}
          {d.ready?.runtimeGuessed && !d.complete && " · runtime unknown, assumed 2 h"}
        </div>
        <div className="muted small release-name" title={d.meta?.releaseName ?? d.name}>{d.meta?.releaseName ?? d.name}</div>
        {err && <div className="error small">{err}</div>}
        {info && <div className="muted small">{info}</div>}
        <div className="dl-actions">
          <button className={ready ? "big" : "secondary"} disabled={!m} onClick={act(play)}>
            {ready ? "▶ Play" : "Play anyway"}
          </button>
          {!d.complete &&
            (d.paused ? (
              <button className="secondary" onClick={act(() => api.resumeDownload(d.hash))}>Resume</button>
            ) : (
              <button className="secondary" onClick={act(() => api.pauseDownload(d.hash))}>Pause</button>
            ))}
          <button className="link" disabled={!m?.path} onClick={act(() => api.showInFolder(d.hash))}>Show in folder</button>
          {!confirmRemove ? (
            <button className="link danger" onClick={() => setConfirmRemove(true)}>Remove…</button>
          ) : (
            <span className="confirm">
              <button className="link" onClick={act(() => api.removeDownload(d.hash, false))}>Remove, keep file</button>
              <button className="link danger" onClick={act(() => api.removeDownload(d.hash, true))}>Delete file too</button>
              <button className="link" onClick={() => setConfirmRemove(false)}>Cancel</button>
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
