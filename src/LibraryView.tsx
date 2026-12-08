import { formatRuntime } from "./MovieView";
import { createContext, useContext, useState } from "react";
import { epKey } from "./api";
import type { Prefs } from "./rank";
import { queueNextEpisode } from "./tv";
import { api, formatSize, formatSpeed } from "./api";
import { formatDuration } from "./ready";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { Rated, useFeedbackCtx } from "./useFeedback";
import { useNav } from "./nav";
import { t } from "./i18n";

type Filter = "all" | "downloading" | "ready" | "watched";
type Sort = "added" | "title" | "year" | "size";

export const LibCtx = createContext<{ autoNext: boolean; prefs: Prefs | null }>({ autoNext: false, prefs: null });

/** "Show · S01E03" / "Show · Season 1" for TV, the title for movies. */
export function displayTitle(d: DownloadView) {
  const m = d.meta;
  const base = m?.title ?? d.name;
  if (m?.media !== "tv") return base;
  if (m.episode != null && m.season != null) return `${base} · ${epKey(m.season, m.episode)}`;
  // season pack: name the episode Play will open next
  const next = d.mainFile && d.episodes?.find((e) => e.index === d.mainFile!.index);
  if (next) return `${base} · ${epKey(next.season, next.episode)}`;
  return m.season != null ? `${base} · Season ${m.season}` : base;
}

export default function LibraryView({
  highlight,
  deleteAfterDays,
  autoNext,
  prefs,
}: {
  highlight: string | null;
  deleteAfterDays: number;
  autoNext: boolean;
  prefs: Prefs;
}) {
  return (
    <LibCtx.Provider value={{ autoNext, prefs }}>
      <Library highlight={highlight} deleteAfterDays={deleteAfterDays} />
    </LibCtx.Provider>
  );
}

function Library({ highlight, deleteAfterDays }: { highlight: string | null; deleteAfterDays: number }) {
  const { items, error, freeSpace } = useDownloadsCtx();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("added");
  const [q, setQ] = useState("");
  if (error) return <div className="notice error">Can't read downloads from qBittorrent: {error}</div>;
  if (!items.length)
    return (
      <div className="library">
        <div className="notice muted">Your library is empty. Search a movie and press Download &amp; play.</div>
        <Ratings />
      </div>
    );

  const playable = (d: DownloadView) => d.complete || !!d.ready?.ready;
  const group = (d: DownloadView): Exclude<Filter, "all"> =>
    d.meta?.watchedAt ? "watched" : playable(d) ? "ready" : "downloading";
  const title = displayTitle;
  const needle = q.trim().toLowerCase();
  const sorted = items
    .filter((d) => !needle || title(d).toLowerCase().includes(needle) || (d.meta?.releaseName ?? "").toLowerCase().includes(needle))
    .sort((a, b) => {
      switch (sort) {
        case "title":
          return title(a).localeCompare(title(b));
        case "year":
          return (b.meta?.year ?? 0) - (a.meta?.year ?? 0);
        case "size":
          return (b.mainFile?.size ?? b.size) - (a.mainFile?.size ?? a.size);
        default:
          // most recent activity first: watched time, else added time
          return (b.meta?.watchedAt ?? b.meta?.addedAt ?? 0) - (a.meta?.watchedAt ?? a.meta?.addedAt ?? 0);
      }
    });
  const by = (g: Exclude<Filter, "all">) => sorted.filter((d) => group(d) === g);
  const counts = { all: items.length, downloading: by("downloading").length, ready: by("ready").length, watched: by("watched").length };
  const totalSize = items.reduce((s, d) => s + (d.mainFile?.size ?? d.size), 0);
  const show = (g: Exclude<Filter, "all">) => (filter === "all" || filter === g) && by(g).length > 0;
  const FILTERS: [Filter, string][] = [
    ["all", "All"],
    ["downloading", "Downloading"],
    ["ready", "Ready to watch"],
    ["watched", "Watched"],
  ];

  return (
    <div className="library">
      <div className="lib-toolbar">
        <div className="chips">
          {FILTERS.map(([f, label]) => (
            <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
              {label} <span className="chip-count">{counts[f]}</span>
            </button>
          ))}
        </div>
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by title…" />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} title="Sort">
          <option value="added">Recent first</option>
          <option value="title">Title A–Z</option>
          <option value="year">Newest movie first</option>
          <option value="size">Largest first</option>
        </select>
        <span className="muted small lib-stats">
          {formatSize(totalSize)} in library{freeSpace != null ? ` · ${formatSize(freeSpace)} free` : ""}
        </span>
      </div>
      {freeSpace != null && freeSpace < 10e9 && (
        <div className="warn">Low disk space: {formatSize(freeSpace)} free on qBittorrent's download drive.</div>
      )}
      {show("downloading") && (
        <section>
          <h2>Downloading</h2>
          {by("downloading").map((d) => (
            <DownloadCard key={d.hash} d={d} highlight={d.hash === highlight} />
          ))}
        </section>
      )}
      {show("ready") && (
        <section>
          <h2>Ready to watch</h2>
          <div className="grid">
            {by("ready").map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={d.hash === highlight} />
            ))}
          </div>
        </section>
      )}
      {show("watched") && (
        <section>
          <h2>Watched</h2>
          <div className="grid">
            {by("watched").map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={false} />
            ))}
          </div>
        </section>
      )}
      {(filter === "all" ? sorted.length : by(filter).length) === 0 && (
        <div className="notice muted">Nothing matches.</div>
      )}
      <Ratings />
      <p className="muted small">
        “Ready to play” is an estimate from your download speed and the movie's length. If VLC catches up with the download,
        pause it for a minute.
      </p>
    </div>
  );
}

export function usePlay(d: DownloadView) {
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const wantsLang = (d.meta?.audioLanguage ?? "any") !== "any" || (d.meta?.subtitleLanguage ?? "none") !== "none";
  const run = (f: () => Promise<unknown>) => () => {
    setErr(null);
    setInfo(null);
    f().catch((e) => setErr(String(e)));
  };
  const lib = useContext(LibCtx);
  const fb = useFeedbackCtx();
  const { items } = useDownloadsCtx();
  const play = run(async () => {
    const r = await api.playDownload(d.hash);
    if (r.player === "default" && wantsLang)
      setInfo("Opened in your default player, which picks its own audio track. Install VLC so the launcher can choose the language.");
    // TV: remember the episode, and fetch the next one in the background.
    const m = d.meta;
    const ep = d.episodes?.find((e) => e.index === d.mainFile?.index);
    if (m?.media === "tv" && m.tmdbId && ep) {
      fb.setEpisodes({ id: m.tmdbId, title: m.title, posterUrl: m.posterUrl, year: m.year }, [epKey(ep.season, ep.episode)], true);
      if (lib.autoNext && lib.prefs && m.episode != null) {
        queueNextEpisode(m, ep.season, ep.episode, lib.prefs, items)
          .then((msg) => msg && setInfo(msg))
          .catch(() => {});
      }
    }
  });
  return { err, info, play, run };
}

function SubLine({ d }: { d: DownloadView }) {
  const { retrySubtitle, nextSubtitle } = useDownloadsCtx();
  const lang = d.meta?.subtitleLanguage;
  if (!lang || lang === "none" || !d.sub) return null;
  if (d.sub.state === "fetching") return <div className="muted small">{t("Getting subtitles…")}</div>;
  if (d.sub.state === "ok")
    return (
      <div className="muted small sub-line">
        ✓ {d.sub.info}{" "}
        <button className="ghost xs" title={t("Subtitles out of sync? Download the next-best match and reload VLC at the same point")} onClick={() => nextSubtitle(d.hash)}>
          <span className="ic">↻</span>
          {t("Out of sync? Next subtitle")}
        </button>
      </div>
    );
  return (
    <div className="small error">
      {t("Subtitles:")} {d.sub.error}{" "}
      <button className="ghost xs" onClick={() => retrySubtitle(d.hash)}>{t("Retry")}</button>
    </div>
  );
}

function RemoveLinks({ d, run, size = "sm" }: { d: DownloadView; run: (f: () => Promise<unknown>) => () => void; size?: "sm" | "xs" }) {
  const [confirm, setConfirm] = useState(false);
  return !confirm ? (
    <button className={`ghost danger ${size}`} title={t("Remove from the library")} onClick={() => setConfirm(true)}>
      <span className="ic">🗑</span>
      {size === "sm" && t("Remove")}
    </button>
  ) : (
    <span className="confirm small">
      <span className="confirm-q">{t("Remove?")}</span>
      <button className={`ghost ${size}`} title={t("Remove from the library, keep the video file")} onClick={run(() => api.removeDownload(d.hash, false))}>
        {t("Keep file")}
      </button>
      <button className={`danger-solid ${size}`} onClick={run(() => api.removeDownload(d.hash, true))}>
        <span className="ic">🗑</span>
        {t("Delete file")}
      </button>
      <button className={`ghost ${size}`} onClick={() => setConfirm(false)}>{t("Cancel")}</button>
    </span>
  );
}

function Tile({ d, deleteAfterDays, highlight }: { d: DownloadView; deleteAfterDays: number; highlight: boolean }) {
  const { err, info, play, run } = usePlay(d);
  const title = displayTitle(d);
  const w = d.meta?.watchedAt;
  const daysLeft = w && deleteAfterDays > 0 ? Math.max(0, Math.ceil((w + deleteAfterDays * 86400 - Date.now() / 1000) / 86400)) : null;
  const nav = useNav();
  const pct = Math.round((d.mainFile?.progress ?? d.progress) * 100);
  const nextEp = d.meta?.media === "tv" ? d.episodes?.find((e) => e.index === d.mainFile?.index) : undefined;
  const badge = nextEp && !d.completeAll && !w ? `${epKey(nextEp.season, nextEp.episode)} · ${pct}%` : nextEp ? `Next: ${epKey(nextEp.season, nextEp.episode)}` : w ? (d.meta?.keep ? "Kept" : daysLeft != null ? `Deleted in ${daysLeft} d` : "Watched") : d.complete ? "Ready" : `Ready · ${pct}%`;
  return (
    <div className={`tile ${highlight ? "hl" : ""}`}>
      <button className="tile-poster" onClick={play} title={`Play ${title}`}>
        {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" /> : <div className="noposter"><span>🎬</span><small>{title}</small></div>}
        <span className={`tile-badge ${w ? "" : "ok"}`}>{badge}</span>
        {d.meta?.certification && <span className="tile-cert">{d.meta.certification}</span>}
        <span className="tile-play">
          <span className="tile-play-btn">▶</span>
          {d.meta?.runtime ? <span className="small">ends ~{endsAt(d.meta.runtime)}</span> : null}
        </span>
        {!d.complete && <div className="tile-bar" style={{ width: `${pct}%` }} />}
      </button>
      <div className="tile-title" title={title}>{title}</div>
      <div className="muted small">
        {[d.meta?.year, d.meta?.runtime ? formatRuntime(d.meta.runtime) : null, formatSize(d.mainFile?.size ?? d.size)].filter(Boolean).join(" · ")}
      </div>
      <SubLine d={d} />
      {err && <div className="error small">{err}</div>}
      {info && <div className="muted small">{info}</div>}
      <div className="tile-actions">
        <button className="ghost xs" title={t("Show in folder")} disabled={!d.mainFile?.path} onClick={run(() => api.showInFolder(d.hash))}>
          <span className="ic">📂</span>
        </button>
        {d.meta?.media === "tv" && d.meta.tmdbId && (
          <button className="ghost xs" onClick={() => nav.go({ kind: "tv", id: d.meta!.tmdbId! })}>{t("Episodes")}</button>
        )}
        {w && deleteAfterDays > 0 && (
          <button className={`ghost xs ${d.meta?.keep ? "on" : ""}`} title={t("Keep: never delete automatically")} onClick={run(() => api.setKeep(d.hash, !d.meta?.keep))}>
            <span className="ic">📌</span>
            {d.meta?.keep ? t("Unkeep") : t("Keep")}
          </button>
        )}
        <RemoveLinks d={d} run={run} size="xs" />
      </div>
    </div>
  );
}

export function DownloadCard({ d, highlight, compact }: { d: DownloadView; highlight: boolean; compact?: boolean }) {
  const { err, info, play, run } = usePlay(d);
  const nav = useNav();
  const m = d.mainFile;
  const title = displayTitle(d);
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
    <div className={`dl ${highlight ? "hl" : ""} ${ready ? "is-ready" : ""} ${compact ? "dl-compact" : ""}`}>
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
          {ready || d.complete ? (
            <button className="play-cta small-cta" disabled={!m} onClick={play}>▶ Play</button>
          ) : (
            <button className="secondary" disabled={!m} onClick={play}>Play anyway</button>
          )}
          {d.meta?.runtime ? <span className="muted small">ends ~{endsAt(d.meta.runtime)}</span> : null}
          {!d.complete &&
            (d.paused ? (
              <button className="ghost sm" onClick={run(() => api.resumeDownload(d.hash))}><span className="ic">⏵</span>{t("Resume")}</button>
            ) : (
              <button className="ghost sm" onClick={run(() => api.pauseDownload(d.hash))}><span className="ic">⏸</span>{t("Pause")}</button>
            ))}
          <button className="ghost sm" disabled={!m?.path} onClick={run(() => api.showInFolder(d.hash))}>
            <span className="ic">📂</span>
            {t("Show in folder")}
          </button>
          {!compact && d.meta?.media === "tv" && d.meta.tmdbId && (
            <button className="ghost sm" onClick={() => nav.go({ kind: "tv", id: d.meta!.tmdbId! })}>{t("Episodes")}</button>
          )}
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

export function MetaLine({ d }: { d: DownloadView }) {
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
  if (!d) return null;
  // Seen movies live in the Watched tab; here: ratings of movies you haven't watched.
  const unseen = (l: Rated[]) => l.filter((x) => !d.seen.some((s) => s.id === x.id));
  const groups: [string, Rated[]][] = [
    ["Liked 👍 (more like this)", unseen(d.liked)],
    ["Not interested", unseen(d.disliked)],
  ];
  if (!groups.some(([, l]) => l.length)) return null;
  return (
    <section>
      <button className="link ratings-toggle" onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} Suggestions you rated ({groups[0][1].length} liked, {groups[1][1].length} not interested)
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
