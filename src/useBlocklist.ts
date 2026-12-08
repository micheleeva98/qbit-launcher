import { createContext, useContext, useEffect, useState } from "react";
import { api } from "./api";
import { releaseKey, setBlocked } from "./rank";

export type BlockReason = "fake" | "quality" | "sync" | "stalled" | "other";

export interface BlockedRelease {
  name: string;
  reason: BlockReason;
  /** ms */
  at: number;
  title: string;
  tmdbId: number | null;
}

export interface BlocklistCtx {
  items: BlockedRelease[];
  /** changes whenever the list changes (for memo dependencies) */
  version: number;
  block: (e: Omit<BlockedRelease, "at">) => void;
  unblock: (name: string) => void;
}

export const BlocklistContext = createContext<BlocklistCtx>({ items: [], version: 0, block: () => {}, unblock: () => {} });
export const useBlocklistCtx = () => useContext(BlocklistContext);

/** Releases marked bad, saved on disk; the ranker never picks them. */
export function useBlocklist(): BlocklistCtx {
  const [items, setItems] = useState<BlockedRelease[]>([]);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    api
      .getStore<BlockedRelease[]>("blocklist")
      .then((l) => apply(Array.isArray(l) ? l : [], false))
      .catch(() => {});
  }, []);
  function apply(next: BlockedRelease[], save = true) {
    setBlocked(next.map((x) => x.name));
    setItems(next);
    setVersion((v) => v + 1);
    if (save) api.saveStore("blocklist", next).catch(() => {});
  }
  return {
    items,
    version,
    block: (e) => apply([...items.filter((x) => releaseKey(x.name) !== releaseKey(e.name)), { ...e, at: Date.now() }]),
    unblock: (name) => apply(items.filter((x) => releaseKey(x.name) !== releaseKey(name))),
  };
}
