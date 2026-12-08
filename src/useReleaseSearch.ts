import { useEffect, useRef, useState } from "react";
import { api, SearchResult, TmdbItem } from "./api";
import { normTitle } from "./rank";

const POLL_MS = 1000;
const MAX_MS = 90_000;
const PAGE = 500;

export interface ReleaseSearch {
  results: SearchResult[];
  running: boolean;
  error: string | null;
  queries: string[];
}

/** Runs qBittorrent searches for a movie (localized + original title, with year). */
export function useReleaseSearch(movie: TmdbItem | null): ReleaseSearch {
  const [state, setState] = useState<ReleaseSearch>({ results: [], running: false, error: null, queries: [] });
  const epoch = useRef(0);

  useEffect(() => {
    if (!movie) return;
    const my = ++epoch.current;
    const alive = () => epoch.current === my;
    const year = movie.year ? ` ${movie.year}` : "";
    const queries: string[] = [];
    const seen = new Set<string>();
    for (const t of [movie.originalTitle, movie.title]) {
      // Plugins search by keywords: drop punctuation like ":" and "-".
      const q = t.replace(/[:\-–—,!?.]/g, " ").replace(/\s+/g, " ").trim();
      if (q && !seen.has(normTitle(q))) {
        seen.add(normTitle(q));
        queries.push(q + year);
      }
    }
    setState({ results: [], running: true, error: null, queries });

    const ids: number[] = [];
    const offsets = new Map<number, number>();
    const done = new Set<number>();
    const started = Date.now();
    let timer: number | undefined;

    async function tick() {
      for (const id of ids) {
        if (done.has(id)) continue;
        try {
          const r = await api.searchResults(id, offsets.get(id) ?? 0, PAGE);
          if (!alive()) return;
          if (r.results.length) setState((s) => ({ ...s, results: [...s.results, ...r.results] }));
          const next = (offsets.get(id) ?? 0) + r.results.length;
          offsets.set(id, next);
          if (r.status === "Stopped" && next >= r.total) done.add(id);
        } catch {
          done.add(id);
        }
      }
      if (!alive()) return;
      if (done.size === ids.length || Date.now() - started > MAX_MS) {
        setState((s) => ({ ...s, running: false }));
        cleanup();
        return;
      }
      timer = window.setTimeout(tick, POLL_MS);
    }

    function cleanup() {
      for (const id of ids) api.searchStop(id).then(() => api.searchDelete(id)).catch(() => {});
    }

    (async () => {
      const errors: string[] = [];
      for (const q of queries) {
        try {
          ids.push(await api.searchStart(q, "enabled", "all"));
        } catch (e) {
          errors.push(String(e));
        }
      }
      if (!alive()) return cleanup();
      if (!ids.length) {
        setState((s) => ({ ...s, running: false, error: errors[0] ?? "Search failed" }));
        return;
      }
      tick();
    })();

    return () => {
      epoch.current++;
      if (timer) window.clearTimeout(timer);
      cleanup();
    };
  }, [movie?.id]);

  return state;
}
