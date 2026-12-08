import { useCallback, useState } from "react";

/**
 * useState that remembers its last value in localStorage, so a row shows
 * what it showed last time immediately and is refreshed in the background.
 */
export function useStored<T>(key: string, initial: T): [T, (v: T | ((cur: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem("cache:" + key);
      return raw ? (JSON.parse(raw) as T) : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: T | ((cur: T) => T)) =>
      setValue((cur) => {
        const next = typeof v === "function" ? (v as (c: T) => T)(cur) : v;
        try {
          localStorage.setItem("cache:" + key, JSON.stringify(next));
        } catch {
          /* storage full or disabled: still works, just not cached */
        }
        return next;
      }),
    [key],
  );
  return [value, set];
}
