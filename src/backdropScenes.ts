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

/** Vertical strip for a ribbon of light: bright in the middle, clear at both edges. */
function ribbonStrip(color: string) {
  return cached("ribbon" + color, () => {
    const c = canvas(4, 128);
    const g = c.getContext("2d")!;
    const gr = g.createLinearGradient(0, 0, 0, 128);
    gr.addColorStop(0, rgba(color, 0));
    gr.addColorStop(0.5, rgba(color, 1));
    gr.addColorStop(1, rgba(color, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 4, 128);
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

/** Petal with no hard edge: the petal shape, fading out towards its rim. */
function softPetal(color: string) {
  return cached("softpetal" + color, () => {
    const c = canvas(64, 64);
    const g = c.getContext("2d")!;
    g.drawImage(petal(color), 0, 0);
    g.globalCompositeOperation = "destination-in";
    const gr = g.createRadialGradient(32, 34, 0, 32, 34, 30);
    gr.addColorStop(0, "rgba(0,0,0,1)");
    gr.addColorStop(0.5, "rgba(0,0,0,0.85)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return c;
  });
}

/** A sunbeam: soft across, fading out along its length. Stretched to size. */
function beamSprite() {
  return cached("beam", () => {
    const c = canvas(32, 128);
    const g = c.getContext("2d")!;
    const across = g.createLinearGradient(0, 0, 32, 0);
    across.addColorStop(0, "rgba(255,240,210,0)");
    across.addColorStop(0.5, "rgba(255,240,210,1)");
    across.addColorStop(1, "rgba(255,240,210,0)");
    g.fillStyle = across;
    g.fillRect(0, 0, 32, 128);
    g.globalCompositeOperation = "destination-in";
    const along = g.createLinearGradient(0, 0, 0, 128);
    along.addColorStop(0, "rgba(0,0,0,1)");
    along.addColorStop(0.35, "rgba(0,0,0,0.8)");
    along.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = along;
    g.fillRect(0, 0, 32, 128);
    return c;
  });
}

/** An oval leaf with no hard edge, for leaves drifting right past the lens. */
function softLeaf(color: string) {
  return cached("softleaf" + color, () => {
    const c = canvas(96, 96);
    const g = c.getContext("2d")!;
    g.drawImage(leaf(color), 0, 0);
    g.globalCompositeOperation = "destination-in";
    const gr = g.createRadialGradient(48, 48, 0, 48, 48, 44);
    gr.addColorStop(0, "rgba(0,0,0,1)");
    gr.addColorStop(0.5, "rgba(0,0,0,0.8)");
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, 96, 96);
    return c;
  });
}

/** Autumn leaf: an oval leaf with a vein. */
function leaf(color: string) {
  return cached(`leaf${color}`, () => {
    const c = canvas(96, 96);
    const g = c.getContext("2d")!;
    g.translate(48, 48);
    const s = 40;
    g.beginPath();
    g.moveTo(0, -s);
    g.bezierCurveTo(0.75 * s, -0.5 * s, 0.6 * s, 0.55 * s, 0, s);
    g.bezierCurveTo(-0.6 * s, 0.55 * s, -0.75 * s, -0.5 * s, 0, -s);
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

/** Two satin ribbons of light drifting through the gap under the top panels, a sheen running along them. */
function valentine(): Scene {
  const r = rng(303);
  const bg = washes([
    { x: 0, y: 0, r: 0.6, color: "#ff5a8c", a: 0.07 },
    { x: 1, y: 1, r: 0.6, color: "#ff8cb4", a: 0.06 },
  ]);
  const ribbons = [
    { base: 0.27, amp: 0.03, k: 1.1, speed: 0.008, hgt: 0.1, color: "#ff6f9a", a: 0.06, p: 0, sheenP: 0 },
    { base: 0.34, amp: 0.025, k: 1.7, speed: -0.006, hgt: 0.08, color: "#ffc2a8", a: 0.045, p: 2.4, sheenP: 0.55 },
  ];
  const field = bokehField(r, 16, ["#ff9ec1", "#ffd6b0"], { size: [1.5, 5], a: [0.06, 0.12], rise: 0.4 });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      field(ctx, w, h, t, dt);
      ctx.globalCompositeOperation = "lighter";
      const step = Math.max(2, w / 140);
      for (const R of ribbons) {
        const img = ribbonStrip(R.color);
        // a soft highlight travelling along the ribbon, 0.04 of the width per second
        const sheenX = ((t * 0.04 + R.sheenP) % 1.4) - 0.2;
        for (let x = -step; x < w + step; x += step) {
          const nx = x / w;
          const y =
            (R.base + R.amp * (0.65 * Math.sin(nx * R.k * TAU + t * R.speed * TAU + R.p) + 0.35 * Math.sin(nx * R.k * 2.2 - t * R.speed * 1.3 * TAU))) * h +
            parY(0.4, u);
          const sheen = Math.exp(-(((nx - sheenX) / 0.3) ** 2));
          const edge = smooth(clamp01(nx * 4)) * smooth(clamp01((1 - nx) * 4));
          // the ribbon twists: thinner where it turns edge-on
          const twist = 0.55 + 0.45 * Math.abs(Math.cos(nx * R.k * 3 + t * 0.05 + R.p));
          ctx.globalAlpha = R.a * (0.6 + 0.4 * sheen) * edge;
          const hh = R.hgt * h * twist;
          ctx.drawImage(img, x - step + parX(0.4, u), y - hh / 2, step * 3, hh);
        }
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/** Sunbeams slanting in from the top left, dust glinting in them, a few blush petals drifting past. */
function spring(): Scene {
  const r = rng(404);
  const bg = washes([
    { x: 0, y: 0, r: 0.6, color: "#fff2b3", a: 0.05 },
    { x: 1, y: 1, r: 0.6, color: "#a8ecb8", a: 0.05 },
    { x: 0.9, y: 0.1, r: 0.4, color: "#ffb0d4", a: 0.04 },
  ]);
  const shafts = [
    { x: 0.35, wd: 14, a: 0.09, f: 0.21, p: 0 },
    { x: 0.5, wd: 18, a: 0.08, f: 0.16, p: 2.1 },
    { x: 0.62, wd: 12, a: 0.1, f: 0.27, p: 4.2 },
  ];
  const petals = tumblers(r, 6, () => softPetal("#ffd3e4"), { size: [3, 5], speed: [1.2, 2.5], a: [0.08, 0.14], swing: [2, 5] });
  const motes = bokehField(r, 16, ["#fff6c8", "#fff0dc"], { y: [0, 0.5], size: [0.3, 1.1], a: [0.05, 0.08] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      ctx.globalCompositeOperation = "lighter";
      for (const s of shafts) {
        // each beam breathes on its own 20 to 40 s cycle
        const a = s.a * (0.85 + 0.15 * Math.sin(t * s.f * 0.15 * TAU + s.p));
        ctx.save();
        ctx.translate(s.x * w + parX(0.1, u), -5 * u);
        ctx.rotate(-0.45 + Math.sin(t * 0.02 + s.p) * 0.015);
        const half = (s.wd / 2) * u;
        // soft across the beam, and fading out along its length so it never
        // reaches the bottom: one gradient sprite, stretched
        ctx.globalAlpha = a;
        ctx.drawImage(beamSprite(), -half, 0, half * 2, h * 0.9);
        ctx.restore();
      }
      ctx.globalCompositeOperation = "source-over";
      motes(ctx, w, h, t, dt);
      petals(ctx, w, h, t, dt);
    },
  };
}

/** Golden hour over a calm sea, the whole scene kept in the gap above the first row of posters. */
function summer(): Scene {
  const r = rng(505);
  const horizon = 0.32;
  const sunX = 0.7;
  const bg = staticLayer((g, w, h) => {
    const H = horizon * h;
    // warm sky just above the horizon
    let gr = g.createLinearGradient(0, H - 0.25 * h, 0, H);
    gr.addColorStop(0, "rgba(255,150,90,0)");
    gr.addColorStop(1, "rgba(255,150,90,0.06)");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, H);
    gr = g.createRadialGradient(sunX * w, H, 0, sunX * w, H, 0.5 * w);
    gr.addColorStop(0, "rgba(255,190,120,0.14)");
    gr.addColorStop(1, "rgba(255,170,100,0)");
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
    // the sea, fading into the app below the first row
    gr = g.createLinearGradient(0, H, 0, H + 0.3 * h);
    gr.addColorStop(0, "rgba(70,140,170,0.07)");
    gr.addColorStop(1, "rgba(20,60,85,0)");
    g.fillStyle = gr;
    g.fillRect(0, H, w, 0.3 * h);
    // a hairline of light on the horizon
    gr = g.createLinearGradient(0, 0, w, 0);
    gr.addColorStop(0, "rgba(255,210,160,0)");
    gr.addColorStop(sunX, "rgba(255,210,160,0.14)");
    gr.addColorStop(1, "rgba(255,210,160,0)");
    g.fillStyle = gr;
    g.fillRect(0, H - 0.6, w, 1.2);
  });
  const glints = Array.from({ length: 60 }, () => {
    const d = Math.pow(r(), 1.3);
    return { d, off: r() - 0.5, f: range(r, 0.15, 0.5), p: r() * TAU, drift: range(r, 0.01, 0.03), len: range(r, 0.6, 1.4) };
  });
  const clouds = Array.from({ length: 3 }, () => ({ x: r() * 1.7 - 0.35, y: range(r, 0.23, 0.28), sp: range(r, 0.004, 0.008), a: 0.05 }));
  return {
    opacity: 1,
    blur: 4.5,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      const H = horizon * h;
      bg(ctx, w, h, t);
      ctx.globalCompositeOperation = "lighter";
      // the sun sitting on the horizon: a squashed glow, its lower half read as its reflection
      const breathe = 0.92 + 0.08 * Math.sin(t * 0.12);
      ctx.globalAlpha = 0.12 * breathe;
      ctx.drawImage(glow("#ffc98a"), sunX * w - 20 * u, H + 0.5 * u - 5 * u, 40 * u, 10 * u);
      ctx.globalAlpha = 0.12;
      ctx.drawImage(glow("#ffe2b8"), sunX * w - 5 * u, H + 0.5 * u - 2.2 * u, 10 * u, 4.4 * u);
      // thin streaks of cloud lit from below
      for (const c of clouds) {
        // drifts across in a few minutes; wraps while fully off-screen
        c.x += c.sp * dt;
        if (c.x > 1.35) c.x = -0.35;
        ctx.globalAlpha = c.a;
        ctx.drawImage(glow("#ffb98a"), c.x * w - 15 * u + parX(0.1, u), c.y * h - 1.25 * u, 30 * u, 2.5 * u);
      }
      // the sun's path on the water: short streaks that twinkle and drift
      for (const g of glints) {
        const y = H + 0.4 * u + g.d * 8 * u;
        const spread = (0.02 + g.d * 0.1) * w;
        const x = sunX * w + g.off * spread * 2 + Math.sin(t * g.drift * TAU + g.p) * spread * 0.15;
        const tw = Math.max(0, Math.sin(t * g.f * TAU + g.p)) ** 3;
        const near = 1 - Math.abs(g.off) * 1.6;
        // a slow swell of brightness rolls along the path towards you (~12 s)
        const swell = 0.55 + 0.45 * Math.sin(g.d * 5 - t * 0.52);
        const a = 0.3 * tw * near * (1 - g.d * 0.5) * swell;
        if (a <= 0.01) continue;
        const L = (0.5 + g.d * 1.6) * u * g.len;
        const th = (0.3 + g.d * 0.3) * u;
        ctx.globalAlpha = a;
        ctx.drawImage(glow("#ffe3b0"), x - L, y - th, L * 2, th * 2);
      }
      ctx.globalCompositeOperation = "source-over";
    },
  };
}

/** Low afternoon sun dappling through a canopy; dust in the light; now and then a leaf passes close to the lens. */
function autumn(): Scene {
  const r = rng(606);
  const bg = washes([
    { x: 1, y: 0, r: 0.6, color: "#ff9a40", a: 0.08 },
    { x: 0, y: 1, r: 0.6, color: "#8a3a1c", a: 0.05 },
  ]);
  // sun through a canopy, in the gap under the top panels
  const dapples = Array.from({ length: 14 }, () => ({
    x: r(),
    y: range(r, 0.22, 0.38),
    rad: range(r, 2.5, 5),
    a: range(r, 0.06, 0.12),
    f: range(r, 0.6, 1.2),
    p: r() * TAU,
    g: r() * TAU,
  }));
  const colors = ["#e8832f", "#c9542a", "#d9a03b", "#a8432a"];
  // a few leaves very close to the lens: just warm, soft shapes passing
  const leaves = tumblers(r, 3, (r) => softLeaf(pick(r, colors)), { size: [6, 8], speed: [1.5, 3], a: [0.05, 0.08], swing: [4, 7] });
  const motes = bokehField(r, 16, ["#ffd08a", "#ffb060"], { y: [0, 0.45], size: [0.3, 1.2], a: [0.06, 0.12] });
  return {
    opacity: 1,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      // patches of sun through moving leaves: they shimmer and wander a little
      ctx.globalCompositeOperation = "lighter";
      // the canopy sways as one, gusts open and close it, each patch shimmers
      const sway = 1.5 * u * Math.sin(t * 0.3 + 0.5 * wind(t));
      const gust = 0.75 + 0.25 * clamp01(0.5 + wind(t) * 0.4);
      for (const d of dapples) {
        const shimmer = 0.7 + 0.3 * Math.sin(t * d.f * TAU + d.p) * Math.sin(t * 0.23 + d.g);
        const x = d.x * w + sway + parX(0.2, u);
        const y = d.y * h + parY(0.2, u);
        stamp(ctx, glow("#ffb45c"), x, y, d.rad * u, d.a * gust * shimmer);
      }
      ctx.globalCompositeOperation = "source-over";
      motes(ctx, w, h, t, dt);
      leaves(ctx, w, h, t, dt);
    },
  };
}

/** Moonlight through drifting fog: the moon only as light, bands of mist passing in front of it, a few distant lanterns. */
function halloween(): Scene {
  const r = rng(707);
  const moon = { x: 0.78, y: 0.27 };
  const bg = washes([
    { x: 0, y: 0, r: 0.6, color: "#6a3cc0", a: 0.07 },
    { x: 1, y: 1, r: 0.6, color: "#4f9a70", a: 0.03 },
  ]);
  const fog = Array.from({ length: 4 }, (_, i) => ({
    x: r() * 1.4 - 0.2,
    y: range(r, 0.22, 0.36),
    sp: range(r, 0.3, 0.6) * (i % 2 ? -1 : 1),
    a: range(r, 0.03, 0.05),
    wd: range(r, 70, 100),
    ht: range(r, 9, 12),
  }));
  const lanterns = bokehField(r, 5, ["#ff9a3c"], { y: [0.25, 0.4], size: [2, 4], a: [0.1, 0.14] });
  return {
    opacity: 1,
    blur: 4.5,
    draw(ctx, w, h, t, dt) {
      const u = h / 100;
      bg(ctx, w, h, t);
      const mx = moon.x * w + parX(0, u);
      const my = moon.y * h + parY(0, u);
      ctx.globalCompositeOperation = "lighter";
      stamp(ctx, glow("#d6dcff"), mx, my, 20 * u, 0.07 + 0.015 * Math.sin(t * 0.15));
      stamp(ctx, glow("#f0f2ff"), mx, my, 5 * u, 0.1);
      ctx.globalCompositeOperation = "source-over";
      lanterns(ctx, w, h, t, dt);
      for (const f of fog) {
        f.x += (f.sp * dt) / 100 * (h / w);
        if (f.x > 1.6) f.x = -0.6;
        if (f.x < -0.6) f.x = 1.6;
        const x = f.x * w + parX(0.5, u);
        const y = f.y * h + parY(0.5, u);
        const fw = f.wd * u;
        const fh = f.ht * u;
        ctx.globalAlpha = f.a;
        ctx.drawImage(washSprite("#7c6cb0"), x - fw / 2, y - fh / 2, fw, fh);
        // a band lights up silver where it crosses the moon
        const near = clamp01(1 - Math.hypot((x - mx) / (fw * 0.5), (y - my) / (12 * u)));
        if (near > 0) {
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.06 * near;
          ctx.drawImage(washSprite("#c8c0ec"), x - fw / 2, y - fh / 2, fw, fh);
          ctx.globalCompositeOperation = "source-over";
        }
      }
      ctx.globalAlpha = 1;
    },
  };
}

export const SCENES: Record<ThemeKey, () => Scene> = { christmas, winter, valentine, spring, summer, autumn, halloween };
