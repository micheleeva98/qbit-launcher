import { formatRuntime } from "./MovieView";
import { formatSize } from "./api";
import { MIN_SEEDS, useWatchlistCtx } from "./useWatchlist";

export default function WatchlistView({ onOpen }: { onOpen: (id: number) => void }) {
  const w = useWatchlistCtx();
  if (!w.items.length)
    return (
      <div className="notice muted">
        Your watchlist is empty. On a movie page, press “+ Watchlist” to be notified when a release matching your
        preferences shows up.
      </div>
    );
  return (
    <div className="library">
      <div className="wl-head">
        <p className="muted small">
          Checked every 6 hours while the app is open, using your current preferences. A movie counts as available when a
          matching release has at least {MIN_SEEDS} seeds.
        </p>
        <button className="secondary" disabled={w.checking !== null} onClick={w.checkNow}>
          {w.checking !== null ? "Checking…" : "Check now"}
        </button>
      </div>
      <div className="grid">
        {[...w.items]
          .sort((a, b) => Number(!!b.found) - Number(!!a.found) || b.addedAt - a.addedAt)
          .map((it) => (
            <div key={it.tmdbId} className={`tile ${it.found ? "hl-ok" : ""}`}>
              <button className="tile-poster" onClick={() => onOpen(it.tmdbId)}>
                {it.posterUrl ? <img src={it.posterUrl} alt="" /> : <div className="noposter">?</div>}
              </button>
              <div className="tile-title">
                {it.title} {it.year && <span className="muted">({it.year})</span>}
              </div>
              {(it.runtime || it.certification) && (
                <div className="muted small">
                  {it.certification && <span className="rating">{it.certification}</span>}
                  {it.runtime ? formatRuntime(it.runtime) : ""}
                </div>
              )}
              <div className={`small ${it.found ? "ok" : "muted"}`}>
                {w.checking === it.tmdbId
                  ? "Checking…"
                  : it.found
                    ? `Available · ${formatSize(it.found.size)} · ${it.found.seeds} seeds`
                    : it.lastChecked
                      ? `Not yet · checked ${new Date(it.lastChecked).toLocaleString()}`
                      : "Not checked yet"}
              </div>
              <div className="tile-actions">
                <button className="link small" onClick={() => onOpen(it.tmdbId)}>Open</button>
                <button className="link danger small" onClick={() => w.remove(it.tmdbId)}>Remove</button>
              </div>
            </div>
          ))}
      </div>
    </div>
  );
}
