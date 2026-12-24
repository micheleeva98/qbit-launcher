import { DOWN, label } from "./SpeedMenu";
import { Icon } from "./Icon";
import { formatRuntime } from "./MovieView";
import { MenuItem, useContextMenu, useMovieMenu } from "./ContextMenu";
import ContinueRow from "./ContinueRow";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { epKey, formatClock, PlayPosition } from "./api";
import { BlockReason } from "./useBlocklist";
import { isStalled, useRescueCtx } from "./rescue";
import type { Prefs } from "./rank";
import { queueNextEpisode } from "./tv";
import { api, formatSize, formatSpeed } from "./api";
import { formatDuration } from "./ready";
import { DownloadView, useDownloadsCtx } from "./useDownloads";
import { Rated, useFeedbackCtx } from "./useFeedback";
import { useNav } from "./nav";
import { locale, t, tn } from "./i18n";

type Filter = "all" | "downloading" | "ready" | "watched";
type Sort = "added" | "title" | "year" | "size";

export const LibCtx = createContext<{ autoNext: boolean; prefs: Prefs | null }>({ autoNext: false, prefs: null });

/** "Show · S01E03" / "Show · Season 1" for TV, the title for movies. */
export function displayTitle(d: DownloadView) {
  const m = d.meta;
  const base = m?.title ?? d.name;
  if (m?.media !== "tv") return base;
  // name the episode Play opens next (a season pack can hold several)
  const next = d.mainFile && d.episodes?.find((e) => e.index === d.mainFile!.index);
  if (next) return `${base} · ${epKey(next.season, next.episode)}`;
  if (m.episode != null && m.season != null) return `${base} · ${epKey(m.season, m.episode)}`;
  return m.season != null ? `${base} · ${t("Season {n}", { n: m.season })}` : base;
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
  const problem = error && t("Can't read downloads from qBittorrent: {e}", { e: error });
  // one failed update doesn't take the list away
  if (problem && !items.length) return <div className="notice error">{problem}</div>;
  if (!items.length)
    return (
      <div className="library">
        <div className="notice muted">{t("Your library is empty. Search a movie and press Download & play.")}</div>
        <Ratings />
      </div>
    );

  // Anything not fully downloaded stays under Downloading (with progress,
  // Pause and Watch now), even once it's playable or you've started watching.
  const group = (d: DownloadView): Exclude<Filter, "all"> =>
    !d.complete ? "downloading" : d.meta?.watchedAt ? "watched" : "ready";
  const title = displayTitle;
  const recent = (d: DownloadView) => d.meta?.lastPlayedAt ?? d.meta?.watchedAt ?? d.meta?.addedAt ?? 0;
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
          // most recent activity first: last played, else added
          return recent(b) - recent(a);
      }
    });
  const by = (g: Exclude<Filter, "all">) => sorted.filter((d) => group(d) === g);
  const counts = { all: items.length, downloading: by("downloading").length, ready: by("ready").length, watched: by("watched").length };
  const show = (g: Exclude<Filter, "all">) => (filter === "all" || filter === g) && by(g).length > 0;
  const FILTERS: [Filter, string][] = [
    ["all", t("All")],
    ["downloading", t("Downloading")],
    ["ready", t("Ready to watch")],
    ["watched", t("Watched")],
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
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Filter by title…")} />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} title={t("Sort")}>
          <option value="added">{t("Recent first")}</option>
          <option value="title">{t("Title A–Z")}</option>
          <option value="year">{t("Newest movie first")}</option>
          <option value="size">{t("Largest first")}</option>
        </select>
      </div>
      {problem && <div className="notice-inline small error">{problem}</div>}
      <DiskMeter items={items} freeSpace={freeSpace} />
      <RescueNotes />
      {filter === "all" && !q && <ContinueRow />}
      {show("downloading") && <DownloadingQueue list={by("downloading")} highlight={highlight} />}
      {show("ready") && (
        <section>
          <h2>{t("Ready to watch")}</h2>
          <div className="grid">
            {by("ready").map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={d.hash === highlight} />
            ))}
          </div>
        </section>
      )}
      {show("watched") && (
        <section>
          <h2>{t("Watched")}</h2>
          <div className="grid">
            {by("watched").map((d) => (
              <Tile key={d.hash} d={d} deleteAfterDays={deleteAfterDays} highlight={false} />
            ))}
          </div>
        </section>
      )}
      {(filter === "all" ? sorted.length : by(filter).length) === 0 && (
        <div className="notice muted">{t("Nothing matches.")}</div>
      )}
      <Ratings />
      <details className="info-note">
        <summary className="muted small">ⓘ {t("About “Ready to play”")}</summary>
        <p className="muted small">
          {t("“Ready to play” is an estimate from your download speed and the movie's length. If VLC catches up with the download, pause it for a minute.")}
        </p>
      </details>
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
  const start = (fromStart: boolean) => run(async () => {
    const r = await api.playDownload(d.hash, undefined, fromStart);
    if (r.player === "default" && wantsLang)
      setInfo(t("Opened in your default player, which picks its own audio track. Install VLC so the launcher can choose the language."));
    else if (r.resumedAt != null) setInfo(t("Resumed at {t}. “Play from the start” is in the ⋮ menu.", { t: formatClock(r.resumedAt) }));
    // TV: remember the episode, and fetch the next one in the background.
    const m = d.meta;
    const ep = d.episodes?.find((e) => e.index === d.mainFile?.index);
    if (m?.media === "tv" && m.tmdbId && ep) {
      fb.setEpisodes({ id: m.tmdbId, title: m.title, posterUrl: m.posterUrl, year: m.year }, [epKey(ep.season, ep.episode)], true);
      if (lib.autoNext && lib.prefs) {
        queueNextEpisode(m, ep.season, ep.episode, lib.prefs, items, d.complete ? null : d.hash)
          .then((msg) => msg && setInfo(msg))
          .catch(() => {});
      }
    }
  });
  return { err, info, play: start(false), playFromStart: start(true), run };
}

/** Saved playback position of the file Play opens. */
export function positionOf(d: DownloadView): PlayPosition | null {
  const name = d.mainFile?.name;
  return (name && d.meta?.positions?.[name]) || null;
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

function Tile({ d, deleteAfterDays, highlight }: { d: DownloadView; deleteAfterDays: number; highlight: boolean }) {
  const { err, info, play, playFromStart, run } = usePlay(d);
  const title = displayTitle(d);
  const pos = positionOf(d);
  const w = d.meta?.watchedAt;
  // auto-delete counts from the last Play, and only once nothing is left to watch
  const lastPlay = d.meta?.lastPlayedAt ?? w;
  const daysLeft =
    lastPlay && d.fullyWatched && deleteAfterDays > 0 ? Math.max(0, Math.ceil((lastPlay + deleteAfterDays * 86400 - Date.now() / 1000) / 86400)) : null;
  const nav = useNav();
  const pct = Math.round((d.mainFile?.progress ?? d.progress) * 100);
  const nextEp = d.meta?.media === "tv" ? d.episodes?.find((e) => e.index === d.mainFile?.index) : undefined;
  const badge = nextEp && !d.completeAll && !w ? `${epKey(nextEp.season, nextEp.episode)} · ${pct}%` : nextEp ? t("Next: {e}", { e: epKey(nextEp.season, nextEp.episode) }) : w ? (d.meta?.keep ? t("Kept") : daysLeft != null ? (daysLeft > 0 ? t("Deleted in {n} d", { n: daysLeft }) : t("Deleted today")) : t("Watched")) : d.complete ? t("Ready") : `${t("Ready")} · ${pct}%`;
  return (
    <div className={`tile ${highlight ? "hl" : ""}`}>
      <button className="tile-poster" onClick={play} title={t("Play {x}", { x: title })}>
        {d.meta?.posterUrl ? <img src={d.meta.posterUrl} alt="" /> : <div className="noposter"><span><Icon name="film" size={26} /></span><small>{title}</small></div>}
        <span className={`tile-badge ${w ? "" : "ok"}`}>{badge}</span>
        {d.meta?.certification && <span className="tile-cert">{d.meta.certification}</span>}
        <span className="tile-play">
          <span className="tile-play-btn"><Icon name="play" size={20} /></span>
          {d.meta?.runtime ? <span className="small">{t("ends ~{t}", { t: endsAt(d.meta.runtime) })}</span> : null}
        </span>
        {!d.complete && <div className="tile-bar" style={{ width: `${pct}%` }} />}
        {d.complete && pos && pos.len > 0 && <div className="tile-bar watched-bar" style={{ width: `${(pos.sec / pos.len) * 100}%` }} />}
      </button>
      <div className="tile-title" title={title}>{title}</div>
      <div className="muted small">
        {[d.meta?.year, d.meta?.runtime ? formatRuntime(d.meta.runtime) : null].filter(Boolean).join(" · ")}
      </div>
      {/* fine subtitles need no line here: "out of sync" is in the ⋮ menu */}
      {d.sub?.state !== "ok" && <SubLine d={d} />}
      {err && <div className="error small">{err}</div>}
      {info && <div className="muted small">{info}</div>}
      <div className="tile-actions">
        {d.meta?.media === "tv" && d.meta.tmdbId && (
          <button className="ghost xs" onClick={() => nav.go({ kind: "tv", id: d.meta!.tmdbId! })}>{t("Episodes")}</button>
        )}
        {w && d.meta?.keep && <span className="muted small" title={t("Keep: never delete automatically")}>📌</span>}
        <MoreMenu d={d} run={run} playFromStart={pos ? playFromStart : null} canKeep={!!w && deleteAfterDays > 0} />
      </div>
    </div>
  );
}

export function DownloadCard({ d, highlight, compact }: { d: DownloadView; highlight: boolean; compact?: boolean }) {
  const { err, info, play, playFromStart, run } = usePlay(d);
  const nav = useNav();
  const rescue = useRescueCtx();
  const replacing = rescue.busy.includes(d.hash);
  const pos = positionOf(d);
  const m = d.mainFile;
  const title = displayTitle(d);
  const ready = d.ready?.ready ?? false;
  const failed = d.state === "error" || d.state === "missingFiles";

  let status: string;
  if (replacing) status = t("Finding another release…");
  else if (failed) status = t("qBittorrent error ({s})", { s: d.state });
  else if (d.complete) status = t("Downloaded");
  else if (d.meta?.queuedAfter) status = t("Queued: starts when the download in progress is done");
  else if (d.paused) status = t("Paused");
  else if (!m) status = t("Getting torrent info from peers…");
  else if (ready) status = t("Ready to play");
  else if (d.ready?.etaSec != null) status = t("Buffering · ready in ~{t} (estimate)", { t: formatDuration(d.ready.etaSec) });
  else status = d.numSeeds > 0 ? t("Connecting to peers…") : t("Waiting for peers…");

  const fileProgress = m ? m.progress : d.progress;
  const bufferPct = m && m.size > 0 ? Math.min(100, (m.contiguousBytes / m.size) * 100) : 0;
  const neededPct = m && d.ready && m.size > 0 ? Math.min(100, (d.ready.neededBytes / m.size) * 100) : 0;

  const menu = useMovieMenu();
  const show = useContextMenu();
  const onMenu = (e: import("react").MouseEvent) => {
    const extra: MenuItem[] = [
      { icon: "▶", label: ready || d.complete ? t("Play") : t("Play anyway"), disabled: !m, onClick: play },
      ...(pos ? [{ icon: "⏮", label: t("Play from the start"), onClick: playFromStart }] : []),
      ...(d.complete
        ? []
        : d.paused
          ? [{ icon: "⏵", label: t("Resume"), onClick: run(() => api.resumeDownload(d.hash)) }]
          : [
              { icon: "⏸", label: t("Pause"), onClick: run(() => api.pauseDownload(d.hash)) },
              { icon: "⚡", label: t("Watch now: download this first"), onClick: run(() => api.watchNow(d.hash)) },
            ]),
      { icon: "📂", label: t("Show in folder"), disabled: !d.mainFile?.path, onClick: run(() => api.showInFolder(d.hash)) },
      { icon: "📋", label: t("Copy release name"), onClick: () => navigator.clipboard?.writeText(d.meta?.releaseName || d.name).catch(() => {}) },
    ];
    const id = d.meta?.tmdbId;
    if (id) menu(e, { id, title: d.meta!.title, year: d.meta!.year, posterUrl: d.meta!.posterUrl, media: d.meta!.media === "tv" ? "tv" : undefined }, extra);
    else show(e, extra, title);
  };
  return (
    <div className={`dl ${highlight ? "hl" : ""} ${ready && !d.paused ? "is-ready" : ""} ${compact ? "dl-compact" : ""}`} onContextMenu={onMenu}>
      {d.meta?.posterUrl ? <img className="dl-poster" src={d.meta.posterUrl} alt="" /> : <div className="dl-poster noposter"><Icon name="film" size={24} /></div>}
      <div className="dl-body">
        <div className="dl-title">
          {title} {d.meta?.year && <span className="muted">({d.meta.year})</span>}
        </div>
        <div className={`dl-status ${ready && !d.paused ? "ok" : failed ? "error" : ""}`}>{status}</div>
        <div className="bar" title={t("{a}% downloaded, {b}% playable from the start", { a: (fileProgress * 100).toFixed(1), b: bufferPct.toFixed(1) })}>
          <div className="bar-total" style={{ width: `${fileProgress * 100}%` }} />
          <div className="bar-buffer" style={{ width: `${bufferPct}%` }} />
          {!d.complete && neededPct > 0 && <div className="bar-needed" style={{ left: `${neededPct}%` }} />}
        </div>
        <div className="muted small" title={t("{n} seeds", { n: d.numSeeds })}>
          {Math.round(fileProgress * 100)}%
          {!d.complete && !d.paused && d.speed > 0 && ` · ${formatSpeed(d.speed)}`}
          {!d.complete && d.dlLimit > 0 && ` (${t("max {s}", { s: label(Math.round(d.dlLimit / 1000)) })})`}
          {pos && ` · ${t("Stopped at {t}", { t: formatClock(pos.sec) })}`}
        </div>
        {isStalled(d) && !replacing && <div className="small warn-text">{t("No seeds and no progress. If it stays like this, another release is picked automatically (Settings).")}</div>}
        <SubLine d={d} />
        {err && <div className="error small">{err}</div>}
        {info && <div className="muted small">{info}</div>}
        <div className="dl-actions">
          {ready || d.complete ? (
            <button className="play-cta small-cta" disabled={!m} onClick={play}><Icon name="play" size={13} /> {t("Play")}</button>
          ) : (
            <button className="secondary sm" disabled={!m} onClick={play}>{t("Play anyway")}</button>
          )}
          {!d.complete &&
            (d.paused ? (
              <button className="ghost sm" onClick={run(() => api.resumeDownload(d.hash))}><span className="ic">⏵</span>{t("Resume")}</button>
            ) : (
              <button className="ghost sm" onClick={run(() => api.pauseDownload(d.hash))}><span className="ic">⏸</span>{t("Pause")}</button>
            ))}
          {!compact && d.meta?.media === "tv" && d.meta.tmdbId && (
            <button className="ghost sm" onClick={() => nav.go({ kind: "tv", id: d.meta!.tmdbId! })}>{t("Episodes")}</button>
          )}
          <MoreMenu d={d} run={run} playFromStart={pos ? playFromStart : null} canKeep={false} />
        </div>
      </div>
    </div>
  );
}

/** ⋮ menu: less common actions for a download. Positioned inside the window. */
export function MoreMenu({
  d,
  run,
  playFromStart,
  canKeep,
}: {
  d: DownloadView;
  run: (f: () => Promise<unknown>) => () => void;
  playFromStart: (() => void) | null;
  canKeep: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<"main" | "bad" | "remove" | "speed">("main");
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const rescue = useRescueCtx();
  const { nextSubtitle } = useDownloadsCtx();
  const close = () => {
    setOpen(false);
    setPage("main");
    setPos(null);
  };
  // Place it below the button (above if there's no room), clamped to the window.
  const place = () => {
    if (!btn.current || !menu.current) return;
    const b = btn.current.getBoundingClientRect();
    const m = menu.current.getBoundingClientRect();
    const pad = 8;
    const left = Math.min(Math.max(pad, b.right - m.width), window.innerWidth - m.width - pad);
    const below = b.bottom + 4;
    const top = below + m.height > window.innerHeight - pad ? Math.max(pad, b.top - 4 - m.height) : below;
    setPos({ left, top });
  };
  useEffect(() => {
    if (!open) return;
    const out = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("mousedown", out);
    document.addEventListener("keydown", esc);
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("mousedown", out);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    if (open) place();
  }, [open, page]);
  const act = (f: () => void) => () => {
    close();
    f();
  };
  const REASONS: [BlockReason, string][] = [
    ["fake", t("Fake or wrong movie")],
    ["quality", t("Bad video or audio quality")],
    ["sync", t("Audio out of sync")],
    ["other", t("Other problem")],
  ];
  const size = formatSize(d.mainFile?.size ?? d.size);
  const limit = Math.round((d.dlLimit ?? 0) / 1000);
  return (
    <div className="more" ref={ref}>
      <button ref={btn} className="ghost xs more-btn" title={t("More actions")} onClick={() => (open ? close() : setOpen(true))}>⋮</button>
      {open && (
        <div ref={menu} className="more-menu" style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}>
          {page === "main" && (
            <>
              <div className="more-head small muted" title={d.meta?.releaseName ?? d.name}>
                <span className="release-name">{d.meta?.releaseName || d.name}</span>
                <span>{size}</span>
              </div>
              {playFromStart && <button onClick={act(playFromStart)}>⏮ {t("Play from the start")}</button>}
              {!d.complete && (
                <button onClick={act(run(() => api.watchNow(d.hash)))} title={t("Pause the other downloads until this one is done")}>
                  ⚡ {t("Watch now: download this first")}
                </button>
              )}
              {!d.completeAll && (
                <button onClick={() => setPage("speed")}>
                  <Icon name="speed" size={15} /> {limit ? t("Speed limit: {s}", { s: label(limit) }) : t("Limit download speed…")}
                </button>
              )}
              {d.sub?.state === "ok" && (
                <button title={d.sub.info} onClick={act(() => nextSubtitle(d.hash))}>↻ {t("Out of sync? Next subtitle")}</button>
              )}
              <button disabled={!d.mainFile?.path} onClick={act(run(() => api.showInFolder(d.hash)))}>📂 {t("Show in folder")}</button>
              {canKeep && (
                <button onClick={act(run(() => api.setKeep(d.hash, !d.meta?.keep)))}>
                  📌 {d.meta?.keep ? t("Unkeep (delete automatically again)") : t("Keep: never delete automatically")}
                </button>
              )}
              <button onClick={act(() => navigator.clipboard?.writeText(d.meta?.releaseName || d.name).catch(() => {}))}>📋 {t("Copy release name")}</button>
              <div className="more-sep" />
              <button className="danger-text" onClick={() => setPage("bad")}>{t("Bad release: block and replace…")}</button>
              <button className="danger-text" onClick={() => setPage("remove")}>🗑 {t("Remove…")}</button>
            </>
          )}
          {page === "speed" && (
            <>
              <div className="more-head small muted">{t("Max speed for this download. The global limit still applies.")}</div>
              {(DOWN.includes(limit) ? DOWN : [...DOWN, limit]).map((kbs) => (
                <button key={kbs} aria-pressed={kbs === limit} onClick={act(run(() => api.setDownloadLimit(d.hash, kbs * 1000)))}>
                  <span className="menu-tick">{kbs === limit && <Icon name="check" size={14} />}</span>
                  {label(kbs)}
                </button>
              ))}
              <button className="muted" onClick={() => setPage("main")}>← {t("Back")}</button>
            </>
          )}
          {page === "bad" && (
            <>
              <div className="more-head small muted">{t("What's wrong? The release is never picked again, and the next-best one replaces it.")}</div>
              {REASONS.map(([r, label]) => (
                <button key={r} onClick={act(() => rescue.replace(d, r))}>{label}</button>
              ))}
              <button className="muted" onClick={() => setPage("main")}>← {t("Back")}</button>
            </>
          )}
          {page === "remove" && (
            <>
              <div className="more-head small muted">{t("Remove from the library?")}</div>
              <button className="danger-text" onClick={act(run(() => api.removeDownload(d.hash, true)))}>🗑 {t("Delete the video file ({s})", { s: size })}</button>
              <button onClick={act(run(() => api.removeDownload(d.hash, false)))}>{t("Remove, keep the file")}</button>
              <button className="muted" onClick={() => setPage("main")}>← {t("Back")}</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Downloads in progress, in qBittorrent's queue order; drag the handle to reorder.
 * Pointer events, not HTML drag and drop: the window's own file drop handling
 * on Windows swallows HTML drag events, so the old version never moved. */
function DownloadingQueue({ list, highlight }: { list: DownloadView[]; highlight: string | null }) {
  const [order, setOrder] = useState<string[] | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [hint, setHint] = useState<"off" | string | null>(null);
  const rows = useRef(new Map<string, HTMLDivElement>());
  const queued = list.some((d) => d.queuePos > 0);
  const byQueue = [...list].sort((a, b) => (queued ? (a.queuePos > 0 ? a.queuePos : 1e9) - (b.queuePos > 0 ? b.queuePos : 1e9) : 0));
  const shown = order ? (order.map((h) => byQueue.find((d) => d.hash === h)).filter(Boolean) as DownloadView[]).concat(byQueue.filter((d) => !order.includes(d.hash))) : byQueue;
  const orderRef = useRef<string[] | null>(null);
  orderRef.current = order;
  // qBittorrent's order caught up: drop the local one
  useEffect(() => {
    if (!dragging && order && queued && byQueue.map((d) => d.hash).join() === order.filter((h) => byQueue.some((d) => d.hash === h)).join()) setOrder(null);
  }, [list]);
  // press anywhere on a card (not on its buttons) or the handle, then move 6 px
  const press = useRef<{ hash: string; y: number } | null>(null);
  const down = (e: React.PointerEvent, hash: string) => {
    if (e.button !== 0 || shown.length < 2) return;
    if ((e.target as HTMLElement).closest("button, a, input, select, .more-menu")) return;
    press.current = { hash, y: e.clientY };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: React.PointerEvent) => {
    if (!dragging) {
      const pr = press.current;
      if (!pr || Math.abs(e.clientY - pr.y) < 6) return;
      setDragging(pr.hash);
      setOrder(shown.map((d) => d.hash));
      return;
    }
    // new place: after every other row whose middle is above the pointer
    const others = shown.map((d) => d.hash).filter((h) => h !== dragging);
    const at = others.filter((h) => {
      const r = rows.current.get(h)?.getBoundingClientRect();
      return r && r.top + r.height / 2 < e.clientY;
    }).length;
    const next = [...others];
    next.splice(at, 0, dragging);
    if (next.join() !== (orderRef.current ?? []).join()) setOrder(next);
  };
  const up = async () => {
    press.current = null;
    if (!dragging) return;
    const was = byQueue.map((d) => d.hash).join();
    setDragging(null);
    const final = orderRef.current;
    if (!final || final.join() === was) return;
    try {
      const ok = await api.queueOrder(final);
      setHint(ok ? null : "off");
    } catch (e) {
      setHint(String(e));
    }
  };
  const turnOn = async () => {
    try {
      await api.enableQueueing();
      const final = orderRef.current;
      if (final) await api.queueOrder(final);
      setHint(null);
    } catch (e) {
      setHint(String(e));
    }
  };
  return (
    <section>
      <h2>
        {t("Downloading")}
        {shown.length > 1 && <span className="muted small"> · {t("drag to change the order")}</span>}
      </h2>
      {hint === "off" ? (
        <div className="notice-inline small">
          {t("qBittorrent downloads everything at once, so the order changes nothing. Turn on its queue to download in this order (it then runs 3 downloads at a time, yours included).")}{" "}
          <button className="secondary xs" onClick={turnOn}>{t("Turn on the queue")}</button>{" "}
          <button className="ghost xs" onClick={() => setHint(null)}>{t("Not now")}</button>
        </div>
      ) : hint ? (
        <div className="small error">{hint}</div>
      ) : null}
      {shown.map((d) => (
        <div
          key={d.hash}
          ref={(el) => {
            if (el) rows.current.set(d.hash, el);
            else rows.current.delete(d.hash);
          }}
          className={`drag-row ${dragging === d.hash ? "dragging" : ""} ${shown.length > 1 ? "can-drag" : ""}`}
          onPointerDown={(e) => down(e, d.hash)}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
        >
          {shown.length > 1 && (
            <span className="drag-handle" title={t("Drag to change the order")}>
              ⠿
            </span>
          )}
          <DownloadCard d={d} highlight={d.hash === highlight} />
        </div>
      ))}
    </section>
  );
}

/** Library size vs free space, and what cleanup can free. */
function DiskMeter({ items, freeSpace }: { items: DownloadView[]; freeSpace: number | null }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  // the selected files of each download (a season pack: every wanted episode, not only the next one)
  const lib = items.reduce((s, d) => s + d.size, 0);
  // watched to the end (TV: every episode), not kept, not playing half way
  const done = items.filter((d) => d.fullyWatched && !d.meta?.keep);
  const doneSize = done.reduce((s, d) => s + d.size, 0);
  if (freeSpace == null && !lib) return null;
  const total = lib + (freeSpace ?? 0);
  const pct = (x: number) => `${total > 0 ? (x / total) * 100 : 0}%`;
  async function clean() {
    setBusy(true);
    for (const d of done) await api.removeDownload(d.hash, true).catch(() => {});
    setBusy(false);
    setConfirm(false);
  }
  return (
    <div className={`disk ${freeSpace != null && freeSpace < 10e9 ? "low" : ""}`}>
      <div className="disk-bar" title={t("Library and free space on qBittorrent's download drive")}>
        <span className="disk-lib" style={{ width: pct(lib - doneSize) }} />
        <span className="disk-done" style={{ width: pct(doneSize) }} />
      </div>
      <div className="small disk-legend">
        <span><i className="dot lib" /> {t("Library {s}", { s: formatSize(lib - doneSize) })}</span>
        {doneSize > 0 && <span><i className="dot done" /> {t("Watched, can go {s}", { s: formatSize(doneSize) })}</span>}
        {freeSpace != null && <span><i className="dot free" /> {t("Free {s}", { s: formatSize(freeSpace) })}</span>}
        {done.length > 0 &&
          (!confirm ? (
            <button className="ghost xs" onClick={() => setConfirm(true)}>🧹 {t("Free up {s}", { s: formatSize(doneSize) })}</button>
          ) : (
            <span className="confirm">
              {tn(done.length, "Delete {n} watched download?", "Delete {n} watched downloads?")}{" "}
              <button className="danger-solid xs" disabled={busy} onClick={clean}>{busy ? "…" : t("Delete files")}</button>
              <button className="ghost xs" onClick={() => setConfirm(false)}>{t("Cancel")}</button>
            </span>
          ))}
      </div>
      {confirm && (
        <ul className="small free-up-list">
          {done.map((d) => (
            <li key={d.hash}>
              {displayTitle(d)} <span className="muted">· {formatSize(d.size)}</span>
            </li>
          ))}
        </ul>
      )}
      {freeSpace != null && freeSpace < 10e9 && (
        <div className="warn">{t("Low disk space: {s} free on qBittorrent's download drive.", { s: formatSize(freeSpace) })}</div>
      )}
    </div>
  );
}

function RescueNotes() {
  const { notes, dismiss } = useRescueCtx();
  if (!notes.length) return null;
  return (
    <div className="rescue-notes">
      {notes.map((n) => (
        <div key={n.hash + n.at} className="notice-inline small">
          <b>{n.title}</b>: {n.text} <button className="ghost xs" onClick={() => dismiss(n.hash)}>✕</button>
        </div>
      ))}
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
      {m.runtime ? `${formatRuntime(m.runtime)} · ${t("ends ~{t}", { t: endsAt(m.runtime) })}` : ""}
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
    [t("Liked 👍 (more like this)"), unseen(d.liked)],
    [t("Not interested"), unseen(d.disliked)],
  ];
  if (!groups.some(([, l]) => l.length)) return null;
  return (
    <section>
      <button className="link ratings-toggle" onClick={() => setOpen(!open)}>
        {open ? "▾" : "▸"} {t("Suggestions you rated ({a} liked, {b} not interested)", { a: groups[0][1].length, b: groups[1][1].length })}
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
                  <span className="muted small">{new Date(r.at).toLocaleDateString(locale())}</span>
                  <button className="ghost xs" onClick={() => fb.undo(r.id)}>{t("Undo")}</button>
                </div>
              ))}
            </div>
          ))}
    </section>
  );
}
