import { useEffect, useState } from "react";
import { api, SearchResult, TmdbItem } from "./api";
import { normTitle } from "./rank";

const POLL_MS = 1000;
const MAX_MS = 90_000;
const PAGE = 500;

export interface ReleaseSearch {
  results: SearchResult[];
  running: boolean;
  /** waiting for a free qBittorrent search slot (others are searching) */
  queued: boolean;
  error: string | null;
  queries: string[];
}

/** Queries for a movie: original and localized title (punctuation removed) + year. */
export function queriesFor(movie: { title: string; originalTitle: string; year: number | null }): string[] {
  const year = movie.year ? ` ${movie.year}` : "";
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [movie.originalTitle, movie.title]) {
    const q = t.replace(/[:\-–—,!?.]/g, " ").replace(/\s+/g, " ").trim();
    if (q && !seen.has(normTitle(q))) {
      seen.add(normTitle(q));
      out.push(q + year);
    }
  }
  return out;
}

// qBittorrent runs at most 5 searches at once. Pages, auto-downloads and
// rescues can overlap, so jobs wait for a slot here (one is left free for
// qBittorrent's own window).
const MAX_JOBS = 4;
let activeJobs = 0;
const waiting: (() => void)[] = [];

/** true when no release search is running or waiting (background work can go). */
export const searchesIdle = () => activeJobs === 0 && waiting.length === 0;

function acquireSlot(): Promise<void> {
  if (activeJobs < MAX_JOBS) {
    activeJobs++;
    return Promise.resolve();
  }
  return new Promise((resolve) => waiting.push(resolve)); // slot handed over by releaseSlot
}

function releaseSlot() {
  const next = waiting.shift();
  if (next) next();
  else activeJobs = Math.max(0, activeJobs - 1);
}

/** Start a search in a free slot; retries a few times if qBittorrent is full anyway. */
async function startJob(q: string, cancelled: () => boolean, onQueued: (waiting: boolean) => void): Promise<number | null> {
  if (activeJobs >= MAX_JOBS) onQueued(true);
  await acquireSlot();
  onQueued(false);
  for (let attempt = 0; ; attempt++) {
    if (cancelled()) {
      releaseSlot();
      return null;
    }
    try {
      return await api.searchStart(q, "enabled", "all");
    } catch (e) {
      if (attempt < 5 && String(e).includes("at most 5")) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      releaseSlot();
      throw e;
    }
  }
}

export interface SearchHandle {
  done: Promise<SearchResult[]>;
  cancel: () => void;
}

/** Run qBittorrent searches; `onResults` gets each new batch. Always cleans up its jobs. */
export function searchReleases(
  queries: string[],
  onResults: (batch: SearchResult[]) => void = () => {},
  maxMs = MAX_MS,
  onQueued: (waiting: boolean) => void = () => {},
): SearchHandle {
  let cancelled = false;
  let timer: number | undefined;
  const ids: number[] = [];
  const all: SearchResult[] = [];
  const freed = new Set<number>();
  /** stop and delete a job (once), giving its slot back */
  const freeJob = (id: number) => {
    if (freed.has(id)) return;
    freed.add(id);
    api
      .searchStop(id)
      .then(() => api.searchDelete(id))
      .catch(() => {})
      .finally(releaseSlot);
  };
  const cleanup = () => ids.forEach(freeJob);
  const done = new Promise<SearchResult[]>((resolve, reject) => {
    const offsets = new Map<number, number>();
    const finished = new Set<number>();
    const started = Date.now();
    const tick = async () => {
      for (const id of ids) {
        if (finished.has(id) || cancelled) continue;
        try {
          const r = await api.searchResults(id, offsets.get(id) ?? 0, PAGE);
          if (cancelled) break;
          if (r.results.length) {
            all.push(...r.results);
            onResults(r.results);
          }
          const next = (offsets.get(id) ?? 0) + r.results.length;
          offsets.set(id, next);
          if (r.status === "Stopped" && next >= r.total) {
            finished.add(id);
            freeJob(id);
          }
        } catch {
          finished.add(id);
          freeJob(id);
        }
      }
      if (cancelled || finished.size === ids.length || Date.now() - started > maxMs) {
        cleanup();
        resolve(all);
        return;
      }
      timer = window.setTimeout(tick, POLL_MS);
    };
    (async () => {
      const errors: string[] = [];
      // all queries at once, each in its own slot
      await Promise.all(
        queries.map(async (q) => {
          try {
            const id = await startJob(q, () => cancelled, onQueued);
            if (id !== null) ids.push(id);
          } catch (e) {
            errors.push(String(e));
          }
        }),
      );
      if (cancelled) return cleanup();
      if (!ids.length) return reject(new Error(errors[0] ?? "Search failed"));
      tick();
    })();
  });
  return {
    done,
    cancel: () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      cleanup();
    },
  };
}

/** Runs qBittorrent searches for a movie (localized + original title, with year). */
export function useReleaseSearch(movie: TmdbItem | null): ReleaseSearch {
  const [state, setState] = useState<ReleaseSearch>({ results: [], running: false, queued: false, error: null, queries: [] });

  useEffect(() => {
    if (!movie) return;
    const queries = queriesFor(movie);
    let alive = true;
    setState({ results: [], running: true, queued: false, error: null, queries });
    const h = searchReleases(
      queries,
      (batch) => alive && setState((s) => ({ ...s, results: [...s.results, ...batch] })),
      undefined,
      (queued) => alive && setState((s) => ({ ...s, queued })),
    );
    h.done
      .then(() => alive && setState((s) => ({ ...s, running: false })))
      .catch((e) => alive && setState((s) => ({ ...s, running: false, error: e instanceof Error ? e.message : String(e) })));
    return () => {
      alive = false;
      h.cancel();
    };
  }, [movie?.id]);

  return state;
}
