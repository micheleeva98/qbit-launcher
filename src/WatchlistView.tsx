import { useState } from "react";
import { formatRuntime } from "./MovieView";
import { formatSize } from "./api";
import { MIN_SEEDS, useWatchlistCtx } from "./useWatchlist";

type Filter = "all" | "available" | "waiting";
type Sort = "added" | "title" | "year";

export default function WatchlistView({ onOpen }: { onOpen: (id: number) => void }) {
  const w = useWatchlistCtx();
  const [filter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("added");
  const [q, setQ] = useState("");
  if (!w.items.length)
    return (
      <div className="notice muted">
        Your watchlist is empty. On a movie page, press “+ Watchlist” to be notified when a release matching your
        preferences shows up.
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
              ["all", "All", w.items.length],
              ["available", "Available", available],
              ["waiting", "Waiting", w.items.length - available],
            ] as [Filter, string, number][]
          ).map(([f, label, n]) => (
            <button key={f} className={`chip ${filter === f ? "on" : ""}`} onClick={() => setFilter(f)}>
              {label} <span className="chip-count">{n}</span>
            </button>
          ))}
        </div>
        <input className="lib-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter by title…" />
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="added">Available first, then recent</option>
          <option value="title">Title A–Z</option>
          <option value="year">Newest movie first</option>
        </select>
        <button className="secondary lib-stats" disabled={w.checking !== null} onClick={w.checkNow}>
          {w.checking !== null ? "Checking…" : "Check now"}
        </button>
      </div>
      <p className="muted small">
        Checked every 6 hours while the app is open, with your current preferences. A movie counts as available when a
        matching release has at least {MIN_SEEDS} seeds.
      </p>
      <div className="grid">
        {list.map((it) => (
          <div key={it.tmdbId} className={`tile ${it.found ? "hl-ok" : ""}`}>
            <button className="tile-poster" onClick={() => onOpen(it.tmdbId)} title={`Open ${it.title}`}>
              {it.posterUrl ? <img src={it.posterUrl} alt="" /> : <div className="noposter"><span>🎬</span><small>{it.title}</small></div>}
              <span className={`tile-badge ${it.found ? "ok" : ""}`}>
                {w.checking === it.tmdbId ? "Checking…" : it.found ? "Available" : "Waiting"}
              </span>
              {it.certification && <span className="tile-cert">{it.certification}</span>}
            </button>
            <div className="tile-title" title={it.title}>{it.title}</div>
            <div className="muted small">
              {[it.year, it.runtime ? formatRuntime(it.runtime) : null].filter(Boolean).join(" · ")}
            </div>
            <div className={`small ${it.found ? "ok" : "muted"}`}>
              {it.found
                ? `${formatSize(it.found.size)} · ${it.found.seeds} seeds`
                : it.lastChecked
                  ? `Checked ${new Date(it.lastChecked).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}`
                  : "Not checked yet"}
            </div>
            <div className="tile-actions">
              <button className="link small" onClick={() => onOpen(it.tmdbId)}>Open</button>
              <button className="link danger small" onClick={() => w.remove(it.tmdbId)}>Remove</button>
            </div>
          </div>
        ))}
      </div>
      {!list.length && <div className="notice muted">Nothing matches.</div>}
    </div>
  );
}
