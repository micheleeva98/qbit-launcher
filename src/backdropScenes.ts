// Seasonal backdrop scenes, drawn on one canvas by src/Backdrop.tsx.
//
// The canvas runs at half resolution and is scaled up, so everything is
// naturally soft (and cheap). Soft shapes are pre-rendered sprites (radial
// gradients, hearts, petals, leaves) stamped with drawImage. Positions are
// kept in screen fractions (0..1) and sizes in "u" (1% of the height), so a
// window resize just works. Motion is slow and continuous: drift, sway, a
// shared wind that rises and falls, twinkle, and depth (near = bigger, softer,
// faster, fainter).

import type { ThemeKey } from "./seasons";

export interface Scene {
  /** CSS opacity of the whole canvas */
  opacity: number;
  /** CSS blur of the whole canvas, in CSS pixels: everything is out of focus */
  blur?: number;
  draw(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number): void;
}

const TAU = Math.PI * 2;

/** Seeded PRNG: the same layout on every launch. */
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
type Rand = () => number;
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const range = (r: Rand, a: number, b: number) => lerp(a, b, r());
const pick = <T>(r: Rand, xs: T[]) => xs[Math.floor(r() * xs.length)];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => x * x * (3 - 2 * x);

function rgba(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function canvas(w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  return c;
}

// ---------- sprites (cached) ----------

const sprites = new Map<string, HTMLCanvasElement>();
function cached(key: string, make: () => HTMLCanvasElement) {
  let s = sprites.get(key);
  if (!s) sprites.set(key, (s = make()));
  return s;
}

/** Soft round glow: bright center fading out. */
function glow(color: string) {
  return cached("glow" + color, () => {
    const c = canvas(128, 128);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, rgba(color, 1));
    gr.addColorStop(0.25, rgba(color, 0.55));
    gr.addColorStop(0.55, rgba(color, 0.16));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    return c;
  });
}

/** Like glow(), without the bright core: a soft point that stays soft under the blur (snow). */
function softGlow(color: string) {
  return cached("softglow" + color, () => {
    const c = canvas(128, 128);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, rgba(color, 0.5));
    gr.addColorStop(0.25, rgba(color, 0.38));
    gr.addColorStop(0.55, rgba(color, 0.13));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    return c;
  });
}

/** Out-of-focus light: an even disc with a soft rim, like a lens bokeh. */
function bokehDisc(color: string) {
  return cached("bokeh" + color, () => {
    const c = canvas(128, 128);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, rgba(color, 0.55));
    gr.addColorStop(0.62, rgba(color, 0.62));
    gr.addColorStop(0.7, rgba(color, 0.38));
    gr.addColorStop(0.88, rgba(color, 0.08));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 128, 128);
    return c;
  });
}

/** Vertical strip for an aurora curtain: bright bottom edge fading upward. */
function auroraStrip(color: string) {
  return cached("aurora" + color, () => {
    const c = canvas(4, 256);
    const g = c.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 0, 256);
    gr.addColorStop(0, rgba(color, 0));
    gr.addColorStop(0.55, rgba(color, 0.35));
    gr.addColorStop(0.9, rgba(color, 1));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 4, 256);
    return c;
  });
}

function stamp(ctx: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, r: number, a: number) {
  if (a <= 0.003 || r <= 0) return;
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
}

/** Soft radial falloff, full colour in the middle to clear at the rim. */
function washSprite(color: string) {
  return cached("wash" + color, () => {
    const c = canvas(256, 256);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    // gaussian-like falloff: no crease at the rim, and no visible rings
    gr.addColorStop(0, rgba(color, 1));
    gr.addColorStop(0.25, rgba(color, 0.7));
    gr.addColorStop(0.5, rgba(color, 0.32));
    gr.addColorStop(0.75, rgba(color, 0.08));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 256, 256);
    return c;
  });
}

/**
 * A wash with its final strength baked in, plus a ±1 step of noise in the
 * alpha. At these strengths 8 bits only have a handful of steps, which shows
 * as rings; the noise (softened further by the layer blur) hides them.
 */
function bakedWash(color: string, a: number) {
  return cached(`bwash${color}${a}`, () => {
    const c = canvas(256, 256);
    const g = c.getContext("2d")!;
    g.globalAlpha = a;
    g.drawImage(washSprite(color), 0, 0);
    const img = g.getImageData(0, 0, 256, 256);
    const d = img.data;
    const noise = rng(0x5eed);
    for (let i = 3; i < d.length; i += 4) {
      // leave the faintest rim alone: pixels are stored premultiplied, so at
      // alpha 1 or 2 the colour is already lost and noise there reads as dark specks
      if (d[i] < 4) continue;
      d[i] = Math.min(255, d[i] + Math.round((noise() - 0.5) * 2.4));
    }
    g.putImageData(img, 0, 0);
    return c;
  });
}

/**
 * Large, soft colour washes in the corners. Each one wanders on its own slow
 * path (60 to 90 s, never quite repeating): the light of the whole scene
 * shifts, very slowly. (No breathing in brightness: changing the alpha of
 * such faint light brings back banding.)
 */
function washes(spots: { x: number; y: number; r: number; color: string; a: number }[]) {
  const r = rng(spots.length * 7919 + Math.round(spots[0].x * 100));
  const moving = spots.map((s) => ({
    ...s,
    fx: range(r, 0.07, 0.105),
    fy: range(r, 0.07, 0.105),
    px: r() * TAU,
    py: r() * TAU,
  }));
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    const u = h / 100;
    for (const s of moving) {
      const x = (s.x + 0.08 * Math.sin(t * s.fx + s.px)) * w + parX(0, u);
      const y = (s.y + 0.06 * Math.sin(t * s.fy * 1.3 + s.py)) * h + parY(0, u);
      stamp(ctx, bakedWash(s.color, s.a), x, y, s.r * Math.max(w, h), 1);
    }
  };
}

/**
 * A slow, drifting camera (in u): the scene floats a little, and near things
 * move more than far ones, so the layers separate and read as depth.
 * Updated once per frame by Backdrop.tsx before draw().
 */
const cam = { x: 0, y: 0 };
export function moveCamera(t: number) {
  // periods of about 40 to 70 s, two sines each so the path never quite repeats
  cam.x = 3 * Math.sin(t * 0.105) + 1 * Math.sin(t * 0.157 + 1.1);
  cam.y = 1.8 * Math.sin(t * 0.09 + 2.3) + 0.7 * Math.sin(t * 0.143);
}
/** parallax offset in pixels for depth z (0 far .. 1 near) */
const parX = (z: number, u: number) => cam.x * (0.15 + z) * u;
const parY = (z: number, u: number) => cam.y * (0.15 + z) * u;

/** Shared wind, in u per second: calm most of the time, with slow gusts. */
const wind = (t: number) => 0.9 * Math.sin(t * 0.045) + 0.5 * Math.sin(t * 0.11 + 1.3) + 0.35 * Math.max(0, Math.sin(t * 0.23 + 4)) ** 3;

// ---------- reusable systems ----------

/** Snow in three depths, drifting with the wind. */
function snowfall(r: Rand, n: [number, number, number], tint = "#ffffff", maxA = 1) {
  const layers = [
    { z: 0.2, size: 0.22, speed: 1.6, a: 0.5 },
    { z: 0.55, size: 0.42, speed: 3.2, a: 0.55 },
    { z: 1, size: 1.0, speed: 6.5, a: 0.22 },
  ];
  const flakes = layers.flatMap((L, i) =>
    Array.from({ length: n[i] }, () => ({
      x: r(),
      y: r(),
      z: L.z,
      size: L.size * range(r, 0.7, 1.35),
      speed: L.speed * range(r, 0.75, 1.25),
      a: L.a * range(r, 0.6, 1) * maxA,
      phase: r() * TAU,
      swayF: range(r, 0.15, 0.4),
      swayA: range(r, 0.4, 1.4) * (0.5 + L.z) * (i === 0 ? 0.5 : 1),
    })),
  );
  const img = softGlow(tint);
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => {
    const u = h / 100;
    const wnd = wind(t);
    for (const f of flakes) {
      f.y += (f.speed * dt) / 100;
      f.x += ((wnd * (0.4 + f.z) * dt) / 100) * (h / w);
      if (f.y > 1.04) {
        f.y = -0.04;
        f.x = Math.random();
      }
      if (f.x > 1.04) f.x -= 1.08;
      if (f.x < -0.04) f.x += 1.08;
      const sway = Math.sin(t * f.swayF * TAU + f.phase) + 0.3 * Math.sin(t * f.swayF * 2.3 * TAU + f.phase * 1.7);
      const x = f.x * w + sway * f.swayA * u + parX(f.z, u);
      stamp(ctx, img, x, f.y * h + parY(f.z, u), f.size * u * 2.2, f.a);
    }
  };
}

/** Out-of-focus lights drifting slowly and breathing. */
function bokehField(
  r: Rand,
  n: number,
  colors: string[],
  o: { y?: [number, number]; size?: [number, number]; a?: [number, number]; rise?: number } = {},
) {
  const items = Array.from({ length: n }, () => {
    const z = r();
    return {
      x: r(),
      y: range(r, ...(o.y ?? [0, 1])),
      r: lerp(...(o.size ?? [1.2, 7]), z * z),
      a: range(r, ...(o.a ?? [0.08, 0.2])) * (1.1 - z * 0.5),
      c: pick(r, colors),
      px: r() * TAU,
      py: r() * TAU,
      fx: range(r, 0.012, 0.03),
      fy: range(r, 0.01, 0.025),
      amp: range(r, 1, 3.5),
      breathF: range(r, 0.08, 0.22),
      breathP: r() * TAU,
      rise: (o.rise ?? 0) * range(r, 0.5, 1.2) * (0.4 + z),
      z,
      life: range(r, 18, 30),
      age: r() * 30,
    };
  });
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => {
    const u = h / 100;
    ctx.globalCompositeOperation = "lighter";
    for (const b of items) {
      // each light quietly appears, lives 18 to 30 s and dissolves, then
      // comes back somewhere else: the field changes without anything popping
      b.age += dt;
      if (b.age > b.life) {
        b.age = 0;
        b.x = Math.random();
        b.y = lerp(...(o.y ?? [0, 1]), Math.random());
      }
      const k = b.age / b.life;
      const life = smooth(clamp01(k / 0.15)) * smooth(clamp01((1 - k) / 0.15));
      if (b.rise) {
        b.y -= (b.rise * dt) / 100;
        // past the top of its band: start again at the bottom, fading in
        if (b.y < (o.y ? o.y[0] - 0.1 : -0.1)) {
          b.y = o.y ? o.y[1] : 1.1;
          b.x = Math.random();
          b.age = 0;
        }
      }
      const x = b.x * w + Math.sin(t * b.fx * TAU + b.px) * b.amp * u + parX(b.z, u);
      const y = b.y * h + Math.sin(t * b.fy * TAU + b.py) * b.amp * u + parY(b.z, u);
      const breath = 0.65 + 0.35 * Math.sin(t * b.breathF * TAU + b.breathP);
      stamp(ctx, bokehDisc(b.c), x, y, b.r * u, b.a * breath * life);
    }
    ctx.globalCompositeOperation = "source-over";
  };
}

/** Now and then a soft point of light blooms (1.2 s, eased) and fades away (2.5 s). */
function sparkles(r: Rand, n: number, color: string, area: { y: [number, number] }) {
  const RISE = 1.2;
  const FALL = 2.5;
  const items = Array.from({ length: n }, () => ({ x: r(), y: range(r, ...area.y), period: range(r, 10, 20), phase: r(), size: range(r, 1.4, 2.6) }));
  const img = glow(color);
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    const u = h / 100;
    ctx.globalCompositeOperation = "lighter";
    for (const s of items) {
      const sec = ((t / s.period + s.phase) % 1) * s.period;
      if (sec > RISE + FALL) {
        // off: pick the next spot while nothing shows
        s.x = Math.random();
        s.y = lerp(area.y[0], area.y[1], Math.random());
        continue;
      }
      const k = sec < RISE ? 1 - (1 - sec / RISE) ** 3 : (1 - (sec - RISE) / FALL) ** 2;
      stamp(ctx, img, s.x * w + parX(0.5, u), s.y * h + parY(0.5, u), s.size * u * (0.8 + 0.4 * k), 0.18 * k);
    }
    ctx.globalCompositeOperation = "source-over";
  };
}

// ---------- scenes ----------

function christmas(): Scene {
  const r = rng(101);
  const bg = washes([
    { x: 0, y: 1, r: 0.6, color: "#ffaa55", a: 0.07 },
    { x: 1, y: 0, r: 0.5, color: "#ff5f5f", a: 0.05 },
    { x: 0.55, y: 1.1, r: 0.5, color: "#55cc88", a: 0.04 },
  ]);
  // Two garlands of fairy lights across the top, out of focus by different amounts.
  // Mostly warm white and gold, the odd red or green: hand-hung, not a pattern.
  const warm = () => {
    const x = r();
    return x < 0.08 ? "#ff6b6b" : x < 0.15 ? "#7fe0a0" : pick(r, ["#ffcf7a", "#ffcf7a", "#ffb45c", "#ffe2a8"]);
  };
  // Just under the top bar (which is translucent, so they glow through it too).
  const strings = [
    { y: 0.045, sag: 0.04, n: 22, depth: 0.25, swayA: 0.006 },
    { y: 0.07, sag: 0.03, n: 13, depth: 0.85, swayA: 0.01 },
  ];
  const bulbs = strings.flatMap((s, k) =>
    Array.from({ length: s.n }, (_, i) => ({
      k,
      f: (i + 0.5 + k * 0.3 + range(r, -0.35, 0.35)) / s.n,
      c: warm(),
      tw: range(r, 0.1, 0.3),
      tp: r() * TAU,
      jitter: range(r, 0.8, 1.2),
    })),
  );
  const field = bokehField(r, 12, ["#ffcf7a", "#ffb45c", "#ff7a7a", "#7fe0a0"], { y: [0.2, 1], size: [3, 7], a: [0.05, 0.11], rise: 0.25 });
  const snow = snowfall(r, [40, 20, 5], "#ffffff", 0.75);
  const glints = sparkles(r, 4, "#fff2d0", { y: [0.15, 0.9] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      field(ctx, w, h, t, dt);
      ctx.globalCompositeOperation = "lighter";
      for (const b of bulbs) {
        const s = strings[b.k];
        // the garland swings gently in the wind (~14 s), almost all in step like a
        // hanging rope, with only a slight lag along it
        const sway = Math.sin(t * 0.45 + b.k * 1.7 - b.f * 0.15 * Math.PI) * s.swayA + wind(t) * 0.002;
        const x = lerp(-0.06, 1.06, b.f) * w + parX(s.depth, u);
        const y = (s.y + 4 * b.f * (1 - b.f) * (s.sag + sway)) * h + parY(s.depth, u);
        // a slow swell of light travels along each garland (one pass every ~20 s,
        // the two strings out of step), with a faint twinkle of each bulb on top
        const wave = 0.5 + 0.5 * Math.sin(b.f * TAU * 1.3 - t * 0.31 + b.k * 2.1);
        const tw = 0.4 + 0.45 * wave * wave + 0.15 * Math.sin(t * b.tw * TAU + b.tp);
        const rad = lerp(0.9, 3.2, s.depth) * u * b.jitter;
        stamp(ctx, bokehDisc(b.c), x, y, rad, lerp(0.28, 0.12, s.depth) * tw);
        stamp(ctx, glow(b.c), x, y, rad * 2.6, 0.05 * tw);
      }
      ctx.globalCompositeOperation = "source-over";
      snow(ctx, w, h, t, dt);
      glints(ctx, w, h, t);
    },
  };
}

function winter(): Scene {
  const r = rng(202);
  const bg = washes([
    { x: 0.1, y: 0, r: 0.6, color: "#8cbcff", a: 0.06 },
    { x: 1, y: 1, r: 0.6, color: "#cfe3ff", a: 0.04 },
    { x: 0.5, y: 1.15, r: 0.55, color: "#dfefff", a: 0.05 },
  ]);
  const ribbons = [
    { base: 0.3, amp: 0.05, k: 1.3, speed: 0.012, hgt: 0.22, color: "#5fe0b8", a: 0.04, p: 0 },
    { base: 0.25, amp: 0.04, k: 2.1, speed: -0.009, hgt: 0.16, color: "#8f7cff", a: 0.028, p: 2 },
    { base: 0.34, amp: 0.035, k: 2.9, speed: 0.016, hgt: 0.12, color: "#6fd6ff", a: 0.02, p: 4 },
  ];
  const snow = snowfall(r, [80, 34, 8], "#f2f8ff");
  const aurora = canvas(160, 100);
  const glints = sparkles(r, 3, "#e8f2ff", { y: [0.3, 0.95] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      bg(ctx, w, h, t);
      // aurora: curtains that slowly ripple and brighten in waves. Drawn small
      // at 5x strength, then scaled up at 1/5: one rounding step instead of
      // hundreds of faint additive ones (no plateaus or stripes), and cheaper.
      const aw = aurora.width;
      const ah = aurora.height;
      const a = aurora.getContext("2d")!;
      a.clearRect(0, 0, aw, ah);
      a.globalCompositeOperation = "lighter";
      const step = aw / 80;
      for (const R of ribbons) {
        const img = auroraStrip(R.color);
        for (let x = -step; x < aw + step; x += step) {
          const nx = x / aw;
          const y =
            (R.base +
              R.amp * (0.6 * Math.sin(nx * R.k * TAU + t * R.speed * TAU + R.p) + 0.4 * Math.sin(nx * R.k * 2.3 + t * R.speed * 1.7 * TAU))) *
            ah;
          const pulse = 0.5 + 0.5 * Math.sin(nx * 9 - t * 0.21 + R.p) * Math.sin(nx * 3.1 + t * 0.07);
          const edge = smooth(clamp01(nx * 4)) * smooth(clamp01((1 - nx) * 4));
          a.globalAlpha = Math.min(1, 5 * R.a * (0.25 + 0.75 * pulse) * edge);
          const hh = R.hgt * ah * (0.8 + 0.4 * pulse);
          a.drawImage(img, x - step, y - hh, step * 3, hh);
        }
      }
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = 0.2;
      ctx.drawImage(aurora, parX(0.1, h / 100), parY(0.1, h / 100), w, h);
      ctx.globalCompositeOperation = "source-over";
      snow(ctx, w, h, t, dt);
      glints(ctx, w, h, t);
    },
  };
}

type QuietLight = { x: number; y: number; z: number; r: number; a: number; c: string; age: number; life: number; ph: number; px: number; py: number; band: 0 | 1 };

/**
 * The quiet seasons: no objects, only a few out-of-focus lights in the
 * season's colours, over one wash whose hue sets the season at a glance.
 * Each season has its own abstract motion (a breeze, a shimmer, a sway...)
 * but never a symbol. A little denser in the strip under the top bar, which
 * is always visible.
 */
function quiet(
  seed: number,
  o: {
    colors: string[];
    wash: { x: number; y: number; color: string; a?: number };
    /** travel in u per second, may change with time */
    drift: (t: number) => [number, number];
    /** extra offset in u: the season's signature motion */
    motion?: (t: number, b: QuietLight) => [number, number];
    /** lights come in close pairs that travel together */
    pairs?: boolean;
    life?: [number, number];
    /** share of a life spent fading in, and again fading out */
    ramp?: number;
  },
): Scene {
  const r = rng(seed);
  const bg = washes([{ x: o.wash.x, y: o.wash.y, color: o.wash.color, r: 0.7, a: o.wash.a ?? 0.08 }]);
  const life = o.life ?? [18, 30];
  const ramp = o.ramp ?? 0.15;
  const place = (b: QuietLight) => {
    b.x = Math.random();
    b.y = b.band === 0 ? lerp(0.06, 0.12, Math.random()) : lerp(0.15, 0.95, Math.random());
  };
  const make = (band: 0 | 1, i: number): QuietLight => {
    const z = r();
    return {
      x: r(),
      y: band === 0 ? range(r, 0.06, 0.12) : range(r, 0.15, 0.95),
      z,
      r: band === 0 ? range(r, 3, 6) : range(r, 4, 9),
      a: band === 0 ? range(r, 0.12, 0.2) : range(r, 0.06, 0.12),
      c: pick(r, o.colors),
      age: (i / 7) * life[1],
      life: range(r, ...life),
      ph: r() * TAU,
      px: r() * TAU,
      py: r() * TAU,
      band,
    };
  };
  const lights = [...Array.from({ length: 6 }, (_, i) => make(0, i)), ...Array.from({ length: 7 }, (_, i) => make(1, i))];
  // a twin follows each light a few u away, sharing its life
  const twins = o.pairs ? lights.map(() => ({ dx: range(r, -3, 3), dy: range(r, -2, 2), k: range(r, 0.5, 0.8), c: pick(r, o.colors) })) : null;
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      const [vx, vy] = o.drift(t);
      ctx.globalCompositeOperation = "lighter";
      lights.forEach((b, i) => {
        b.age += dt;
        if (b.age > b.life) {
          b.age = 0;
          place(b);
        }
        const k = b.age / b.life;
        const fade = smooth(clamp01(k / ramp)) * smooth(clamp01((1 - k) / ramp));
        const sp = 0.6 + 0.8 * b.z;
        b.x += ((vx * sp * dt) / 100) * (h / w);
        b.y += (vy * sp * dt) / 100;
        if (b.x > 1.1) b.x -= 1.2;
        if (b.x < -0.1) b.x += 1.2;
        const [mx, my] = o.motion ? o.motion(t, b) : [0, 0];
        const x = b.x * w + (Math.sin(t * 0.02 * TAU + b.px) * 1.5 + mx) * u + parX(b.z, u);
        const y = b.y * h + (Math.sin(t * 0.017 * TAU + b.py) * 1.5 + my) * u + parY(b.z, u);
        const breath = 0.65 + 0.35 * Math.sin(t * 0.12 * TAU + b.ph);
        stamp(ctx, bokehDisc(b.c), x, y, b.r * u, b.a * breath * fade);
        if (twins) {
          const tw = twins[i];
          stamp(ctx, bokehDisc(tw.c), x + tw.dx * u, y + tw.dy * u, b.r * u * tw.k, b.a * breath * fade * 0.8);
        }
      });
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/** Rose and wine, rising; the lights drift in quiet pairs. */
const valentine = () =>
  quiet(303, { colors: ["#e7869a", "#c96f8a", "#f0b3b8"], wash: { x: 0, y: 1, color: "#b8506a" }, drift: () => [0, -0.4], pairs: true });

/** Fresh green with the odd blush, carried on a breeze that comes in gusts. */
const spring = () =>
  quiet(404, {
    colors: ["#bfe3cf", "#d8ecc0", "#bfe3cf", "#f2cdd6"],
    wash: { x: 0, y: 0, color: "#9fd4b8" },
    drift: (t) => [0.3 + 0.5 * wind(t), 0.15],
  });

/** Pale gold with one cool accent, hardly travelling, shimmering like air over warm ground. */
const summer = () =>
  quiet(505, {
    colors: ["#ffe3a3", "#fff0cc", "#ffe3a3", "#fff0cc", "#ffe3a3", "#8fd0d8"],
    wash: { x: 1, y: 0, color: "#ffcf70", a: 0.09 },
    drift: () => [0.1, 0],
    motion: (t, b) => [Math.sin(t * 0.6 + b.y * 8) * 0.6, 0],
  });

/** Copper and oxblood, falling slowly with a pendulum sway. */
const autumn = () =>
  quiet(606, {
    colors: ["#e0904a", "#c0623a", "#f2b866"],
    wash: { x: 1, y: 1, color: "#c8602e" },
    drift: () => [0.35, 0.45],
    motion: (t, b) => [Math.sin(t * 1.0 + b.ph) * 2, 0],
  });

/** Moon-silver and violet with a rare ember, rising; lights loom up slowly and recede. */
const halloween = () =>
  quiet(707, {
    colors: ["#c8d0e8", "#9a8ad0", "#c8d0e8", "#9a8ad0", "#c8d0e8", "#9a8ad0", "#c8d0e8", "#e08a4a"],
    wash: { x: 0, y: 0, color: "#6a58b0" },
    drift: () => [0, -0.3],
    life: [30, 45],
    ramp: 0.3,
  });

export const SCENES: Record<ThemeKey, () => Scene> = { christmas, winter, valentine, spring, summer, autumn, halloween };
