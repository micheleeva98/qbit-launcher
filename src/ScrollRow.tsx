import { ReactNode, useEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { rowScroll, usePageKey } from "./scrollMemory";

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
export default function ScrollRow({ children, className = "", id }: { children: ReactNode; className?: string; id?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const page = usePageKey();
  // Remembered per page: `id`, else the row's heading, else its position.
  const memKey = useRef<string | null>(null);
  const restoring = useRef(false);
  const keyOf = (el: HTMLElement) => {
    if (memKey.current) return memKey.current;
    const heading = el.closest("section")?.querySelector("h2")?.textContent?.trim();
    const all = [...document.querySelectorAll(".content .srow > .row")];
    memKey.current = `${page}|${id ?? heading ?? `#${all.indexOf(el)}`}`;
    return memKey.current;
  };
  /** put the row back where it was; keeps trying ~1.5 s while items load, until you touch it */
  const restore = () => {
    const el = ref.current;
    if (!el || !page) return;
    const want = rowScroll.get(keyOf(el));
    if (!want) return;
    restoring.current = true;
    let frames = 0;
    const step = () => {
      if (!restoring.current || !ref.current) return;
      if (Math.abs(el.scrollLeft - want) > 2) el.scrollLeft = want;
      if (frames++ < 90 && Math.abs(el.scrollLeft - want) > 2) requestAnimationFrame(step);
      else restoring.current = false;
    };
    step();
  };
  const remember = () => {
    const el = ref.current;
    // hidden (another tab) or still restoring: the position isn't yours
    if (!el || !page || restoring.current || el.clientWidth === 0) return;
    rowScroll.set(keyOf(el), el.scrollLeft);
  };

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
    restore();
    // Shown again after another tab (display: none forgets the scroll).
    let wasHidden = el.clientWidth === 0;
    const ro = new ResizeObserver(() => {
      update();
      const hidden = el.clientWidth === 0;
      if (wasHidden && !hidden) restore();
      wasHidden = hidden;
    });
    ro.observe(el);
    const stopRestore = () => (restoring.current = false);
    el.addEventListener("wheel", stopRestore, { passive: true });
    el.addEventListener("touchstart", stopRestore, { passive: true });
    // Drag with the mouse to scroll (trackpads and touch scroll natively;
    // the mouse wheel stays for the page). A drag doesn't count as a click.
    let down: { x: number; left: number; id: number } | null = null;
    let dragged = false;
    const onDown = (e: PointerEvent) => {
      restoring.current = false;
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
      el.removeEventListener("wheel", stopRestore);
      el.removeEventListener("touchstart", stopRestore);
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

  const pageBy = (dir: 1 | -1) => {
    const el = ref.current;
    restoring.current = false;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  return (
    <div className={`srow ${edges.left ? "more-left" : ""} ${edges.right ? "more-right" : ""}`}>
      {edges.left && (
        <button type="button" className="srow-btn left" aria-label={t("Previous")} tabIndex={-1} onClick={() => pageBy(-1)}><Chevron dir="left" /></button>
      )}
      <div ref={ref} className={`row ${className}`} onScroll={() => {
          update();
          remember();
        }}>
        {children}
      </div>
      {edges.right && (
        <button type="button" className="srow-btn right" aria-label={t("Next")} tabIndex={-1} onClick={() => pageBy(1)}><Chevron dir="right" /></button>
      )}
    </div>
  );
}
