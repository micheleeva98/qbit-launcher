import { useEffect, useState } from "react";
import { api, SearchResult, TmdbItem } from "./api";
import { isSearchLimit } from "./errors";
import { normTitle } from "./rank";

const POLL_MS = 1000;
const MAX_MS = 90_000;
const PAGE = 500;
/** polls failing in a row before a search is given up */
const MAX_POLL_FAILURES = 3;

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
      if (attempt < 5 && isSearchLimit(e)) {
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
  let stop = () => {};
  const stopped = new Promise<void>((r) => (stop = r));
  /** waits, or returns at once when cancelled */
  const pause = (ms: number) => Promise.race([stopped, new Promise<void>((r) => setTimeout(r, ms))]);
  const all: SearchResult[] = [];

  /** One query, from its own slot; the clock starts once it runs, not while it waits. */
  const run = async (q: string) => {
    const id = await startJob(q, () => cancelled, onQueued);
    if (id === null) return;
    const started = Date.now();
    let offset = 0;
    let failures = 0;
    try {
      while (!cancelled) {
        try {
          const r = await api.searchResults(id, offset, PAGE);
          if (cancelled) break;
          failures = 0;
          offset += r.results.length;
          if (r.results.length) {
            all.push(...r.results);
            onResults(r.results);
          }
          if (r.status === "Stopped" && offset >= r.total) break;
        } catch {
          // one failed poll isn't the end of the search
          if (++failures >= MAX_POLL_FAILURES) break;
        }
        if (Date.now() - started > maxMs) break;
        await pause(POLL_MS);
      }
    } finally {
      api
        .searchStop(id)
        .then(() => api.searchDelete(id))
        .catch(() => {})
        .finally(releaseSlot);
    }
  };

  const done = Promise.allSettled(queries.map(run)).then((rs) => {
    const failed = rs.filter((r) => r.status === "rejected");
    if (!cancelled && failed.length && failed.length === rs.length) throw new Error(String(failed[0].reason));
    return all;
  });
  return {
    done,
    cancel: () => {
      cancelled = true;
      stop();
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
