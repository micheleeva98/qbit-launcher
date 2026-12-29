import { useState } from "react";
import { api, epKey, formatClock, formatSpeed } from "./api";
import { continueEntries } from "./continue";
import { t } from "./i18n";
import { canPlay, formatDuration } from "./ready";
import type { DownloadView } from "./useDownloads";
import { usePhone } from "./PhoneApp";
import { PIcon } from "./PhoneIcons";

const titleOf = (d: DownloadView) => {
  const e = d.meta?.media === "tv" ? d.episodes.find((x) => x.index === d.mainFile?.index) : undefined;
  return (d.meta?.title || d.name) + (e ? ` · ${epKey(e.season, e.episode)}` : "");
};

/** Where you stopped, and the next episode of shows you're watching. */
export function ContinueList() {
  const p = usePhone();
  const list = continueEntries(p.items).filter((e) => e.d.hash !== p.playing?.hash).slice(0, 6);
  if (!list.length) return null;
  return (
    <section>
      <h2>{t("Continue watching")}</h2>
      <div className="p-cards">
        {list.map((e) => {
          const m = e.d.meta!;
          const pct = e.pos?.len ? (e.pos.sec / e.pos.len) * 100 : 0;
          return (
            <button key={e.key} className="p-card" onClick={() => p.play(e.d.hash, e.file)}>
              <span className="p-card-art">
                {(m.backdropUrl ?? m.posterUrl) && <img src={(m.backdropUrl ?? m.posterUrl)!} alt="" loading="lazy" />}
                <span className="p-card-play"><PIcon name="play" size={18} /></span>
                {pct > 0 && <span className="p-bar over"><i style={{ width: `${pct}%` }} /></span>}
              </span>
              <b>{m.title}</b>
              <small>
                {[e.ep, e.pos ? (e.pos.len ? t("{n} min left", { n: Math.round((e.pos.len - e.pos.sec) / 60) }) : formatClock(e.pos.sec)) : t("Next episode")]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </button>
          );
        })}
      </div>
    </section>
  );
}

export default function PhoneLibrary() {
  const p = usePhone();
  if (!p.loaded) return <p className="p-muted">{t("Loading…")}</p>;
  const downloading = p.items.filter((d) => !d.complete);
  const ready = p.items.filter((d) => d.complete && !d.meta?.watchedAt);
  const watched = p.items.filter((d) => d.complete && d.meta?.watchedAt);
  const group = (title: string, list: DownloadView[]) =>
    list.length > 0 && (
      <section>
        <h2>{title}</h2>
        {list.map((d) => <Row key={d.hash} d={d} />)}
      </section>
    );
  return (
    <>
      <h1>{t("Library")}</h1>
      {!p.items.length && <p className="p-muted">{t("Your library is empty. Use Search to download something.")}</p>}
      <ContinueList />
      {group(t("Downloading"), downloading)}
      {group(t("Ready to watch"), ready)}
      {group(t("Watched"), watched)}
    </>
  );
}

export function statusText(d: DownloadView): string {
  if (d.state === "error" || d.state === "missingFiles") return t("qBittorrent error ({s})", { s: d.state });
  if (d.complete) return t("Ready to play");
  if (d.meta?.queuedAfter) return t("Queued");
  if (d.paused) return t("Paused");
  if (!d.mainFile) return t("Getting torrent info from peers…");
  if (d.ready?.ready) return t("Ready to play");
  if (d.ready?.etaSec != null) return t("ready in ~{t}", { t: formatDuration(d.ready.etaSec) });
  return t("Waiting for peers…");
}

function Row({ d }: { d: DownloadView }) {
  const p = usePhone();
  const [asking, setAsking] = useState(false);
  const pct = Math.round((d.mainFile?.progress ?? d.progress) * 100);
  const ready = d.complete || !!d.ready?.ready;
  const id = d.meta?.tmdbId;
  return (
    <div className="p-item">
      <div className="p-line">
        <button className="p-line-main" disabled={!id} onClick={() => id && p.open({ id, tv: d.meta?.media === "tv" })}>
          {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" loading="lazy" /> : <span className="p-noposter">🎬</span>}
          <span>
            <b>{titleOf(d)}</b>
            <small className={ready && !d.meta?.watchedAt ? "ok" : ""}>
              {d.complete && d.meta?.watchedAt ? (d.meta.year ?? "") : statusText(d)}
              {!d.complete && ` · ${pct}%`}
              {!d.complete && !d.paused && d.speed > 0 && ` · ${formatSpeed(d.speed)}`}
            </small>
            {!d.complete && <span className="p-bar"><i style={{ width: `${pct}%` }} /></span>}
          </span>
        </button>
        {canPlay(d) && <button className="p-icon go" aria-label={t("Play on PC")} onClick={() => p.play(d.hash)}><PIcon name="play" size={20} /></button>}
        {!d.complete && (
          <button
            className="p-icon"
            aria-label={d.paused ? t("Resume the download") : t("Pause the download")}
            onClick={() => p.run(() => (d.paused ? api.resumeDownload(d.hash) : api.pauseDownload(d.hash)))}
          >
            {/* a download arrow, so it isn't mistaken for the film's Play */}
            {d.paused ? "⬇" : <PIcon name="pause" size={18} />}
          </button>
        )}
        <button className="p-icon dim" aria-label={t("Remove")} onClick={() => setAsking(!asking)}><PIcon name="trash" size={18} /></button>
      </div>
      {asking && (
        <div className="p-ask">
          <span>{t("Remove it and delete its files from the PC?")}</span>
          <button className="p-ghost" onClick={() => setAsking(false)}>{t("Cancel")}</button>
          <button
            className="p-ghost danger"
            onClick={() => {
              setAsking(false);
              p.run(() => api.removeDownload(d.hash, true));
            }}
          >
            {t("Delete")}
          </button>
        </div>
      )}
    </div>
  );
}
