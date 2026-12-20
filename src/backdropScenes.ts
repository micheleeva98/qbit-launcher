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

/** Cherry blossom petal (notched tip), lighter at the base. */
function petal(color: string) {
  return cached("petal" + color, () => {
    const c = canvas(64, 64);
    const g = c.getContext("2d")!;
    g.translate(32, 32);
    const s = 26;
    g.beginPath();
    g.moveTo(0, s);
    g.bezierCurveTo(0.95 * s, 0.45 * s, 0.75 * s, -0.75 * s, 0.16 * s, -s);
    g.lineTo(0, -0.78 * s);
    g.lineTo(-0.16 * s, -s);
    g.bezierCurveTo(-0.75 * s, -0.75 * s, -0.95 * s, 0.45 * s, 0, s);
    g.closePath();
    const gr = g.createLinearGradient(0, s, 0, -s);
    gr.addColorStop(0, rgba("#fff6fa", 1));
    gr.addColorStop(0.6, rgba(color, 1));
    gr.addColorStop(1, rgba(color, 0.9));
    g.fillStyle = gr;
    g.fill();
    return c;
  });
}

/** A petal already out of focus, for the ones passing right in front of the lens. */
function blurredPetal(color: string) {
  return cached("bpetal" + color, () => {
    const c = canvas(64, 64);
    const g = c.getContext("2d")!;
    g.filter = "blur(3px)";
    g.drawImage(petal(color), 8, 8, 48, 48);
    return c;
  });
}

/** Vertical strip for a band of mist: dense in the middle, clear at both edges. */
function mistStrip(color: string) {
  return cached("mist" + color, () => {
    const c = canvas(4, 128);
    const g = c.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, rgba(color, 0));
    gr.addColorStop(0.3, rgba(color, 0.5));
    gr.addColorStop(0.5, rgba(color, 1));
    gr.addColorStop(0.7, rgba(color, 0.5));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 4, 128);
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
 * Large, soft colour washes in the corners. Each one wanders on its own slow
 * path (60 to 90 s, never quite repeating) and breathes in brightness, out of
 * step with the others: the light of the whole scene shifts, very slowly.
 */
function washes(spots: { x: number; y: number; r: number; color: string; a: number }[]) {
  const r = rng(spots.length * 7919 + Math.round(spots[0].x * 100));
  const moving = spots.map((s) => ({
    ...s,
    fx: range(r, 0.07, 0.105),
    fy: range(r, 0.07, 0.105),
    px: r() * TAU,
    py: r() * TAU,
    bf: range(r, 0.16, 0.25),
    bp: r() * TAU,
  }));
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => {
    const u = h / 100;
    for (const s of moving) {
      const x = (s.x + 0.08 * Math.sin(t * s.fx + s.px)) * w + parX(0, u);
      const y = (s.y + 0.06 * Math.sin(t * s.fy * 1.3 + s.py)) * h + parY(0, u);
      const breath = 0.75 + 0.25 * Math.sin(t * s.bf + s.bp);
      stamp(ctx, washSprite(s.color), x, y, s.r * Math.max(w, h), s.a * breath);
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
function snowfall(
  r: Rand,
  n: [number, number, number],
  tint = "#ffffff",
  maxA = 1,
  /** another flake (a petal), a size factor, more wind, and a flutter (it turns as it falls) */
  o: {
    sprite?: (r: Rand) => HTMLCanvasElement;
    /** the near layer: its own (pre-blurred) sprite and alpha */
    near?: { sprite: (r: Rand) => HTMLCanvasElement; a: number };
    size?: number;
    wind?: number;
    flutter?: boolean;
  } = {},
) {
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
      flutF: range(r, 0.3, 0.5),
      rot: r() * TAU,
      img: i === 2 && o.near ? o.near.sprite(r) : o.sprite ? o.sprite(r) : softGlow(tint),
    })),
  );
  if (o.near) for (const f of flakes) if (f.z === 1) f.a = o.near.a * range(r, 0.8, 1.1);
  const sizeK = o.size ?? 1;
  const windK = o.wind ?? 1;
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => {
    const u = h / 100;
    const wnd = wind(t);
    for (const f of flakes) {
      f.y += (f.speed * dt) / 100;
      f.x += ((wnd * windK * (0.4 + f.z) * dt) / 100) * (h / w);
      if (f.y > 1.04) {
        f.y = -0.04;
        f.x = Math.random();
      }
      if (f.x > 1.04) f.x -= 1.08;
      if (f.x < -0.04) f.x += 1.08;
      const sway = Math.sin(t * f.swayF * TAU + f.phase) + 0.3 * Math.sin(t * f.swayF * 2.3 * TAU + f.phase * 1.7);
      const x = f.x * w + sway * f.swayA * u + parX(f.z, u);
      const y = f.y * h + parY(f.z, u);
      const rad = f.size * u * 2.2 * sizeK;
      if (o.flutter) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(f.rot + sway * 0.6);
        ctx.scale(0.3 + 0.7 * (0.5 + 0.5 * Math.cos(t * f.flutF * TAU + f.phase)), 1);
        ctx.globalAlpha = f.a;
        ctx.drawImage(f.img, -rad, -rad, rad * 2, rad * 2);
        ctx.restore();
      } else stamp(ctx, f.img, x, y, rad, f.a);
    }
  };
}

/** Out-of-focus lights drifting slowly and breathing. */
function bokehField(
  r: Rand,
  n: number,
  colors: string[],
  /** flicker: a candle-like ±8% flicker at this many Hz (min, max) */
  o: { y?: [number, number]; size?: [number, number]; a?: [number, number]; rise?: number; flicker?: [number, number] } = {},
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
      flF: o.flicker ? range(r, ...o.flicker) : 0,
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
      let breath = 0.65 + 0.35 * Math.sin(t * b.breathF * TAU + b.breathP);
      if (b.flF) breath *= 1 + 0.08 * Math.sin(t * b.flF * TAU + b.px) * Math.sin(t * b.flF * 0.37 * TAU + b.py);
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
  const glints = sparkles(r, 3, "#e8f2ff", { y: [0.3, 0.95] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      bg(ctx, w, h, t);
      // aurora: curtains that slowly ripple and brighten in waves
      ctx.globalCompositeOperation = "lighter";
      const step = Math.max(2, w / 140);
      for (const R of ribbons) {
        const img = auroraStrip(R.color);
        for (let x = -step; x < w + step; x += step) {
          const nx = x / w;
          const y =
            (R.base +
              R.amp * (0.6 * Math.sin(nx * R.k * TAU + t * R.speed * TAU + R.p) + 0.4 * Math.sin(nx * R.k * 2.3 + t * R.speed * 1.7 * TAU))) *
            h;
          const pulse = 0.5 + 0.5 * Math.sin(nx * 9 - t * 0.21 + R.p) * Math.sin(nx * 3.1 + t * 0.07);
          const edge = smooth(clamp01(nx * 4)) * smooth(clamp01((1 - nx) * 4));
          ctx.globalAlpha = R.a * (0.25 + 0.75 * pulse) * edge;
          const hh = R.hgt * h * (0.8 + 0.4 * pulse);
          ctx.drawImage(img, x - step, y - hh, step * 3, hh);
        }
      }
      ctx.globalCompositeOperation = "source-over";
      snow(ctx, w, h, t, dt);
      glints(ctx, w, h, t);
    },
  };
}

/** Candlelight and champagne: a row of warm candle flames out of focus under the top bar, softer lights below, fine bubbles rising. */
function valentine(): Scene {
  const r = rng(303);
  const colors = ["#ffd2b0", "#ffd2b0", "#ffd2b0", "#ffd2b0", "#ffd2b0", "#ffd2b0", "#ffd2b0", "#f2a99a"];
  const candles = bokehField(r, 18, colors, { y: [0.05, 0.1], size: [1.6, 3.2], a: [0.14, 0.24], flicker: [0.8, 1.6] });
  const lights = bokehField(r, 10, colors, { y: [0.2, 0.4], size: [2.5, 5], a: [0.06, 0.12], rise: 0.15 });
  const fizz = Array.from({ length: 30 }, () => ({ x: r(), y: range(r, 0.2, 0.45), sp: range(r, 2, 3), ph: r() * TAU, sw: range(r, 0.3, 0.8) }));
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      candles(ctx, w, h, t, dt);
      lights(ctx, w, h, t, dt);
      // champagne: tiny bubbles rising through the gap, fading at its edges
      ctx.globalCompositeOperation = "lighter";
      for (const b of fizz) {
        b.y -= (b.sp * dt) / 100;
        if (b.y < 0.18) {
          b.y = 0.46;
          b.x = Math.random();
        }
        const edge = smooth(clamp01((b.y - 0.18) / 0.06)) * smooth(clamp01((0.46 - b.y) / 0.06));
        const x = b.x * w + Math.sin(t * b.sw * TAU + b.ph) * 0.6 * u + parX(0.5, u);
        stamp(ctx, softGlow("#ffe9c4"), x, b.y * h + parY(0.5, u), 0.3 * u * 2, 0.3 * edge);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/** Blossom fall: a defocused canopy of blossom across the top, petals fluttering down out of it in three depths. */
function spring(): Scene {
  const r = rng(404);
  const tones = ["#f5b3c4", "#ffe3ec"];
  const petals = snowfall(r, [24, 14, 6], "#ffe3ec", 1, {
    sprite: (r) => petal(pick(r, tones)),
    near: { sprite: (r) => blurredPetal(pick(r, tones)), a: 0.18 },
    size: 1.3,
    wind: 1.5,
    flutter: true,
  });
  const canopy = Array.from({ length: 14 }, (_, i) => ({
    f: (i + range(r, 0.1, 0.9)) / 14,
    y: range(r, 0.04, 0.1),
    rad: range(r, 3, 6),
    a: range(r, 0.06, 0.1),
    c: pick(r, ["#ffd1dc", "#ffe8ee"]),
    p: r() * TAU,
  }));
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      ctx.globalCompositeOperation = "lighter";
      for (const b of canopy) {
        // the branches sway gently together, like the garland
        const sway = Math.sin(t * 0.45 + b.f * 1.2) * 0.8 * u + wind(t) * 0.5 * u;
        const x = lerp(-0.03, 1.03, b.f) * w + sway + parX(0.3, u);
        const y = b.y * h + Math.sin(t * 0.3 + b.p) * 0.4 * u + parY(0.3, u);
        stamp(ctx, bokehDisc(b.c), x, y, b.rad * u, b.a * (0.85 + 0.15 * Math.sin(t * 0.2 + b.p)));
      }
      ctx.globalCompositeOperation = "source-over";
      petals(ctx, w, h, t, dt);
    },
  };
}

/** Fireflies at dusk: soft points that wander and blink, out of step; the nearest ones only a warm blur. */
function summer(): Scene {
  const r = rng(505);
  const bg = washes([{ x: 1, y: 0, r: 0.5, color: "#ffb066", a: 0.05 }]);
  const flies = Array.from({ length: 34 }, () => {
    const q = r();
    const y = q < 0.6 ? range(r, 0.2, 0.4) : q < 0.8 ? range(r, 0.05, 0.1) : range(r, 0.45, 0.95);
    return {
      x: r(),
      y,
      c: r() < 0.8 ? "#ffe48a" : "#d9ff8c",
      core: range(r, 0.35, 0.6),
      ax: range(r, 4, 9),
      ay: range(r, 3, 6),
      fx: range(r, 0.07, 0.12),
      fy: range(r, 0.07, 0.12),
      px: r() * TAU,
      py: r() * TAU,
      dark: range(r, 3, 7),
      phase: r() * 10,
      z: r(),
      disc: range(r, 3, 5),
    };
  });
  // blink: 0.8 s in, 0.5 s hold, 1.5 s out, then dark for a few seconds
  const blink = (s: number) => (s < 0.8 ? smooth(s / 0.8) : s < 1.3 ? 1 : s < 2.8 ? 1 - smooth((s - 1.3) / 1.5) : 0);
  return {
    opacity: 1,
    draw(ctx, w, h, t) {
      const u = h / 100;
      bg(ctx, w, h, t);
      ctx.globalCompositeOperation = "lighter";
      for (const f of flies) {
        const k = blink((t + f.phase) % (2.8 + f.dark));
        if (k <= 0.01) continue;
        const x = f.x * w + (Math.sin(t * f.fx * TAU + f.px) + 0.3 * Math.sin(t * f.fx * 2.7 * TAU + f.py)) * f.ax * u + parX(f.z, u);
        const y = f.y * h + Math.sin(t * f.fy * TAU + f.py) * f.ay * u + parY(f.z, u);
        if (f.z > 0.7) {
          stamp(ctx, bokehDisc(f.c), x, y, f.disc * u, 0.1 * k);
          continue;
        }
        stamp(ctx, glow(f.c), x, y, 4.5 * u, 0.08 * k);
        stamp(ctx, softGlow(f.c), x, y, f.core * u * 2, 0.9 * k);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/** A rainy autumn evening: warm city lights out of focus, rain slanting across them. */
function autumn(): Scene {
  const r = rng(606);
  const warm = ["#ffb45c", "#ffb45c", "#ffd08a", "#ffd08a", "#ff7a4a", "#dfe8f0"];
  const street = bokehField(r, 22, warm, { y: [0.24, 0.38], size: [2.5, 6], a: [0.07, 0.14] });
  const high = bokehField(r, 6, warm, { y: [0.05, 0.1], size: [2, 4], a: [0.08, 0.14] });
  const drops = Array.from({ length: 45 }, (_, i) => ({ x: r(), y: r(), len: range(r, 5, 8), band: i % 3, sp: range(r, 35, 45) }));
  const bandA = [0.16, 0.2, 0.24];
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      street(ctx, w, h, t, dt);
      high(ctx, w, h, t, dt);
      // rain, slanted ~10 degrees by the wind; one path per brightness
      const slant = 0.17 + wind(t) * 0.03;
      ctx.strokeStyle = "#c9d6e2";
      ctx.lineWidth = 1.5;
      ctx.lineCap = "round";
      for (const d of drops) {
        d.y += (d.sp * dt) / 100;
        d.x += ((d.sp * slant * dt) / 100) * (h / w);
        if (d.y > 1.08) {
          d.y = -0.08;
          d.x = Math.random() * 1.1 - 0.1;
        }
        if (d.x > 1.05) d.x -= 1.1;
      }
      for (let b = 0; b < 3; b++) {
        ctx.globalAlpha = bandA[b];
        ctx.beginPath();
        for (const d of drops) {
          if (d.band !== b) continue;
          const x = d.x * w + parX(0.8, u);
          const y = d.y * h + parY(0.8, u);
          const L = d.len * u;
          ctx.moveTo(x, y);
          ctx.lineTo(x - L * slant, y - L);
        }
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    },
  };
}

/** Embers drifting up through bands of night mist, flickering in and out. */
function halloween(): Scene {
  const mist = [
    { y: 0.24, k: 1.2, p: 0, a: 0.05 },
    { y: 0.31, k: 1.7, p: 2, a: 0.04 },
    { y: 0.37, k: 0.9, p: 4, a: 0.035 },
  ];
  const rand = Math.random;
  type Ember = { x: number; y: number; age: number; life: number; sp: number; core: number; a: number; c: string; ph: number; fl: number; z: number };
  const spawn = (e: Partial<Ember>, initial: boolean): Ember =>
    Object.assign(e, {
      x: rand(),
      y: range(rand, 0.15, 0.95),
      age: initial ? rand() * 8 : 0,
      life: range(rand, 6, 10),
      sp: range(rand, 3, 6),
      core: range(rand, 0.3, 0.6),
      a: range(rand, 0.5, 0.8),
      c: rand() < 0.75 ? "#ff8a2a" : "#ffc070",
      ph: rand() * TAU,
      fl: range(rand, 6, 10),
      z: rand(),
    }) as Ember;
  const embers = Array.from({ length: 30 }, () => spawn({}, true));
  return {
    opacity: 1,
    blur: 4.5,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      // mist: soft bands sliding sideways, thickening and thinning along their length
      const step = Math.max(2, w / 140);
      for (const M of mist) {
        const img = mistStrip("#8c86a8");
        const slide = t * 0.006;
        for (let x = -step; x < w + step; x += step) {
          const nx = x / w;
          const dens = 0.5 + 0.5 * Math.sin((nx + slide) * M.k * TAU + M.p) * Math.sin((nx - slide * 0.6) * M.k * 2.3 + M.p);
          const y = (M.y + 0.01 * Math.sin((nx + slide) * 3 + M.p)) * h + parY(0.3, u);
          const hh = 0.1 * h * (0.8 + 0.3 * dens);
          ctx.globalAlpha = M.a * (0.35 + 0.65 * dens);
          ctx.drawImage(img, x - step + parX(0.3, u), y - hh / 2, step * 3, hh);
        }
      }
      ctx.globalCompositeOperation = "lighter";
      const wnd = wind(t);
      for (const e of embers) {
        e.age += dt;
        if (e.age > e.life || e.x < -0.05 || e.x > 1.05 || e.y < -0.05) {
          spawn(e, false);
          continue;
        }
        e.y -= (e.sp * dt) / 100;
        e.x += ((wnd * 0.6 * dt) / 100) * (h / w);
        const life = smooth(clamp01(e.age / 1.5)) * (1 - smooth(clamp01((e.age - e.life + 2.5) / 2.5)));
        const flick = 1 + 0.25 * Math.sin(t * e.fl * TAU * 0.5 + e.ph) * Math.sin(t * 2.3 + e.ph);
        const x = e.x * w + Math.sin(t * 0.2 * TAU + e.ph) * 4 * u * smooth(clamp01(e.age / e.life)) + parX(e.z, u);
        const y = e.y * h + parY(e.z, u);
        stamp(ctx, glow(e.c), x, y, 2.4 * u, 0.06 * life * flick);
        stamp(ctx, softGlow(e.c), x, y, e.core * u * 2, e.a * life * flick);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

export const SCENES: Record<ThemeKey, () => Scene> = { christmas, winter, valentine, spring, summer, autumn, halloween };
