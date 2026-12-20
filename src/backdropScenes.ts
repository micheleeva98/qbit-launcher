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

function heartPath(g: CanvasRenderingContext2D, s: number) {
  g.beginPath();
  g.moveTo(0, 0.38 * s);
  g.bezierCurveTo(-0.62 * s, -0.02 * s, -0.42 * s, -0.62 * s, 0, -0.26 * s);
  g.bezierCurveTo(0.42 * s, -0.62 * s, 0.62 * s, -0.02 * s, 0, 0.38 * s);
  g.closePath();
}

/** Heart with a soft glow around it. */
function heart(color: string) {
  return cached("heart" + color, () => {
    const c = canvas(128, 128);
    const g = c.getContext("2d")!;
    g.translate(64, 68);
    g.shadowColor = rgba(color, 0.9);
    g.shadowBlur = 22;
    const gr = g.createRadialGradient(-10, -14, 4, 0, 0, 60);
    gr.addColorStop(0, rgba("#ffffff", 0.9));
    gr.addColorStop(0.35, rgba(color, 0.95));
    gr.addColorStop(1, rgba(color, 0.8));
    g.fillStyle = gr;
    heartPath(g, 80);
    g.fill();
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

/** Autumn leaf: an oval leaf or a five-lobed maple, with a vein. */
function leaf(color: string, maple: boolean) {
  return cached(`leaf${color}${maple}`, () => {
    const c = canvas(96, 96);
    const g = c.getContext("2d")!;
    g.translate(48, 48);
    const s = 40;
    g.beginPath();
    if (maple) {
      for (let i = 0; i <= 200; i++) {
        const a = (i / 200) * TAU - Math.PI / 2;
        // five pointed lobes, the top one longest
        const lobes = Math.pow(Math.abs(Math.cos(2.5 * (a + Math.PI / 2))), 0.7);
        const top = 1 + 0.15 * Math.max(0, -Math.sin(a));
        const r = s * (0.45 + 0.5 * lobes) * top * (Math.sin(a) > 0.85 ? 0.55 : 1);
        const x = Math.cos(a) * r;
        const y = Math.sin(a) * r;
        if (i === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
    } else {
      g.moveTo(0, -s);
      g.bezierCurveTo(0.75 * s, -0.5 * s, 0.6 * s, 0.55 * s, 0, s);
      g.bezierCurveTo(-0.6 * s, 0.55 * s, -0.75 * s, -0.5 * s, 0, -s);
    }
    g.closePath();
    const gr = g.createLinearGradient(-s, -s, s, s);
    gr.addColorStop(0, rgba(color, 1));
    gr.addColorStop(1, mix(color, "#2a1206", 0.45));
    g.fillStyle = gr;
    g.fill();
    g.strokeStyle = rgba("#2a1206", 0.35);
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -s * 0.8);
    g.lineTo(0, s * 1.05);
    g.stroke();
    return c;
  });
}

function mix(a: string, b: string, k: number) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  const ch = (sh: number) => Math.round(lerp((pa >> sh) & 255, (pb >> sh) & 255, k));
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

function stamp(ctx: CanvasRenderingContext2D, img: CanvasImageSource, x: number, y: number, r: number, a: number) {
  if (a <= 0.003 || r <= 0) return;
  ctx.globalAlpha = Math.min(1, a);
  ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
}

/** A layer that only changes on resize (sky tints, haze, the moon, hills). */
function staticLayer(paint: (g: CanvasRenderingContext2D, w: number, h: number) => void) {
  let c: HTMLCanvasElement | null = null;
  let key = "";
  return (ctx: CanvasRenderingContext2D, w: number, h: number, _t?: number) => {
    if (key !== `${w}x${h}`) {
      key = `${w}x${h}`;
      c = canvas(w, h);
      paint(c.getContext("2d")!, w, h);
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(c!, 0, 0);
  };
}

/** Even radial falloff, full colour in the middle to clear at the rim. */
function washSprite(color: string) {
  return cached("wash" + color, () => {
    const c = canvas(256, 256);
    const g = c.getContext("2d")!;
    const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    gr.addColorStop(0, rgba(color, 1));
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
        if (b.y < -0.1) {
          b.y = 1.1;
          b.x = Math.random();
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

/** Things that fall with a pendulum swing and a 3D flip (petals, leaves). */
function tumblers(
  r: Rand,
  n: number,
  sprite: (r: Rand) => HTMLCanvasElement,
  o: { size: [number, number]; speed: [number, number]; a: [number, number]; swing: [number, number] },
) {
  const items = Array.from({ length: n }, () => {
    const z = r();
    return {
      img: sprite(r),
      x: r(),
      y: r(),
      z,
      size: lerp(...o.size, z),
      speed: lerp(...o.speed, z) * range(r, 0.8, 1.2),
      a: lerp(o.a[1], o.a[0], z) * range(r, 0.8, 1),
      swingF: range(r, 0.08, 0.16),
      swingA: range(r, ...o.swing),
      phase: r() * TAU,
      flipF: range(r, 0.1, 0.3),
      spin: range(r, -0.3, 0.3),
      rot0: r() * TAU,
    };
  });
  return (ctx: CanvasRenderingContext2D, w: number, h: number, t: number, dt: number) => {
    const u = h / 100;
    const wnd = wind(t);
    for (const p of items) {
      const phi = t * p.swingF * TAU + p.phase;
      // falls faster through the bottom of each swing, floats at the ends
      p.y += (p.speed * (0.55 + 0.45 * Math.abs(Math.cos(phi))) * dt) / 100;
      p.x += (((wnd * 1.4 + 0.6) * (0.5 + p.z) * dt) / 100) * (h / w);
      if (p.y > 1.06) {
        p.y = -0.06;
        p.x = Math.random() * 1.1 - 0.1;
      }
      if (p.x > 1.06) p.x -= 1.12;
      if (p.x < -0.06) p.x += 1.12;
      const x = p.x * w + Math.sin(phi) * p.swingA * u + parX(p.z, u);
      const y = p.y * h + parY(p.z, u);
      const s = p.size * u;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(p.rot0 + Math.cos(phi) * 0.7 + t * p.spin);
      ctx.scale(0.25 + 0.75 * Math.abs(Math.cos(t * p.flipF * TAU + p.phase)), 1);
      ctx.globalAlpha = p.a;
      ctx.drawImage(p.img, -s, -s, s * 2, s * 2);
      ctx.restore();
    }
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

function valentine(): Scene {
  const r = rng(303);
  const bg = washes([
    { x: 0, y: 0, r: 0.6, color: "#ff5a8c", a: 0.07 },
    { x: 1, y: 1, r: 0.6, color: "#ff8cb4", a: 0.06 },
  ]);
  const field = bokehField(r, 16, ["#ff6b9a", "#ff9ec1", "#ffc2d6", "#ff4f6d"], { size: [1.5, 8], a: [0.06, 0.14], rise: 0.6 });
  const hearts = Array.from({ length: 9 }, () => {
    const z = r();
    return {
      x: r(),
      y: r(),
      size: lerp(1.6, 4.5, z),
      speed: lerp(0.9, 2.2, z),
      a: lerp(0.3, 0.14, z),
      c: pick(r, ["#ff6b9a", "#ff8fb1", "#ff4f6d", "#ffb3c9"]),
      ph: r() * TAU,
      swayF: range(r, 0.05, 0.1),
      beat: range(r, 4.5, 7),
    };
  });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      field(ctx, w, h, t, dt);
      for (const p of hearts) {
        p.y -= (p.speed * dt) / 100;
        if (p.y < -0.08) {
          p.y = 1.08;
          p.x = Math.random();
        }
        const x = p.x * w + Math.sin(t * p.swayF * TAU + p.ph) * 3 * u + parX(0.6, u);
        // a soft double heartbeat every few seconds
        const bp = ((t + p.ph) % p.beat) / p.beat;
        const beat = 1 + 0.06 * Math.exp(-((bp - 0.05) ** 2) / 0.0004) + 0.04 * Math.exp(-((bp - 0.12) ** 2) / 0.0004);
        // fade in from the bottom, out towards the top
        const fade = smooth(clamp01((1.08 - p.y) * 5)) * smooth(clamp01(p.y * 4));
        const s = p.size * u * beat;
        ctx.save();
        ctx.translate(x, p.y * h + parY(0.6, u));
        ctx.rotate(Math.sin(t * p.swayF * TAU + p.ph + 1) * 0.25);
        ctx.globalAlpha = p.a * fade;
        ctx.drawImage(heart(p.c), -s, -s, s * 2, s * 2);
        ctx.restore();
      }
    },
  };
}

function spring(): Scene {
  const r = rng(404);
  const bg = washes([
    { x: 0, y: 0, r: 0.6, color: "#ffb0d4", a: 0.06 },
    { x: 1, y: 1, r: 0.6, color: "#a8ecb8", a: 0.05 },
    { x: 0.9, y: 0, r: 0.4, color: "#fff2b3", a: 0.04 },
  ]);
  const petals = tumblers(r, 24, (r) => petal(pick(r, ["#ffc4dc", "#ffd9e8", "#ffadcf", "#fbe3ee"])), {
    size: [0.7, 1.8],
    speed: [2, 5],
    a: [0.22, 0.5],
    swing: [2, 5],
  });
  const motes = bokehField(r, 14, ["#fff6c8", "#ffe0f0"], { size: [0.3, 1.2], a: [0.12, 0.3] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      // light shafts from the top right, slowly breathing
      ctx.globalCompositeOperation = "lighter";
      for (let i = 0; i < 4; i++) {
        const a = 0.025 * (0.5 + 0.5 * Math.sin(t * (0.05 + i * 0.013) + i * 1.7));
        ctx.save();
        ctx.translate(w * (0.95 - i * 0.07) + parX(0.1, u), -5 * u);
        ctx.rotate(0.5 + i * 0.09 + Math.sin(t * 0.03 + i) * 0.02);
        const gr = ctx.createLinearGradient(-6 * u, 0, 6 * u, 0);
        gr.addColorStop(0, "rgba(255,240,210,0)");
        gr.addColorStop(0.5, "rgba(255,240,210,1)");
        gr.addColorStop(1, "rgba(255,240,210,0)");
        ctx.fillStyle = gr;
        ctx.globalAlpha = a;
        ctx.fillRect(-6 * u, 0, 12 * u, h * 1.2);
        ctx.restore();
      }
      ctx.globalCompositeOperation = "source-over";
      motes(ctx, w, h, t, dt);
      petals(ctx, w, h, t, dt);
    },
  };
}

/** Golden hour over a calm sea: no props, only light on water. */
function summer(): Scene {
  const r = rng(505);
  const horizon = 0.6;
  const sunX = 0.7;
  const bg = staticLayer((g, w, h) => {
    const H = horizon * h;
    // warm sky just above the horizon
    let gr = g.createLinearGradient(0, H - 0.35 * h, 0, H);
    gr.addColorStop(0, "rgba(255,150,90,0)");
    gr.addColorStop(1, "rgba(255,150,90,0.06)");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, H);
    gr = g.createRadialGradient(sunX * w, H, 0, sunX * w, H, 0.55 * w);
    gr.addColorStop(0, "rgba(255,190,120,0.16)");
    gr.addColorStop(1, "rgba(255,170,100,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    // the sea, deepening towards you, fading into the app at the bottom
    gr = g.createLinearGradient(0, H, 0, h);
    gr.addColorStop(0, "rgba(70,140,170,0.07)");
    gr.addColorStop(0.5, "rgba(30,90,120,0.05)");
    gr.addColorStop(1, "rgba(20,60,85,0)");
    g.fillStyle = gr;
    g.fillRect(0, H, w, h - H);
    // a hairline of light on the horizon
    gr = g.createLinearGradient(0, 0, w, 0);
    gr.addColorStop(0, "rgba(255,210,160,0)");
    gr.addColorStop(sunX, "rgba(255,210,160,0.14)");
    gr.addColorStop(1, "rgba(255,210,160,0)");
    g.fillStyle = gr;
    g.fillRect(0, H - 0.6, w, 1.2);
  });
  const glints = Array.from({ length: 110 }, () => {
    const d = Math.pow(r(), 1.5);
    return { d, off: r() - 0.5, f: range(r, 0.15, 0.5), p: r() * TAU, drift: range(r, 0.01, 0.03), len: range(r, 0.6, 1.4) };
  });
  const swells = Array.from({ length: 6 }, (_, i) => ({ s: i / 6, wob: r() * TAU }));
  const clouds = Array.from({ length: 3 }, (_, i) => ({ x: r(), y: range(r, 0.3, 0.48), w: range(r, 18, 30), hgt: range(r, 1.4, 2.4), sp: range(r, 0.002, 0.004), a: 0.09 - i * 0.02 }));
  return {
    opacity: 1,
    blur: 4.5,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      const H = horizon * h;
      bg(ctx, w, h, t);
      ctx.globalCompositeOperation = "lighter";
      // the sun, half set, breathing very slowly
      const breathe = 0.85 + 0.15 * Math.sin(t * 0.12);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, H);
      ctx.clip();
      stamp(ctx, glow("#ffc98a"), sunX * w, H + 1.2 * u, 16 * u, 0.16 * breathe);
      stamp(ctx, glow("#ffe2b8"), sunX * w, H + 1.5 * u, 5 * u, 0.28);
      ctx.restore();
      // clouds lit from below
      for (const c of clouds) {
        c.x = (c.x + c.sp * dt * 0.1) % 1.3;
        ctx.globalAlpha = c.a;
        ctx.drawImage(glow("#ffb98a"), (c.x - 0.15) * w, c.y * h, c.w * u, c.hgt * u);
      }
      // the sun's path on the water: short streaks that twinkle and drift
      const sea = h - H;
      for (const g of glints) {
        const y = H + 0.4 * u + g.d * sea * 0.85;
        const spread = (0.025 + g.d * 0.22) * w;
        const x = sunX * w + g.off * spread * 2 + Math.sin(t * g.drift * TAU + g.p) * spread * 0.15;
        const tw = Math.max(0, Math.sin(t * g.f * TAU + g.p)) ** 3;
        const near = 1 - Math.abs(g.off) * 1.6;
        const a = 0.5 * tw * near * (1 - g.d * 0.5);
        if (a <= 0.01) continue;
        const L = (0.5 + g.d * 2.6) * u * g.len;
        const th = (0.35 + g.d * 0.6) * u;
        ctx.globalAlpha = a;
        ctx.drawImage(glow("#ffe3b0"), x - L, y - th, L * 2, th * 2);
      }
      // long, slow swells rolling towards you
      ctx.globalCompositeOperation = "source-over";
      for (const s of swells) {
        s.s += dt * 0.012;
        if (s.s > 1) s.s -= 1;
        const y = H + s.s * s.s * sea * 0.9;
        const a = 0.035 * Math.sin(Math.PI * s.s);
        ctx.strokeStyle = `rgba(190,225,240,${a})`;
        ctx.lineWidth = (0.1 + s.s * 0.35) * u;
        ctx.beginPath();
        for (let x = 0; x <= w; x += w / 40) {
          const yy = y + Math.sin(x / w * 9 + s.wob + t * 0.1) * (0.2 + s.s) * u * 0.5;
          if (x === 0) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
    },
  };
}

function autumn(): Scene {
  const r = rng(606);
  const bg = washes([
    { x: 1, y: 0, r: 0.6, color: "#ff9a40", a: 0.08 },
    { x: 0, y: 1, r: 0.6, color: "#c85a28", a: 0.06 },
  ]);
  const colors = ["#e8832f", "#c9542a", "#d9a03b", "#a8432a", "#e0b04a"];
  const leaves = tumblers(r, 16, (r) => leaf(pick(r, colors), r() < 0.55), { size: [1.3, 2.8], speed: [2.2, 5], a: [0.2, 0.42], swing: [2.5, 6] });
  const motes = bokehField(r, 14, ["#ffd08a", "#ffb060"], { size: [0.3, 1.3], a: [0.1, 0.25] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      bg(ctx, w, h, t);
      motes(ctx, w, h, t, dt);
      leaves(ctx, w, h, t, dt);
    },
  };
}

/** Full moon behind passing clouds, a bat now and then, mist, two jack-o'-lanterns. */
function halloween(): Scene {
  const r = rng(707);
  const moon = { x: 0.8, y: 0.24, r: 6 };
  const bg = staticLayer((g, w, h) => {
    const u = h / 100;
    let gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, "rgba(70,40,120,0.12)");
    gr.addColorStop(0.6, "rgba(40,25,70,0.04)");
    gr.addColorStop(1, "rgba(90,50,140,0.1)");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    // the moon: warm pale disc with soft maria
    const mx = moon.x * w;
    const my = moon.y * h;
    const mr = moon.r * u;
    gr = g.createRadialGradient(mx - mr * 0.3, my - mr * 0.3, mr * 0.1, mx, my, mr);
    gr.addColorStop(0, "rgba(255,244,222,0.34)");
    gr.addColorStop(0.85, "rgba(232,212,176,0.28)");
    gr.addColorStop(1, "rgba(232,212,176,0.12)");
    g.fillStyle = gr;
    g.beginPath();
    g.arc(mx, my, mr, 0, TAU);
    g.fill();
    for (const [dx, dy, rr] of [[-0.3, -0.2, 0.32], [0.25, 0.15, 0.25], [0.05, -0.45, 0.16], [-0.15, 0.4, 0.2]]) {
      const cg = g.createRadialGradient(mx + dx * mr, my + dy * mr, 0, mx + dx * mr, my + dy * mr, rr * mr);
      cg.addColorStop(0, "rgba(150,130,110,0.2)");
      cg.addColorStop(1, "rgba(150,130,110,0)");
      g.fillStyle = cg;
      g.fillRect(mx - mr, my - mr, mr * 2, mr * 2);
    }
    // low hills on the horizon, darker than the app
    g.fillStyle = "rgba(5,4,10,0.65)";
    g.beginPath();
    g.moveTo(0, h);
    for (let x = 0; x <= w; x += w / 60) {
      const nx = x / w;
      g.lineTo(x, h * (0.9 - 0.035 * Math.sin(nx * 5.2 + 0.6) - 0.02 * Math.sin(nx * 13 + 2)));
    }
    g.lineTo(w, h);
    g.closePath();
    g.fill();
  });
  const clouds = Array.from({ length: 4 }, (_, i) => ({
    x: (i / 4) * 1.5 - 0.25 + r() * 0.1,
    y: moon.y + range(r, -0.07, 0.08),
    sp: range(r, 0.0035, 0.006),
    puffs: Array.from({ length: 9 }, () => ({ dx: range(r, -12, 12), dy: range(r, -0.8, 0.8), s: range(r, 1.6, 3) })),
    a: range(r, 0.3, 0.45),
  }));
  const mist = Array.from({ length: 9 }, () => ({ x: r(), y: range(r, 0.82, 1.0), s: range(r, 14, 26), sp: range(r, -0.004, 0.004) || 0.002, a: range(r, 0.05, 0.09) }));
  const pumpkins = [
    { x: 0.08, s: 2.8, f: 0 },
    { x: 0.13, s: 2, f: 2 },
  ];
  type Bat = { x: number; y: number; dir: number; sp: number; size: number; flap: number; bob: number; age: number };
  let bats: Bat[] = [];
  let nextBats = 2;
  // candle flicker kept around 3 Hz and below: faster would strobe at the canvas's ~30 fps
  const flicker = (t: number, f: number) => 0.78 + 0.1 * Math.sin(t * 17 + f) * Math.sin(t * 3.1 + f) + 0.07 * Math.sin(t * 7.3 + f * 2) + 0.05 * Math.sin(t * 2.2 + f);

  function drawBat(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, flap: number, dir: number) {
    const k = Math.sin(flap); // wing up/down
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(dir, 1);
    ctx.fillStyle = "rgba(6,4,10,0.9)";
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.18, s * 0.28, 0, 0, TAU);
    ctx.fill();
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(0, -s * 0.05);
      const tipY = -k * s * 0.7;
      ctx.quadraticCurveTo(side * s * 0.5, tipY - s * 0.35, side * s * 1.1, tipY);
      // scalloped trailing edge
      ctx.quadraticCurveTo(side * s * 0.85, tipY + s * 0.15, side * s * 0.7, tipY * 0.6 + s * 0.12);
      ctx.quadraticCurveTo(side * s * 0.45, tipY * 0.4 + s * 0.2, side * s * 0.25, s * 0.12);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  return {
    opacity: 1,
    blur: 4.5,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      // moon halo, slowly breathing, behind everything
      ctx.globalCompositeOperation = "lighter";
      stamp(ctx, glow("#ffd9a0"), moon.x * w, moon.y * h, moon.r * u * 5, 0.13 + 0.03 * Math.sin(t * 0.15));
      ctx.globalCompositeOperation = "source-over";
      bg(ctx, w, h, t);
      // clouds drift over the moon; their edges catch its light when close
      for (const c of clouds) {
        c.x += c.sp * dt * 0.1;
        if (c.x > 1.25) c.x = -0.25;
        const cx = c.x * w + parX(0.2, u);
        const cy = c.y * h + parY(0.2, u);
        const near = clamp01(1 - Math.hypot(c.x - moon.x, (c.y - moon.y) * (h / w)) * 4);
        // long thin wisps: stretched soft puffs, dark, with a silver edge near the moon
        for (const p of c.puffs) {
          const px = cx + p.dx * u;
          const py = cy + p.dy * u;
          const rw = p.s * u * 3.2;
          const rh = p.s * u * 0.9;
          ctx.globalAlpha = c.a;
          ctx.drawImage(glow("#141020"), px - rw, py - rh, rw * 2, rh * 2);
          if (near > 0) {
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = 0.07 * near;
            ctx.drawImage(glow("#b8a8c8"), px - rw * 0.8, py - rh * 1.1, rw * 1.6, rh);
            ctx.globalCompositeOperation = "source-over";
          }
        }
      }
      // bats: a small group crosses near the moon every 15 to 35 seconds
      nextBats -= dt;
      if (nextBats <= 0) {
        nextBats = 15 + Math.random() * 20;
        const dir = Math.random() < 0.5 ? 1 : -1;
        const n = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++)
          bats.push({
            x: dir > 0 ? -0.05 - i * 0.04 : 1.05 + i * 0.04,
            y: moon.y + (Math.random() - 0.5) * 0.18,
            dir,
            sp: 0.035 + Math.random() * 0.015,
            size: 0.9 + Math.random() * 0.7,
            flap: Math.random() * TAU,
            bob: Math.random() * TAU,
            age: 0,
          });
      }
      bats = bats.filter((b) => b.x > -0.2 && b.x < 1.2);
      for (const b of bats) {
        b.x += b.dir * b.sp * dt;
        b.flap += dt * 9;
        b.age += dt;
        const y = b.y * h + Math.sin(b.age * 1.3 + b.bob) * 2 * u + Math.sin(b.flap) * 0.25 * u;
        ctx.globalAlpha = 0.7;
        drawBat(ctx, b.x * w + parX(0.5, u), y + parY(0.5, u), b.size * u, b.flap, b.dir);
      }
      ctx.globalAlpha = 1;
      // mist rolling along the hills
      for (const m of mist) {
        m.x += m.sp * dt;
        if (m.x > 1.2) m.x = -0.2;
        if (m.x < -0.2) m.x = 1.2;
        ctx.globalAlpha = m.a * (0.8 + 0.2 * Math.sin(t * 0.1 + m.s));
        ctx.drawImage(glow("#7a68a0"), m.x * w - m.s * u * 1.5, m.y * h - m.s * u * 0.35, m.s * u * 3, m.s * u * 0.7);
      }
      // two carved pumpkins on the hill, candle-lit
      for (const p of pumpkins) {
        const x = p.x * w;
        const y = h * (0.9 - 0.035 * Math.sin(p.x * 5.2 + 0.6) - 0.02 * Math.sin(p.x * 13 + 2)) - p.s * u * 0.35;
        const s = p.s * u;
        const fl = flicker(t, p.f);
        ctx.globalCompositeOperation = "lighter";
        stamp(ctx, glow("#ff9a3d"), x, y, s * 3.2, 0.16 * fl);
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = "#1b0d05";
        ctx.beginPath();
        ctx.ellipse(x, y, s * 0.62, s * 0.46, 0, 0, TAU);
        ctx.fill();
        ctx.fillRect(x - s * 0.05, y - s * 0.62, s * 0.1, s * 0.2);
        ctx.fillStyle = `rgba(255,170,70,${0.75 * fl})`;
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(x + side * s * 0.3, y - s * 0.05);
          ctx.lineTo(x + side * s * 0.12, y - s * 0.05);
          ctx.lineTo(x + side * s * 0.21, y - s * 0.22);
          ctx.closePath();
          ctx.fill();
        }
        ctx.beginPath();
        ctx.moveTo(x - s * 0.32, y + s * 0.08);
        ctx.quadraticCurveTo(x, y + s * 0.34, x + s * 0.32, y + s * 0.08);
        ctx.quadraticCurveTo(x, y + s * 0.2, x - s * 0.32, y + s * 0.08);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    },
  };
}

export const SCENES: Record<ThemeKey, () => Scene> = { christmas, winter, valentine, spring, summer, autumn, halloween };
