// Suggestions you keep seeing on Home without doing anything about them rest
// for a while, so the row makes room for others.

type Store = Pick<Storage, "getItem" | "setItem">;
const KEY = "home.ignored";
/** shown on this many different days: enough chances */
export const MAX_DAYS = 4;
/** then behind the rest for this long */
export const REST_DAYS = 21;
const DAY = 86400_000;

interface Entry {
  /** different days it was shown */
  n: number;
  /** ms, last day counted */
  at: number;
}

function read(store: Store): Record<string, Entry> {
  try {
    const v = JSON.parse(store.getItem(KEY) ?? "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** Count today for the films at the front of the row (once a day each). */
export function countShown(ids: number[], now = Date.now(), store: Store = localStorage) {
  const all = read(store);
  for (const [k, e] of Object.entries(all)) if (now - e.at >= REST_DAYS * DAY) delete all[k];
  for (const id of ids) {
    const e = all[id];
    if (e && (sameDay(e.at, now) || e.n >= MAX_DAYS)) continue;
    all[id] = { n: (e?.n ?? 0) + 1, at: now };
  }
  try {
    store.setItem(KEY, JSON.stringify(all));
  } catch {
    /* storage full: films just don't rest */
  }
}

/** Films that had their chances and rest now (from the day after the last showing). */
export function resting(now = Date.now(), store: Store = localStorage): Set<number> {
  return new Set(
    Object.entries(read(store))
      .filter(([, e]) => e.n >= MAX_DAYS && !sameDay(e.at, now) && now - e.at < REST_DAYS * DAY)
      .map(([id]) => Number(id)),
  );
}
