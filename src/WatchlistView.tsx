import { locale, t, tn } from "./i18n";
import { Icon, IconButton } from "./Icon";
import { useFeedbackCtx } from "./useFeedback";
import { useState } from "react";
import { formatRuntime } from "./MovieView";
import { formatSize } from "./api";
import { MIN_SEEDS, useWatchlistCtx } from "./useWatchlist";
import { useMovieMenu } from "./ContextMenu";
import { WatchedMark } from "./Posters";
import { useWatched } from "./useWatched";

type Filter = "all" | "available" | "waiting";
type Sort = "added" | "title" | "year";

export default function WatchlistView({ onOpen }: { onOpen: (id: number) => void }) {
  const w = useWatchlistCtx();
  const fb = useFeedbackCtx();
  const watched = useWatched();
  const menu = useMovieMenu();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("added");
  const [q, setQ] = useState("");
  if (!w.items.length)
    return (
      <div className="notice muted">
        {t("Your watchlist is empty. On a movie page, press “+ Watchlist” to be notified when a release matching your preferences shows up.")}
      </div>
    );

  const needle = q.trim().toLowerCase();
  const available = w.items.filter((x) => x.found).length;
  const list = w.items
    .filter((x) => (filter === "all" ? true : filter === "available" ? !!x.found : !x.found))
    .filter((x) => !needle || x.title.toLowerCase().includes(needle))
    .sort((a, b) =>
      sort === "title"
        ? a.title.localeCompare(b.title)
        : sort === "year"
          ? (b.year ?? 0) - (a.year ?? 0)
          : Number(!!b.found) - Number(!!a.found) || b.addedAt - a.addedAt,
    );

  return (
    <div className="library">
      <div className="lib-toolbar">
        <div className="chips">
          {(
            [
              ["all", t("All"), w.items.length],
              ["available", t("Available"), available],
              ["waiting", t("Waiting"), w.items.length - available],
            ] as [Filter, string, number][]
          ).map(([f, label, n]) => (
            <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
              {label} <span className="chip-count">{n}</span>
            </button>
          ))}
        </div>
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Filter by title…")} />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="added">{t("Available first, then recent")}</option>
          <option value="title">{t("Title A–Z")}</option>
          <option value="year">{t("Newest movie first")}</option>
        </select>
        <button className="secondary lib-stats" disabled={w.checking !== null} onClick={w.checkNow}>
          {w.checking !== null ? t("Checking…") : `↻ ${t("Check now")}`}
        </button>
      </div>
      <p className="muted small">
        {t("Checked every 6 hours while the app is open, with your current preferences. A movie counts as available when a matching release has at least {n} seeds.", { n: MIN_SEEDS })}
      </p>
      <div className="grid">
        {list.map((it) => (
          <div key={it.tmdbId} className={`tile ${it.found ? "hl-ok" : ""}`} onContextMenu={(e) => menu(e, { id: it.tmdbId, title: it.title, year: it.year, posterUrl: it.posterUrl })}>
            <button className={`tile-poster ${watched(it.tmdbId) ? "watched" : ""}`} onClick={() => onOpen(it.tmdbId)} title={t("Open {x}", { x: it.title })}>
              {it.posterUrl ? <img src={it.posterUrl} alt="" /> : <div className="noposter"><span><Icon name="film" size={26} /></span><small>{it.title}</small></div>}
              <span className={`tile-badge ${it.found ? "ok" : ""}`}>
                {w.checking === it.tmdbId ? t("Checking…") : it.found ? t("Available") : t("Waiting")}
              </span>
              {it.certification && <span className="tile-cert">{it.certification}</span>}
              {watched(it.tmdbId) && <WatchedMark />}
            </button>
            <div className="tile-title" title={it.title}>{it.title}</div>
            <div className="muted small">
              {[it.year, it.runtime ? formatRuntime(it.runtime) : null].filter(Boolean).join(" · ")}
            </div>
            <div className={`small ${it.found ? "ok" : "muted"}`}>
              {it.found
                ? `${formatSize(it.found.size)} · ${tn(it.found.seeds, "{n} seed", "{n} seeds")}`
                : it.lastChecked
                  ? t("Checked {d}", { d: new Date(it.lastChecked).toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" }) })
                  : t("Not checked yet")}
            </div>
            <div className="tile-actions">
              <button
                className="ghost xs seen-btn"
                title={t("Already watched: moves it to Watched and off the watchlist")}
                onClick={() => {
                  fb.markSeen({ id: it.tmdbId, title: it.title, originalTitle: "", year: it.year, posterUrl: it.posterUrl, overview: "", popularity: 0, voteCount: 0 });
                  w.remove(it.tmdbId);
                }}
              >
                <Icon name="check" size={13} /> {t("Seen")}
              </button>
              <IconButton name="x" title={t("Remove from the watchlist")} onClick={() => w.remove(it.tmdbId)} />
            </div>
          </div>
        ))}
      </div>
      {!list.length && <div className="notice muted">{t("Nothing matches.")}</div>}
    </div>
  );
}
