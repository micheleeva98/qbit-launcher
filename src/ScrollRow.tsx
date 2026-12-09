import { ReactNode, useEffect, useRef, useState } from "react";
import { t } from "./i18n";

/** pixels the mouse must move before a press becomes a drag */
const DRAG_PX = 6;

const Chevron = ({ dir }: { dir: "left" | "right" }) => (
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={dir === "left" ? "m15 18-6-6 6-6" : "m9 18 6-6-6-6"} />
  </svg>
);

/**
 * A horizontal row without a visible scrollbar: ‹ › buttons on hover, drag
 * with the mouse, trackpad swipes, and the edges fade when there's more.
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
    // Drag with the mouse to scroll (trackpads and touch scroll natively;
    // the mouse wheel stays for the page). A drag doesn't count as a click.
    let down: { x: number; left: number; id: number } | null = null;
    let dragged = false;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      down = { x: e.clientX, left: el.scrollLeft, id: e.pointerId };
      dragged = false;
    };
    const onMove = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      const dx = e.clientX - down.x;
      if (!dragged && Math.abs(dx) > DRAG_PX) {
        dragged = true;
        el.setPointerCapture(e.pointerId);
        el.classList.add("dragging");
      }
      if (dragged) el.scrollLeft = down.left - dx;
    };
    const onUp = (e: PointerEvent) => {
      if (!down || e.pointerId !== down.id) return;
      down = null;
      el.classList.remove("dragging");
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };
    const onClick = (e: MouseEvent) => {
      if (!dragged) return;
      dragged = false;
      e.preventDefault();
      e.stopPropagation();
    };
    const noGhost = (e: DragEvent) => e.preventDefault();
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("click", onClick, true);
    el.addEventListener("dragstart", noGhost);
    return () => {
      ro.disconnect();
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("click", onClick, true);
      el.removeEventListener("dragstart", noGhost);
    };
  }, []);

  // content can change without the row resizing (items loaded, a card hidden)
  useEffect(() => update());

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  return (
    <div className={`srow ${edges.left ? "more-left" : ""} ${edges.right ? "more-right" : ""}`}>
      {edges.left && (
        <button type="button" className="srow-btn left" aria-label={t("Previous")} tabIndex={-1} onClick={() => page(-1)}><Chevron dir="left" /></button>
      )}
      <div ref={ref} className={`row ${className}`} onScroll={update}>
        {children}
      </div>
      {edges.right && (
        <button type="button" className="srow-btn right" aria-label={t("Next")} tabIndex={-1} onClick={() => page(1)}><Chevron dir="right" /></button>
      )}
    </div>
  );
}
