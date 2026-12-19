import { memo, useEffect, useRef } from "react";
import { ThemeKey } from "./seasons";
import { SCENES } from "./backdropScenes";

// Subtle seasonal scene behind the whole app (Settings → Appearance).
// One canvas at half resolution, scaled up: soft by nature and cheap to draw.
// It sits at z-index -1 inside .app (an isolated stacking context): above the
// app's background, below everything else, so it shows in the gaps between
// panels. Stops while the window is hidden (requestAnimationFrame pauses);
// with reduced motion (Windows "Animation effects" off) it draws one still frame.

const SCALE = 0.5;
const BLUR = 3.5;


export default memo(function Backdrop({ theme }: { theme: ThemeKey | null }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const cv = ref.current;
    if (!theme || !cv) return;
    const ctx = cv.getContext("2d", { alpha: true });
    if (!ctx) return;
    const scene = SCENES[theme]();
    cv.style.opacity = String(scene.opacity);
    // Blur the whole layer (on the GPU), so nothing reads as pixels at any
    // Windows display scale: the canvas itself is low resolution on purpose.
    cv.style.filter = `blur(${scene.blur ?? BLUR}px)`;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)");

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
    const frame = (now: number) => {
      // ~30 fps is plenty for slow motion and halves the work of repainting the page behind it
      if (!still.matches && now - last < 30) {
        raf = requestAnimationFrame(frame);
        return;
      }
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      t += dt;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.clearRect(0, 0, w, h);
      scene.draw(ctx, w, h, t, dt);
      if (!still.matches) raf = requestAnimationFrame(frame);
    };
    const restart = () => {
      cancelAnimationFrame(raf);
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    const onResize = () => {
      resize();
      restart();
    };
    // warm up the particle systems once, so a still frame looks settled
    for (let i = 0; i < 20; i++) scene.draw(ctx, w, h, (t += 0.1), 0.1);
    restart();
    window.addEventListener("resize", onResize);
    still.addEventListener("change", restart);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      still.removeEventListener("change", restart);
    };
  }, [theme]);

  if (!theme) return null;
  return <canvas ref={ref} key={theme} className="backdrop" aria-hidden="true" />;
});
