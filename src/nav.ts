import { createContext, useContext } from "react";
import type { NamedRef } from "./api";

/** What the Home tab is showing. */
export type Target =
  | { kind: "query"; q: string }
  | { kind: "id"; id: number }
  | { kind: "tv"; id: number }
  | { kind: "person"; id: number; name?: string }
  | { kind: "browse"; genre?: NamedRef; keyword?: NamedRef };

export interface Nav {
  go: (t: Target) => void;
  back: () => void;
  canGoBack: boolean;
}

export const NavContext = createContext<Nav>({ go: () => {}, back: () => {}, canGoBack: false });
export const useNav = () => useContext(NavContext);
