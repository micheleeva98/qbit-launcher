import { useEffect, useState } from "react";

// "Don't continue": movies and shows you never want in the Continue rows.
// Stored as key -> when you dismissed it (ms). Playing it again after that
// brings it back, so nothing is lost for good.
const KEY = "continue.dismissed";
type Dismissed = Record<string, number>;

function load(): Dismissed {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Dismissed;
  } catch {
    return {};
  }
}

let state: Dismissed = load();
const subs = new Set<(d: Dismissed) => void>();

export const continueKey = (media: string | null | undefined, tmdbId: number | null | undefined, hash?: string) =>
  tmdbId ? `${media === "tv" ? "tv" : "movie"}:${tmdbId}` : `hash:${hash}`;

/** True when `key` was dismissed after its latest activity (`atMs`). */
export function isDismissed(d: Dismissed, key: string, atMs: number): boolean {
  const when = d[key];
  return when != null && when >= atMs;
}

export function dismissContinue(key: string) {
  state = { ...state, [key]: Date.now() };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage disabled: works until restart */
  }
  subs.forEach((f) => f(state));
}

/** The dismissed map, kept in step across every row that shows it. */
export function useDismissed(): Dismissed {
  const [d, setD] = useState(state);
  useEffect(() => {
    subs.add(setD);
    return () => {
      subs.delete(setD);
    };
  }, []);
  return d;
}
