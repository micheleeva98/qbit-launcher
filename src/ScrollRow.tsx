import { ReactNode, useEffect, useRef, useState } from "react";
import { t } from "./i18n";

/** wheel events closer together than this belong to one gesture */
const GESTURE_GAP_MS = 400;
/** time of the wheel event before the current one (anywhere in the window) */
let prevWheel = 0;
let lastWheel = 0;
if (typeof window !== "undefined")
  window.addEventListener(
    "wheel",
    () => {
      prevWheel = lastWheel;
      lastWheel = Date.now();
    },
    { passive: true, capture: true },
  );

/**
 * A horizontal row without a visible scrollbar: ‹ › buttons on hover, the
 * mouse wheel scrolls sideways, and the edges fade when there's more.
 */
export default function ScrollRow({ children, className = "" }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const update = () => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // Vertical wheel scrolls the row sideways, but only for a wheel gesture
    // that starts on the row (one carried over from scrolling the page keeps
    // scrolling the page), and only while the row can still move that way.
    let engaged = false;
    const onWheel = (e: WheelEvent) => {
      if (lastWheel - prevWheel > GESTURE_GAP_MS) engaged = true;
      if (!engaged || Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) return;
      const max = el.scrollWidth - el.clientWidth;
      if (max <= 0) return;
      if ((e.deltaY < 0 && el.scrollLeft <= 0) || (e.deltaY > 0 && el.scrollLeft >= max - 1)) return;
      e.preventDefault();
      el.scrollBy({ left: e.deltaY * 1.5 });
    };
    const onLeave = () => (engaged = false);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("mouseleave", onLeave);
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  return (
    <div className={`srow ${edges.left ? "more-left" : ""} ${edges.right ? "more-right" : ""}`}>
      {edges.left && (
        <button type="button" className="srow-btn left" aria-label={t("Previous")} tabIndex={-1} onClick={() => page(-1)}>‹</button>
      )}
      <div ref={ref} className={`row ${className}`} onScroll={update}>
        {children}
      </div>
      {edges.right && (
        <button type="button" className="srow-btn right" aria-label={t("Next")} tabIndex={-1} onClick={() => page(1)}>›</button>
      )}
    </div>
  );
}
