import { createContext, useContext } from "react";

/**
 * Sideways scroll of each row, per page (the same keys App uses for the
 * page's own scroll, e.g. `home:2`). Back to a page = rows where you left them.
 */
const rows = new Map<string, number>();

/** Which page the rows below belong to. */
export const PageKeyContext = createContext("");
export const usePageKey = () => useContext(PageKeyContext);

export const rowScroll = {
  get: (key: string) => rows.get(key),
  set: (key: string, left: number) => {
    if (left <= 0) rows.delete(key);
    else rows.set(key, left);
  },
  /** a page opened fresh starts with every row at the start */
  forgetPage: (page: string) => {
    for (const k of [...rows.keys()]) if (k.startsWith(`${page}|`)) rows.delete(k);
  },
};
