import { formatRuntime } from "./MovieView";
import { useState } from "react";
import { api, formatSize, formatSpeed } from "./api";
import { formatDuration } from "./ready";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { Rated, useFeedbackCtx } from "./useFeedback";
import { useNav } from "./nav";

export default function LibraryView({ highlight, deleteAfterDays }: { highlight: string | null; deleteAfterDays: number }) {
  const { items, error, freeSpace } = useDownloadsCtx();
  if (error) return <div className="notice error">Can't read downloads from qBittorrent: {error}</div>;
  if (!items.length)
    return (
      <div className="library">
        <div className="notice muted">Your library is empty. Search a movie and press Download &amp; play.</div>
        <Ratings />
      </div>
    );

  const playable = (d: DownloadView) => d.complete || !!d.ready?.ready;
  const downloading = items.filter((d) => !playable(d) && !d.meta?.watchedAt);
  const ready = items.filter((d) => playable(d) && !d.meta?.watchedAt);
  const watched = items
    .filter((d) => d.meta?.watchedAt)
    .sort((a, b) => (b.meta?.watchedAt ?? 0) - (a.meta?.watchedAt ?? 0));

  return (
    <div className="library">
      {freeSpace != null && freeSpace < 10e9 && (
        <div className="warn">Low disk space: {formatSize(freeSpace)} free on qBittorrent's download drive.</div>
      )}
      {downloading.length > 0 && (
        <section>
          <h2>Downloading</h2>
          {downloading.map((d) => (
            <DownloadCard key={d.hash} d={d} highlight={d.hash === highlight} />
          ))}
        </section>
      )}
      {ready.length > 0 && (
        <section>
          <h2>Ready to watch</h2>
          <div className="grid">
            {ready.map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={d.hash === highlight} />
            ))}
          </div>
        </section>
      )}
      {watched.length > 0 && (
        <section>
          <h2>Continue watching</h2>
          <div className="grid">
            {watched.map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={false} />
            ))}
          </div>
        </section>
      )}
      <Ratings />
      <p className="muted small">
        “Ready to play” is an estimate from your download speed and the movie's length. If VLC catches up with the download,
        pause it for a minute.
      </p>
    </div>
  );
}

function usePlay(d: DownloadView) {
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const wantsLang = (d.meta?.audioLanguage ?? "any") !== "any" || (d.meta?.subtitleLanguage ?? "none") !== "none";
  const run = (f: () => Promise<unknown>) => () => {
    setErr(null);
    setInfo(null);
    f().catch((e) => setErr(String(e)));
  };
  const play = run(async () => {
    const r = await api.playDownload(d.hash);
    if (r.player === "default" && wantsLang)
      setInfo("Opened in your default player, which picks its own audio track. Install VLC so the launcher can choose the language.");
  });
  return { err, info, play, run };
}

function SubLine({ d }: { d: DownloadView }) {
  const { retrySubtitle } = useDownloadsCtx();
  const lang = d.meta?.subtitleLanguage;
  if (!lang || lang === "none" || !d.sub) return null;
  if (d.sub.state === "fetching") return <div className="muted small">Getting subtitles…</div>;
  if (d.sub.state === "ok") return <div className="muted small">✓ {d.sub.info}</div>;
  return (
    <div className="small error">
      Subtitles: {d.sub.error} <button className="link small" onClick={() => retrySubtitle(d.hash)}>retry</button>
    </div>
  );
}

function RemoveLinks({ d, run }: { d: DownloadView; run: (f: () => Promise<unknown>) => () => void }) {
  const [confirm, setConfirm] = useState(false);
  return !confirm ? (
    <button className="link danger small" onClick={() => setConfirm(true)}>Remove…</button>
  ) : (
    <span className="confirm small">
      <button className="link" onClick={run(() => api.removeDownload(d.hash, false))}>Keep file</button>
      <button className="link danger" onClick={run(() => api.removeDownload(d.hash, true))}>Delete file</button>
      <button className="link" onClick={() => setConfirm(false)}>Cancel</button>
    </span>
  );
}

function Tile({ d, deleteAfterDays, highlight }: { d: DownloadView; deleteAfterDays: number; highlight: boolean }) {
  const { err, info, play, run } = usePlay(d);
  const title = d.meta?.title ?? d.name;
  const w = d.meta?.watchedAt;
  const daysLeft = w && deleteAfterDays > 0 ? Math.max(0, Math.ceil((w + deleteAfterDays * 86400 - Date.now() / 1000) / 86400)) : null;
  return (
    <div className={`tile ${highlight ? "hl" : ""}`}>
      <button className="tile-poster" onClick={play} title={`Play ${title}`}>
        {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" /> : <div className="noposter">🎬</div>}
        <span className="tile-play">▶</span>
        {!d.complete && <div className="tile-bar" style={{ width: `${(d.mainFile?.progress ?? d.progress) * 100}%` }} />}
      </button>
      <div className="tile-title" title={title}>
        {title} {d.meta?.year && <span className="muted">({d.meta.year})</span>}
      </div>
      <div className="muted small">
        {d.complete ? formatSize(d.mainFile?.size ?? d.size) : `Downloading ${((d.mainFile?.progress ?? d.progress) * 100).toFixed(0)}%`}
        {w && (d.meta?.keep ? " · kept" : daysLeft != null ? ` · deleted in ${daysLeft} d` : "")}
      </div>
      <MetaLine d={d} />
      <SubLine d={d} />
      {err && <div className="error small">{err}</div>}
      {info && <div className="muted small">{info}</div>}
      <div className="tile-actions">
        <button className="link small" disabled={!d.mainFile?.path} onClick={run(() => api.showInFolder(d.hash))}>Folder</button>
        {w && deleteAfterDays > 0 && (
          <button className="link small" onClick={run(() => api.setKeep(d.hash, !d.meta?.keep))}>{d.meta?.keep ? "Unkeep" : "Keep"}</button>
        )}
        <RemoveLinks d={d} run={run} />
      </div>
    </div>
  );
}

function DownloadCard({ d, highlight }: { d: DownloadView; highlight: boolean }) {
  const { err, info, play, run } = usePlay(d);
  const m = d.mainFile;
  const title = d.meta?.title ?? d.name;
  const ready = d.ready?.ready ?? false;
  const failed = d.state === "error" || d.state === "missingFiles";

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
        <SubLine d={d} />
        {err && <div className="error small">{err}</div>}
        {info && <div className="muted small">{info}</div>}
        <div className="dl-actions">
          <button className={ready ? "big" : "secondary"} disabled={!m} onClick={play}>
            {ready ? "▶ Play" : "Play anyway"}
          </button>
          {d.meta?.runtime ? <span className="muted small">ends ~{endsAt(d.meta.runtime)}</span> : null}
          {!d.complete &&
            (d.paused ? (
              <button className="secondary" onClick={run(() => api.resumeDownload(d.hash))}>Resume</button>
            ) : (
              <button className="secondary" onClick={run(() => api.pauseDownload(d.hash))}>Pause</button>
            ))}
          <button className="link" disabled={!m?.path} onClick={run(() => api.showInFolder(d.hash))}>Show in folder</button>
          <RemoveLinks d={d} run={run} />
        </div>
      </div>
    </div>
  );
}

/** Local clock time when a movie started now would end, e.g. "21:47". */
export function endsAt(runtimeMin: number) {
  return new Date(Date.now() + runtimeMin * 60_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

function MetaLine({ d }: { d: DownloadView }) {
  const m = d.meta;
  if (!m?.runtime && !m?.certification) return null;
  return (
    <div className="muted small">
      {m.certification && <span className="rating">{m.certification}</span>}
      {m.runtime ? `${formatRuntime(m.runtime)} · ends ~${endsAt(m.runtime)}` : ""}
    </div>
  );
}

/** Movies marked from suggestions: watched elsewhere, liked, not interested. Undoable. */
function Ratings() {
  const fb = useFeedbackCtx();
  const nav = useNav();
  const [open, setOpen] = useState(false);
  const d = fb.data;
  if (!d || !(d.seen.length + d.liked.length + d.disliked.length)) return null;
  const groups: [string, Rated[]][] = [
    ["Watched elsewhere", d.seen],
    ["Liked 👍", d.liked.filter((l) => !d.seen.some((s) => s.id === l.id))],
    ["Not interested", d.disliked],
  ];
  return (
    <section>
      <button className="link ratings-toggle" onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} Your ratings ({d.seen.length} watched elsewhere, {d.liked.length} liked, {d.disliked.length} not interested)
      </button>
      {open &&
        groups
          .filter(([, l]) => l.length)
          .map(([name, list]) => (
            <div key={name} className="ratings">
              <h3>{name}</h3>
              {[...list].sort((a, b) => b.at - a.at).map((r) => (
                <div key={r.id} className="rating-row">
                  <button className="link" onClick={() => nav.go({ kind: "id", id: r.id })}>
                    {r.title}
                    {r.year ? ` (${r.year})` : ""}
                  </button>
                  <span className="muted small">{new Date(r.at).toLocaleDateString()}</span>
                  <button className="link small" onClick={() => fb.undo(r.id)}>Undo</button>
                </div>
              ))}
            </div>
          ))}
    </section>
  );
}
