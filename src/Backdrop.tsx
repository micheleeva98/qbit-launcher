import { CSSProperties, memo, ReactNode } from "react";
import { ThemeKey } from "./seasons";

// Subtle seasonal scene behind the whole app (Settings → Appearance).
// Pure CSS: soft radial gradients instead of blur filters where possible, and
// only transform/opacity animations, so it stays cheap on the GPU. It sits at
// z-index -1 inside .app (an isolated stacking context): above the app's
// background, below everything else. Panels are opaque, so it shows in the gaps.

/** Small seeded PRNG so the layout is the same on every render and launch. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Vars = CSSProperties & Record<`--${string}`, string | number>;
const between = (r: () => number, a: number, b: number) => a + (b - a) * r();
const pick = <T,>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];

/** Falling (or rising) particles. Each gets its own x, size, speed, sway and delay. */
function particles(
  seed: number,
  n: number,
  cls: string,
  o: { size: [number, number]; dur: [number, number]; colors?: string[]; content?: string; op?: [number, number] },
): ReactNode[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const dur = between(r, ...o.dur);
    const style: Vars = {
      "--x": `${between(r, 0, 100).toFixed(2)}vw`,
      "--s": `${between(r, ...o.size).toFixed(1)}px`,
      "--sway": `${between(r, -6, 6).toFixed(1)}vw`,
      "--spin": `${Math.round(between(r, -540, 540))}deg`,
      "--op": between(r, ...(o.op ?? [0.35, 0.8])).toFixed(2),
      "--c": o.colors ? pick(r, o.colors) : "#fff",
      animationDuration: `${dur.toFixed(1)}s`,
      // negative delay: the scene starts already "in motion", not empty
      animationDelay: `${(-r() * dur).toFixed(1)}s`,
    };
    return <i key={i} className={cls} style={style}>{o.content}</i>;
  });
}

/** Large out-of-focus light circles that drift very slowly. */
function bokeh(seed: number, n: number, colors: string[], size: [number, number] = [90, 260]): ReactNode[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, i) => {
    const style: Vars = {
      left: `${between(r, -5, 95).toFixed(1)}vw`,
      top: `${between(r, 0, 90).toFixed(1)}vh`,
      "--s": `${Math.round(between(r, ...size))}px`,
      "--c": pick(r, colors),
      "--op": between(r, 0.08, 0.2).toFixed(2),
      "--dx": `${between(r, -4, 4).toFixed(1)}vw`,
      "--dy": `${between(r, -4, 4).toFixed(1)}vh`,
      animationDuration: `${between(r, 24, 48).toFixed(0)}s`,
      animationDelay: `${(-r() * 40).toFixed(0)}s`,
    };
    return <i key={i} className="bd-bokeh" style={style} />;
  });
}

/** Strings of fairy lights hanging across the top, gently twinkling. */
function lights(): ReactNode {
  const r = rng(7);
  const colors = ["#ffcf6b", "#ff6b6b", "#7cff9b", "#ffd88a", "#ff9f5a", "#8ab4ff"];
  const strings = [
    { y: 11, sag: 6, n: 15, phase: 0 },
    { y: 4, sag: 4, n: 11, phase: 0.5 },
  ];
  return (
    <div className="bd-lights">
      <svg className="bd-wire" viewBox="0 0 100 100" preserveAspectRatio="none">
        {strings.map((s, k) => (
          <path key={k} d={`M -2 ${s.y} Q 50 ${s.y + s.sag * 2} 102 ${s.y}`} vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      {strings.flatMap((s, k) =>
        Array.from({ length: s.n }, (_, i) => {
          const f = (i + 0.5 + s.phase) / s.n;
          // point on the same quadratic curve as the wire: y = y0 + sag*2*2f(1-f)
          const y = s.y + s.sag * 4 * f * (1 - f);
          const style: Vars = {
            left: `${(f * 104 - 2).toFixed(2)}vw`,
            top: `${y.toFixed(2)}vh`,
            "--c": colors[(i + k * 3) % colors.length],
            animationDuration: `${between(r, 2.6, 6).toFixed(1)}s`,
            animationDelay: `${(-r() * 6).toFixed(1)}s`,
          };
          return <i key={`${k}-${i}`} className="bd-bulb" style={style} />;
        }),
      )}
    </div>
  );
}

/** Beach at dusk: sun low over the sea, sand, two palms; all heavily blurred. */
function beach(): ReactNode {
  return (
    <>
      <div className="bd-beach">
        <div className="bd-sun" />
        <div className="bd-sea" />
        <div className="bd-glitter" />
        <svg className="bd-sand" viewBox="0 0 100 30" preserveAspectRatio="none">
          <path d="M0 9 C 18 4, 32 12, 52 8 S 84 3, 100 7 L100 30 L0 30 Z" />
        </svg>
        <svg className="bd-palms" viewBox="0 0 300 400" preserveAspectRatio="xMinYMax meet">
          <g fill="none" stroke="currentColor" strokeLinecap="round">
            <path d="M70 400 C 80 300, 95 210, 130 130" strokeWidth="12" />
            <path d="M200 400 C 205 330, 215 270, 240 215" strokeWidth="9" />
          </g>
          <g fill="currentColor">
            <path d="M130 130 C 90 100, 40 110, 10 150 C 50 125, 95 125, 130 135 Z" />
            <path d="M130 130 C 110 80, 70 60, 30 65 C 70 80, 105 100, 128 136 Z" />
            <path d="M130 130 C 150 80, 190 60, 235 70 C 190 85, 160 105, 133 136 Z" />
            <path d="M130 130 C 175 105, 225 115, 260 155 C 215 130, 170 128, 132 136 Z" />
            <path d="M130 130 C 125 170, 105 200, 80 220 C 100 190, 115 165, 127 133 Z" />
            <path d="M240 215 C 215 195, 180 200, 160 225 C 185 210, 215 210, 240 219 Z" />
            <path d="M240 215 C 250 185, 275 175, 300 180 C 275 190, 258 200, 243 219 Z" />
            <path d="M240 215 C 265 205, 290 215, 300 240 C 280 222, 262 218, 242 220 Z" />
          </g>
        </svg>
      </div>
    </>
  );
}

const SCENES: Record<ThemeKey, () => ReactNode> = {
  christmas: () => (
    <>
      <div className="bd-glow" />
      {bokeh(11, 9, ["#ffb347", "#ff5f5f", "#6bdc8b", "#ffd88a"])}
      {lights()}
      {particles(21, 22, "bd-flake", { size: [2, 5], dur: [16, 30], op: [0.25, 0.6] })}
    </>
  ),
  winter: () => (
    <>
      <div className="bd-glow" />
      {bokeh(12, 7, ["#9cc8ff", "#cfe3ff", "#7fa8ff"])}
      <div className="bd-frost" />
      {particles(22, 42, "bd-flake", { size: [2, 6], dur: [14, 30], op: [0.25, 0.7] })}
    </>
  ),
  valentine: () => (
    <>
      <div className="bd-glow" />
      {bokeh(13, 9, ["#ff6b9a", "#ff9ec1", "#ff4f6d", "#ffc2d6"])}
      {particles(23, 12, "bd-heart", { size: [12, 26], dur: [22, 40], content: "♥", colors: ["#ff6b9a", "#ff8fb1", "#ff4f6d"], op: [0.15, 0.35] })}
    </>
  ),
  spring: () => (
    <>
      <div className="bd-glow" />
      {bokeh(14, 8, ["#ffb7d5", "#b8f0c2", "#fff2b3", "#f7c6ff"])}
      {particles(24, 18, "bd-petal", { size: [8, 14], dur: [18, 34], colors: ["#ffc4dc", "#ffd9e8", "#ffadcf"], op: [0.25, 0.55] })}
    </>
  ),
  summer: () => (
    <>
      <div className="bd-glow" />
      {beach()}
    </>
  ),
  autumn: () => (
    <>
      <div className="bd-glow" />
      {bokeh(15, 7, ["#ffae42", "#ff7a3d", "#c9852b", "#ffcf7a"])}
      {particles(25, 14, "bd-leaf", { size: [10, 18], dur: [18, 32], colors: ["#e8832f", "#c9542a", "#d9a03b", "#a8432a"], op: [0.25, 0.5] })}
    </>
  ),
  halloween: () => (
    <>
      <div className="bd-glow" />
      <div className="bd-moon" />
      <div className="bd-fog" />
      <div className="bd-fog two" />
      {particles(26, 16, "bd-ember", { size: [2, 5], dur: [16, 30], colors: ["#ff9a3d", "#ffb35c", "#c77dff"], op: [0.3, 0.7] })}
    </>
  ),
};

/** memo: the scene only re-renders when the theme changes. */
export default memo(function Backdrop({ theme }: { theme: ThemeKey | null }) {
  if (!theme) return null;
  return (
    <div className={`backdrop bd-${theme}`} aria-hidden="true">
      {SCENES[theme]()}
    </div>
  );
});
