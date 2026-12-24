import { memo, useEffect, useRef, useState } from "react";
import { ThemeKey } from "./seasons";
import { moveCamera, SCENES } from "./backdropScenes";

// Subtle seasonal scene behind the whole app (Settings → Appearance).
// One canvas at half resolution, scaled up: soft by nature and cheap to draw.
// It sits at z-index -1 inside .app (an isolated stacking context): above the
// app's background, below everything else, so it shows in the gaps between
// panels. Stops while the window is hidden (requestAnimationFrame pauses);
// with reduced motion (Windows "Show animations" off) it draws one still frame,
// unless the "Animate the background" setting (animate) overrides that.
//
// A scene doesn't pop in: it comes into focus (fades in while the blur and a
// slight zoom settle), and switching themes cross-fades the two scenes.

const SCALE = 0.5;
const BLUR = 3.5;
/** how long a scene takes to fade out when replaced or turned off (keep in sync with .backdrop-layer) */
const LEAVE_MS = 1800;

type Layer = { theme: ThemeKey; leaving: boolean };

export default memo(function Backdrop({ theme, animate }: { theme: ThemeKey | null; animate: boolean }) {
  const [layers, setLayers] = useState<Layer[]>(() => (theme ? [{ theme, leaving: false }] : []));

  useEffect(() => {
    setLayers((ls) => {
      const kept = ls.filter((l) => !(l.theme === theme && l.leaving)).map((l) => (l.theme === theme ? l : { ...l, leaving: true }));
      return theme && !kept.some((l) => l.theme === theme) ? [...kept, { theme, leaving: false }] : kept;
    });
    const id = window.setTimeout(() => setLayers((ls) => ls.filter((l) => !l.leaving)), LEAVE_MS + 100);
    return () => window.clearTimeout(id);
  }, [theme]);

  return (
    <>
      {layers.map((l) => (
        <SceneCanvas key={l.theme} theme={l.theme} leaving={l.leaving} animate={animate} />
      ))}
    </>
  );
});

function SceneCanvas({ theme, leaving, animate }: { theme: ThemeKey; leaving: boolean; animate: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const ctx = cv.getContext("2d", { alpha: true });
    if (!ctx) return;
    const scene = SCENES[theme]();
    // Blur the whole layer (on the GPU), so nothing reads as pixels at any
    // Windows display scale: the canvas itself is low resolution on purpose.
    cv.style.setProperty("--bd-opacity", String(scene.opacity));
    cv.style.setProperty("--bd-blur", `${scene.blur ?? BLUR}px`);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const still = { get matches() { return !animate && media.matches; } };

    let w = 0;
    let h = 0;
    const resize = () => {
      w = Math.max(1, Math.round(window.innerWidth * SCALE));
      h = Math.max(1, Math.round(window.innerHeight * SCALE));
      cv.width = w;
      cv.height = h;
    };
    resize();

    // start mid-scene so it isn't empty at first, then advance in real time
    let t = 40;
    let last = performance.now();
    let raf = 0;
    const paint = (dt: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, w, h);
      moveCamera(t);
      scene.draw(ctx, w, h, t, dt);
    };
    const frame = (now: number) => {
      // ~30 fps is plenty for slow motion and halves the work of repainting the page behind it
      // (25, not 33: at 60 Hz every second frame lands at a steady ~33 ms despite timer jitter)
      if (!still.matches && now - last < 25) {
        raf = requestAnimationFrame(frame);
        return;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t += dt;
      paint(dt);
      if (!still.matches) raf = requestAnimationFrame(frame);
    };
    const restart = () => {
      cancelAnimationFrame(raf);
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const onResize = () => {
      // resizing clears the canvas: repaint at once, or a drag-resize leaves it blank
      resize();
      paint(0);
      restart();
    };
    // warm up the particle systems once, so a still frame looks settled
    for (let i = 0; i < 20; i++) {
      t += 0.1;
      paint(0.1);
    }
    restart();
    window.addEventListener("resize", onResize);
    media.addEventListener("change", restart);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      media.removeEventListener("change", restart);
    };
  }, [theme, animate]);

  return (
    <div className={`backdrop-layer${leaving ? " leaving" : ""}${animate ? " animate" : ""}`} aria-hidden="true">
      <canvas ref={ref} className="backdrop" />
    </div>
  );
}
