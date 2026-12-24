// TV mode: big text, and arrow keys / a remote move the focus between
// buttons (nearest one in that direction). Enter clicks, Back/Esc goes back.
import { useEffect, useRef } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

const FOCUSABLE = 'button:not([disabled]):not([tabindex="-1"]), a[href], input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
type Dir = "up" | "down" | "left" | "right";
const KEYS: Record<string, Dir> = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };

function visible(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  const st = getComputedStyle(el);
  return st.visibility !== "hidden" && st.display !== "none" && el.closest("[aria-hidden=true]") === null;
}

/** Nearest focusable element from `from` in direction `dir` (exported for tests). */
export function nearest(from: DOMRect, dir: Dir, cands: { el: HTMLElement; r: DOMRect }[]) {
  const cx = from.left + from.width / 2;
  const cy = from.top + from.height / 2;
  let best: HTMLElement | null = null;
  let bestScore = Infinity;
  for (const { el, r } of cands) {
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    let main: number;
    let cross: number;
    switch (dir) {
      case "up":
        if (r.bottom > from.top + 1) continue;
        main = from.top - r.bottom;
        cross = Math.abs(dx);
        break;
      case "down":
        if (r.top < from.bottom - 1) continue;
        main = r.top - from.bottom;
        cross = Math.abs(dx);
        break;
      case "left":
        if (r.right > from.left + 1) continue;
        main = from.left - r.right;
        cross = Math.abs(dy);
        break;
      default:
        if (r.left < from.right - 1) continue;
        main = r.left - from.right;
        cross = Math.abs(dy);
    }
    const score = main + cross * 2.5;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

export function useTvMode(on: boolean, onBack: () => void) {
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    document.body.classList.toggle("tvmode", on);
    getCurrentWindow()
      .setFullscreen(on)
      .catch(() => {});
    if (!on) return;
    const onBackNow = () => back.current();
    const handler = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const typing = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA");
      const inSelect = active?.tagName === "SELECT";
      if (e.key === "Escape" || e.key === "BrowserBack" || e.key === "GoBack" || (e.key === "Backspace" && !typing)) {
        if ((typing || inSelect) && e.key === "Escape") {
          active!.blur();
        } else {
          onBackNow();
        }
        e.preventDefault();
        return;
      }
      const dir = KEYS[e.key];
      if (!dir) return;
      if (typing && (dir === "left" || dir === "right")) return;
      if (inSelect && (dir === "up" || dir === "down")) return;
      const els = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el !== active && visible(el));
      const from = active && active !== document.body ? active.getBoundingClientRect() : new DOMRect(0, 0, 0, 0);
      const next = nearest(from, dir, els.map((el) => ({ el, r: el.getBoundingClientRect() })));
      if (next) {
        e.preventDefault();
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [on]);
}
