import { t } from "./i18n";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { api, Settings, TmdbItem, WatchItem } from "./api";
import { notify } from "./useDownloads";
import { rankReleases } from "./rank";
import { queriesFor, searchReleases } from "./useReleaseSearch";

const CHECK_EVERY_MS = 6 * 3600_000;
const RECHECK_MS = 24 * 3600_000;
const FIRST_CHECK_DELAY_MS = 60_000;
/** a release needs at least this many seeds to count as "available" */
export const MIN_SEEDS = 5;

/** what adding needs: a full TMDB item, or just a card's basics */
export type WatchAdd = Pick<TmdbItem, "id" | "title" | "year" | "posterUrl"> & Partial<Pick<TmdbItem, "runtime" | "certification">>;

export interface WatchlistCtx {
  items: WatchItem[];
  checking: number | null;
  has: (id: number) => boolean;
  add: (m: WatchAdd) => void;
  remove: (id: number) => void;
  checkNow: () => void;
}

export const WatchlistContext = createContext<WatchlistCtx>({
  items: [],
  checking: null,
  has: () => false,
  add: () => {},
  remove: () => {},
  checkNow: () => {},
});
export const useWatchlistCtx = () => useContext(WatchlistContext);

/** Watchlist stored on disk; checked in the background while the app is open. */
export function useWatchlist(enabled: boolean, settings: Settings | null): WatchlistCtx {
  const [items, setItems] = useState<WatchItem[]>([]);
  const [checking, setChecking] = useState<number | null>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const running = useRef(false);

  useEffect(() => {
    api.getWatchlist().then(setItems).catch(() => {});
  }, []);

  function persist(next: WatchItem[]) {
    // a background check and a click can land in the same moment: both see the latest list
    itemsRef.current = next;
    setItems(next);
    api.saveWatchlist(next).catch(() => {});
  }

  async function checkAll() {
    const s = settingsRef.current;
    if (running.current || !s?.tmdbKey) return;
    running.current = true;
    try {
      // Waiting ones first. Available ones once a day: seeds dry up, and your
      // preferences may have changed since.
      const due = [...itemsRef.current.filter((x) => !x.found), ...itemsRef.current.filter((x) => x.found && Date.now() - (x.lastChecked ?? 0) > RECHECK_MS)];
      for (const it of due) {
        setChecking(it.tmdbId);
        try {
          const movie = await api.tmdbMovie(it.tmdbId);
          const results = await searchReleases(queriesFor(movie)).done;
          const out = rankReleases(
            results,
            { title: movie.title, originalTitle: movie.originalTitle, altTitles: movie.altTitles, year: movie.year, runtime: movie.runtime },
            s.prefs,
          );
          // nothing at all came back: the plugins failed, which says nothing about the release
          if (it.found && !results.length) continue;
          const best = out.ranked.find((r) => r.nbSeeders >= MIN_SEEDS);
          const now = Date.now();
          const next = itemsRef.current.map((x) =>
            x.tmdbId === it.tmdbId
              ? { ...x, lastChecked: now, found: best ? { name: best.fileName, seeds: best.nbSeeders, size: best.fileSize, at: now } : null }
              : x,
          );
          persist(next);
          if (best && !it.found) notify(t("{x} is available", { x: movie.title }), t("A release matching your preferences: {n} seeds.", { n: best.nbSeeders }));
        } catch {
          // try again next round
        }
      }
    } finally {
      setChecking(null);
      running.current = false;
    }
  }

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(checkAll, FIRST_CHECK_DELAY_MS);
    const every = window.setInterval(checkAll, CHECK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [enabled]);

  return {
    items,
    checking,
    has: (id) => items.some((x) => x.tmdbId === id),
    add: (m) =>
      persist([
        ...itemsRef.current.filter((x) => x.tmdbId !== m.id),
        { tmdbId: m.id, title: m.title, year: m.year, posterUrl: m.posterUrl, addedAt: Date.now(), runtime: m.runtime, certification: m.certification, found: null },
      ]),
    remove: (id) => persist(itemsRef.current.filter((x) => x.tmdbId !== id)),
    checkNow: () => checkAll(),
  };
}
