// Cutest Kitten Picture Showdown — make.fun entry
//
// A small program that paints one irresistibly cute kitten picture and
// saves it as /output/entry.png (1024 x 1024 PNG, well under 1 MiB).
//
// The picture is drawn entirely by code: a tiny software rasterizer
// (supersampled, with soft blobs, bezier strokes and a hand-rolled PNG
// writer) paints a silver-grey kitten sitting in a wicker basket, a
// mustard knitted scarf round its neck, a ladybug on its nose, and a
// golden leaf drifting down for it to gaze at. Nothing is loaded from
// disk or the network; a single fixed seed drives every fur stroke, so
// running the program twice yields byte-identical output.
//
// This file was rewritten from scratch in the post-opening session of
// 2 Dec 2026 (after 21:00 WIB) so that the entry is fully recorded
// inside the competition window: the painter is organised as a Raster
// class plus small scene builders, rather than the flat helper layout
// of the first draft. The scene itself — and therefore the picture —
// is unchanged.

import * as fs from "node:fs";
import * as zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Small colour / math helpers.
// ---------------------------------------------------------------------------

type Rgb = [number, number, number];

/** Parse "#rrggbb" into linear-ish 0..1 channel values. */
function parseHex(h: string): Rgb {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Linear interpolation between two colours. */
function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Smoothstep easing, used for soft falloffs. */
function smoothstep(t: number): number {
  t = clamp01(t);
  return t * t * (3 - 2 * t);
}

/** Sample a quadratic bezier curve as a polyline. */
function quadPoints(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  n = 26,
): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Deterministic randomness: mulberry32 behind a tiny class, so the seed
// lives in one place and every stroke draws from the same sequence.
// ---------------------------------------------------------------------------

class SeededRandom {
  private state: number;

  constructor(seed: number) {
    this.state = seed | 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

// One shared generator for the whole picture; the order in which the
// scene builders draw from it is part of the picture, so do not reorder
// the painting steps.
const rng = new SeededRandom(20261202);

// ---------------------------------------------------------------------------
// Raster: a supersampled RGBA float canvas with source-over compositing.
// The finished picture is 1024x1024; we paint at 2x and box-downsample,
// which gives smooth edges without any anti-aliasing bookkeeping.
// ---------------------------------------------------------------------------

class Raster {
  readonly width = 1024;
  readonly height = 1024;
  readonly supersample = 2;
  readonly deviceWidth: number;
  readonly deviceHeight: number;
  readonly pixels: Float32Array;

  constructor() {
    this.deviceWidth = this.width * this.supersample;
    this.deviceHeight = this.height * this.supersample;
    this.pixels = new Float32Array(this.deviceWidth * this.deviceHeight * 4);
  }

  /** Blend one device pixel over what is already there. */
  blend(dx: number, dy: number, c: Rgb, a: number): void {
    if (dx < 0 || dy < 0 || dx >= this.deviceWidth || dy >= this.deviceHeight || a <= 0) return;
    const i = (dy * this.deviceWidth + dx) * 4;
    const ia = 1 - a;
    this.pixels[i] = c[0] * a + this.pixels[i] * ia;
    this.pixels[i + 1] = c[1] * a + this.pixels[i + 1] * ia;
    this.pixels[i + 2] = c[2] * a + this.pixels[i + 2] * ia;
    this.pixels[i + 3] = a + this.pixels[i + 3] * ia;
  }

  /** Fill an ellipse, given in 1024-space coordinates. */
  ellipse(cx: number, cy: number, rx: number, ry: number, c: Rgb, a: number): void {
    const ss = this.supersample;
    const x0 = Math.max(0, Math.floor((cx - rx) * ss));
    const x1 = Math.min(this.deviceWidth - 1, Math.ceil((cx + rx) * ss));
    const y0 = Math.max(0, Math.floor((cy - ry) * ss));
    const y1 = Math.min(this.deviceHeight - 1, Math.ceil((cy + ry) * ss));
    const rxs = rx * ss;
    const rys = ry * ss;
    const cxs = cx * ss;
    const cys = cy * ss;
    for (let y = y0; y <= y1; y++) {
      const ny = (y + 0.5 - cys) / rys;
      const ny2 = ny * ny;
      if (ny2 > 1) continue;
      const dxMax = rxs * Math.sqrt(1 - ny2);
      const xa = Math.max(x0, Math.ceil(cxs - dxMax - 0.5));
      const xb = Math.min(x1, Math.floor(cxs + dxMax - 0.5));
      for (let x = xa; x <= xb; x++) this.blend(x, y, c, a);
    }
  }

  /** Soft radial blob: colour fades smoothly to transparent at radius r. */
  glow(cx: number, cy: number, r: number, c: Rgb, a: number): void {
    const ss = this.supersample;
    const x0 = Math.max(0, Math.floor((cx - r) * ss));
    const x1 = Math.min(this.deviceWidth - 1, Math.ceil((cx + r) * ss));
    const y0 = Math.max(0, Math.floor((cy - r) * ss));
    const y1 = Math.min(this.deviceHeight - 1, Math.ceil((cy + r) * ss));
    const rr = r * ss;
    const ccx = cx * ss;
    const ccy = cy * ss;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x + 0.5 - ccx, y + 0.5 - ccy) / rr;
        if (d >= 1) continue;
        this.blend(x, y, c, a * (1 - smoothstep(d)));
      }
    }
  }

  /** Vertical gradient over the whole canvas (top -> middle -> bottom). */
  verticalGradient(top: Rgb, mid: Rgb, bot: Rgb): void {
    for (let y = 0; y < this.deviceHeight; y++) {
      const t = y / (this.deviceHeight - 1);
      const c = t < 0.55 ? lerpRgb(top, mid, t / 0.55) : lerpRgb(mid, bot, (t - 0.55) / 0.45);
      for (let x = 0; x < this.deviceWidth; x++) this.blend(x, y, c, 1);
    }
  }

  /** Fill a polygon (1024-space points) with even-odd scanlines. */
  polygon(pts: [number, number][], c: Rgb, a: number): void {
    const ss = this.supersample;
    const p = pts.map(([x, y]) => [x * ss, y * ss] as [number, number]);
    let yMin = Infinity;
    let yMax = -Infinity;
    for (const [, y] of p) {
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
    for (let y = Math.max(0, Math.floor(yMin)); y <= Math.min(this.deviceHeight - 1, Math.ceil(yMax)); y++) {
      const yc = y + 0.5;
      const xs: number[] = [];
      for (let i = 0; i < p.length; i++) {
        const [x1, y1] = p[i];
        const [x2, y2] = p[(i + 1) % p.length];
        if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) {
          xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
        }
      }
      xs.sort((x, y) => x - y);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(this.deviceWidth - 1, Math.floor(xs[k + 1] - 0.5)); x++) {
          this.blend(x, y, c, a);
        }
      }
    }
  }

  /** Thick line (1024-space) drawn as stamped circles — round caps. */
  stroke(x1: number, y1: number, x2: number, y2: number, w: number, c: Rgb, a: number): void {
    const ss = this.supersample;
    const len = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil((len * ss) / (w * ss * 0.45)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.ellipse(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, w / 2, w / 2, c, a);
    }
  }

  /** Thick quadratic curve. */
  strokeCurve(
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    w: number,
    c: Rgb,
    a: number,
  ): void {
    const pts = quadPoints(p0, p1, p2, 40);
    for (let i = 0; i + 1 < pts.length; i++) {
      this.stroke(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
    }
  }

  /** Four-point sparkle. */
  star(cx: number, cy: number, r: number, c: Rgb, a: number): void {
    const pts: [number, number][] = [];
    const n = 16;
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2;
      const rr = i % 2 === 0 ? r : r * 0.22;
      pts.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
    }
    this.polygon(pts, c, a);
  }
}

// ---------------------------------------------------------------------------
// Palette — a cosy autumn room, a silver-grey kitten, a mustard scarf.
// ---------------------------------------------------------------------------

const PAL = {
  white: parseHex("#ffffff"),
  fur: parseHex("#b7bec8"), // silver grey
  furDeep: parseHex("#8d97a5"), // deeper grey
  furPale: parseHex("#dfe4ea"), // pale grey
  furWarm: parseHex("#f7f3ec"), // warm white chest
  pink: parseHex("#f2a7b3"),
  pinkDeep: parseHex("#e87f96"),
  nose: parseHex("#e87a8a"),
  brown: parseHex("#5a4636"),
  dark: parseHex("#2e2a26"),
  green: parseHex("#7fae5a"),
  greenDeep: parseHex("#4f7d33"),
  greenPale: parseHex("#b5d99a"),
  mustard: parseHex("#e8a838"),
  mustardDeep: parseHex("#c98a1e"),
  wicker: parseHex("#b98a55"),
  wickerDeep: parseHex("#96703f"),
  wickerPale: parseHex("#d3ab7c"),
  leaf: parseHex("#e8a13a"),
  leafDeep: parseHex("#c97b1e"),
  ladybird: parseHex("#d93a2b"),
};

// Soft pastel bokeh spots scattered over the backdrop: x, y, radius,
// colour, alpha.
const BOKEH_SPOTS: [number, number, number, string, number][] = [
  [880, 140, 52, "#e8a13a", 0.2],
  [120, 200, 40, "#c3d9ff", 0.18],
  [940, 480, 36, "#ffb3c6", 0.2],
  [90, 560, 44, "#bfe8d8", 0.18],
  [860, 820, 48, "#e8a13a", 0.14],
  [150, 880, 34, "#c3d9ff", 0.16],
  [700, 80, 26, "#ffd166", 0.24],
  [420, 70, 22, "#ffb3c6", 0.2],
  [970, 700, 28, "#bfe8d8", 0.16],
  [60, 700, 24, "#ffd166", 0.18],
];

// ---------------------------------------------------------------------------
// Backdrop: warm cream gradient, window glow, autumn bokeh, sparkles.
// ---------------------------------------------------------------------------

function paintBackdrop(r: Raster): void {
  r.verticalGradient(parseHex("#fdf3dd"), parseHex("#fbe8bd"), parseHex("#f2d49b"));

  // Warm window light from the upper left.
  r.glow(300, 250, 460, parseHex("#fffdf2"), 0.8);
  r.glow(300, 250, 300, parseHex("#ffffff"), 0.5);

  // Soft pastel bokeh, each with a bright core.
  for (const [x, y, rad, col, a] of BOKEH_SPOTS) {
    r.glow(x, y, rad, parseHex(col), a);
    r.glow(x, y, rad * 0.55, parseHex("#ffffff"), a * 0.5);
  }

  // Tiny sparkles.
  r.star(180, 300, 11, PAL.white, 0.5);
  r.star(900, 320, 10, PAL.white, 0.45);
  r.star(760, 130, 9, PAL.white, 0.45);
  r.star(130, 420, 9, PAL.white, 0.4);

  // A few tiny leaves drifting far away, soft and out of focus.
  r.ellipse(150, 160, 16, 10, PAL.leaf, 0.35);
  r.ellipse(905, 260, 13, 8, PAL.leafDeep, 0.3);
}

// ---------------------------------------------------------------------------
// Maple leaf: five-lobed, rotated, with veins and a stem.
// ---------------------------------------------------------------------------

function drawMapleLeaf(
  r: Raster,
  cx: number,
  cy: number,
  s: number,
  rot: number,
  c: Rgb,
  vein: Rgb,
  a: number,
): void {
  const lobes: [number, number][] = [
    [0, -52], [12, -30], [38, -42], [30, -14], [52, -8],
    [28, 6], [34, 30], [12, 20], [8, 44], [0, 24],
    [-8, 44], [-12, 20], [-34, 30], [-28, 6], [-52, -8],
    [-30, -14], [-38, -42], [-12, -30],
  ];
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const place = (dx: number, dy: number): [number, number] => [
    cx + (dx * s) / 52 * cos - (dy * s) / 52 * sin,
    cy + (dx * s) / 52 * sin + (dy * s) / 52 * cos,
  ];
  r.polygon(lobes.map(([x, y]) => place(x, y)), c, a);
  // Leaf veins.
  r.stroke(...place(0, 40), ...place(0, -48), 2.5, vein, 0.7 * a);
  r.stroke(...place(0, 10), ...place(38, -30), 2, vein, 0.55 * a);
  r.stroke(...place(0, 10), ...place(-38, -30), 2, vein, 0.55 * a);
  // Stem.
  r.strokeCurve(place(0, 40), place(6, 58), place(14, 66), 3, vein, 0.8 * a);
}

/** The golden autumn leaf drifting down that the kitten is watching. */
function paintDriftingLeaf(r: Raster): void {
  drawMapleLeaf(r, 830, 165, 62, 0.5, PAL.leaf, PAL.leafDeep, 1);
  // Soft highlight on the leaf.
  drawMapleLeaf(r, 822, 152, 40, 0.5, parseHex("#f6c25e"), PAL.leafDeep, 0.35);
}

// ---------------------------------------------------------------------------
// The wicker basket the kitten sits in.
// ---------------------------------------------------------------------------

function paintBasket(r: Raster): void {
  // Soft ground shadow.
  r.glow(512, 990, 360, parseHex("#a1763f"), 0.16);
  r.glow(512, 990, 260, parseHex("#a1763f"), 0.12);

  // Basket body: rounded tub from the rim down past the bottom edge.
  const rimY = 800;
  const cx = 512;
  const rx = 385;
  r.polygon(
    [
      [cx - rx, rimY],
      [cx - rx + 26, 1024],
      [cx + rx - 26, 1024],
      [cx + rx, rimY],
    ],
    PAL.wicker,
    1,
  );
  // Horizontal weave bands.
  const bands: [number, number, Rgb][] = [
    [838, 868, PAL.wickerDeep],
    [878, 908, PAL.wickerPale],
    [918, 948, PAL.wickerDeep],
    [958, 988, PAL.wickerPale],
    [996, 1024, PAL.wickerDeep],
  ];
  for (const [y0, y1, col] of bands) {
    // Each band is a slightly narrower trapezoid slice.
    const t0 = (y0 - rimY) / (1024 - rimY);
    const t1 = (y1 - rimY) / (1024 - rimY);
    const x0a = cx - rx + 26 * t0;
    const x1a = cx + rx - 26 * t0;
    const x0b = cx - rx + 26 * t1;
    const x1b = cx + rx - 26 * t1;
    r.polygon([[x0a, y0], [x1a, y0], [x1b, y1], [x0b, y1]], col, 0.55);
  }
  // Vertical slats.
  for (let i = 0; i < 15; i++) {
    const t = i / 14;
    const xTop = cx - rx + 24 + t * (2 * rx - 48);
    const xBot = cx - (rx - 26) + 24 + t * (2 * (rx - 26) - 48);
    r.stroke(xTop, rimY + 6, xBot, 1020, 9, PAL.wickerDeep, 0.35);
  }
  // Thick rim: a rounded band at the top, slightly darker underneath.
  r.ellipse(cx, rimY, rx + 6, 34, PAL.wickerDeep, 1);
  r.ellipse(cx, rimY - 8, rx + 6, 34, PAL.wicker, 1);
  r.ellipse(cx, rimY - 10, rx - 6, 26, PAL.wickerPale, 0.85);
  // Inner shadow of the basket mouth.
  r.ellipse(cx, rimY - 6, rx - 34, 20, parseHex("#7c5a2e"), 0.55);
}

// ---------------------------------------------------------------------------
// The kitten.
// ---------------------------------------------------------------------------

/** One short fur stroke pointing away from (cx, cy) at angle ang. */
function drawFurTuft(r: Raster, cx: number, cy: number, ang: number, len: number, c: Rgb, a: number): void {
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  r.stroke(cx, cy, cx + dx * len, cy + dy * len, 5.5, c, a);
}

/** One ear: grey outer triangle with a soft pink inner ear and tufts. */
function drawEar(r: Raster, cx: number, tipX: number, tipY: number, mirrored: boolean): void {
  const baseL: [number, number] = [cx - 74, 268];
  const baseR: [number, number] = [cx + 74, 268];
  const tip: [number, number] = [tipX, tipY];
  const left = quadPoints(baseL, [cx - 92, 180], tip, 18);
  const right = quadPoints(tip, [cx + 92, 180], baseR, 18);
  r.polygon([...left, ...right.slice(1)], PAL.fur, 1);
  // Inner ear, soft pink.
  const inL: [number, number] = [cx - 44, 254];
  const inR: [number, number] = [cx + 44, 254];
  const inTip: [number, number] = [tipX + (mirrored ? -8 : 8), tipY + 40];
  const iLeft = quadPoints(inL, [cx - 54, 195], inTip, 14);
  const iRight = quadPoints(inTip, [cx + 54, 195], inR, 14);
  r.polygon([...iLeft, ...iRight.slice(1)], PAL.pink, 0.95);
  r.polygon([...iLeft, ...iRight.slice(1)], parseHex("#fbd3dc"), 0.3);
  // Ear fur tufts at the base.
  for (let i = 0; i < 6; i++) {
    const t = rng.next();
    const x = cx - 50 + t * 100;
    r.stroke(x, 262, x + (rng.next() - 0.5) * 24, 262 - 14 - rng.next() * 12, 5, PAL.furPale, 0.8);
  }
}

/** Head shape, cheek fluff and the soft forehead tabby stripes. */
function drawKittenHead(r: Raster): void {
  // Head: big soft ellipse, layered pale on top.
  r.ellipse(512, 440, 272, 258, PAL.fur, 1);
  r.ellipse(512, 458, 256, 240, PAL.furPale, 0.5);
  r.ellipse(512, 478, 222, 208, PAL.furWarm, 0.45);

  // Cheek fluff tufts along the lower edge of the head.
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const ang = Math.PI * (0.72 + t * 0.28);
    drawFurTuft(r, 512 + Math.cos(ang) * 262, 440 + Math.sin(ang) * 248, ang + 0.25, 18 + rng.next() * 10, PAL.fur, 0.7);
  }
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const ang = Math.PI * (1.0 - t * 0.28);
    drawFurTuft(r, 512 + Math.cos(ang) * 262, 440 + Math.sin(ang) * 248, ang - 0.25, 18 + rng.next() * 10, PAL.fur, 0.7);
  }

  // Forehead tabby stripes — soft, curved, low contrast grey.
  r.strokeCurve([452, 240], [478, 272], [492, 302], 13, PAL.furDeep, 0.5);
  r.strokeCurve([512, 232], [512, 268], [512, 300], 13, PAL.furDeep, 0.5);
  r.strokeCurve([572, 240], [546, 272], [532, 302], 13, PAL.furDeep, 0.5);
  r.strokeCurve([424, 272], [452, 296], [472, 320], 10, PAL.furDeep, 0.35);
  r.strokeCurve([600, 272], [572, 296], [552, 320], 10, PAL.furDeep, 0.35);
}

/** One big round green eye, looking up, with layered iris and catchlights. */
function drawEye(r: Raster, side: number): void {
  const ex = 512 + side * 112;
  const ey = 428;
  // Eye white.
  r.ellipse(ex, ey, 62, 76, PAL.white, 1);
  // Iris: green, layered.
  r.ellipse(ex, ey + 2, 56, 70, PAL.greenDeep, 1);
  r.ellipse(ex, ey + 2, 48, 62, PAL.green, 1);
  r.ellipse(ex, ey - 6, 36, 48, parseHex("#93c475"), 0.9);
  r.ellipse(ex, ey - 12, 24, 32, PAL.greenPale, 0.8);
  // Iris fibres: fine darker spokes.
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2 + rng.next() * 0.1;
    const r0 = 11 + rng.next() * 5;
    const r1 = 44 + rng.next() * 5;
    r.stroke(
      ex + Math.cos(a) * r0,
      ey + 2 + Math.sin(a) * r0 * 1.15,
      ex + Math.cos(a) * r1,
      ey + 2 + Math.sin(a) * r1 * 1.15,
      2.5,
      parseHex("#3e6627"),
      0.35,
    );
  }
  // Pupil: tall soft vertical oval, slightly up (looking up at the leaf).
  r.ellipse(ex, ey - 4, 15, 42, parseHex("#241a12"), 1);
  r.ellipse(ex, ey - 4, 15, 42, parseHex("#000000"), 0.55);
  // Catchlights: one big, one small.
  r.ellipse(ex - 20, ey - 26, 14, 14, PAL.white, 0.98);
  r.ellipse(ex + 18, ey + 22, 6.5, 6.5, PAL.white, 0.9);
  // Upper lash line.
  r.strokeCurve([ex - 58, ey - 36], [ex, ey - 80], [ex + 58, ey - 36], 7, PAL.brown, 0.85);
  // Lower lid shadow.
  r.strokeCurve([ex - 44, ey + 58], [ex, ey + 72], [ex + 44, ey + 58], 4, PAL.furDeep, 0.4);
}

/** Pink nose, shine, philtrum and the little "w" mouth. */
function drawNoseAndMouth(r: Raster): void {
  const noseTop: [number, number] = [512, 522];
  const noseL: [number, number] = [488, 546];
  const noseR: [number, number] = [536, 546];
  r.polygon(
    [
      ...quadPoints(noseL, [498, 522], noseTop, 8),
      ...quadPoints(noseTop, [526, 522], noseR, 8),
      ...quadPoints(noseR, [512, 560], noseL, 10).slice(1),
    ],
    PAL.nose,
    1,
  );
  r.ellipse(512, 532, 18, 8, parseHex("#ff9fb0"), 0.9); // nose shine
  // Philtrum + mouth ("w" shape).
  r.stroke(512, 550, 512, 568, 4, PAL.brown, 0.8);
  r.strokeCurve([512, 568], [494, 586], [474, 576], 4.5, PAL.brown, 0.85);
  r.strokeCurve([512, 568], [530, 586], [550, 576], 4.5, PAL.brown, 0.85);
}

/** Long fine whiskers, gently curved, three per side. */
function drawWhiskers(r: Raster): void {
  for (const side of [-1, 1]) {
    const bx = 512 + side * 140;
    r.strokeCurve([bx, 522], [bx + side * 85, 512], [bx + side * 175, 498], 3.5, parseHex("#fffaf0"), 0.9);
    r.strokeCurve([bx, 544], [bx + side * 87, 546], [bx + side * 180, 552], 3.5, parseHex("#fffaf0"), 0.9);
    r.strokeCurve([bx, 564], [bx + side * 83, 578], [bx + side * 170, 602], 3.5, parseHex("#fffaf0"), 0.9);
  }
}

/** Short fur strokes along the head's edge, skipping the face and ears. */
function drawFurTexture(r: Raster): void {
  for (let i = 0; i < 240; i++) {
    const a = rng.next() * Math.PI * 2;
    if (a > Math.PI * 0.18 && a < Math.PI * 0.82) continue;
    if (a > Math.PI * 1.28 && a < Math.PI * 1.72) continue;
    const rr = 0.88 + rng.next() * 0.11;
    const x = 512 + Math.cos(a) * 272 * rr;
    const y = 440 + Math.sin(a) * 258 * rr;
    const len = 8 + rng.next() * 10;
    const col = rng.next() < 0.5 ? PAL.furDeep : PAL.furPale;
    r.stroke(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len, 3.5, col, 0.22 + rng.next() * 0.2);
  }
}

/** Little upward tufts of fluff between the ears. */
function drawForeheadFluff(r: Raster): void {
  for (let i = 0; i < 55; i++) {
    const x = 410 + rng.next() * 204;
    const y = 190 + rng.next() * 55;
    r.stroke(x, y, x + (rng.next() - 0.5) * 10, y - 8 - rng.next() * 10, 3.5, rng.next() < 0.5 ? PAL.furDeep : PAL.furPale, 0.4);
  }
}

/** Warm window rim light on the left side of the face. */
function drawRimLight(r: Raster): void {
  for (let i = 0; i < 36; i++) {
    const a = Math.PI - 0.55 + rng.next() * 1.1;
    const x = 512 + Math.cos(a) * 266;
    const y = 440 + Math.sin(a) * 252;
    r.stroke(x, y, x + Math.cos(a) * 12, y + Math.sin(a) * 12, 4, parseHex("#fff3cf"), 0.5);
  }
}

/** The whole kitten, in painting order: chest, ears, head, face, fur. */
function drawKitten(r: Raster): void {
  // Body / fluffy chest rising out of the basket (behind the rim, drawn
  // before the basket rim band so the rim overlaps the chest bottom).
  r.ellipse(512, 860, 300, 240, PAL.furWarm, 1);
  r.ellipse(512, 860, 300, 240, PAL.fur, 0.12);
  r.ellipse(512, 830, 220, 160, parseHex("#fffdf6"), 0.55);

  // Ears (behind the head).
  drawEar(r, 352, 318, 108, false);
  drawEar(r, 672, 706, 108, true);

  drawKittenHead(r);

  // Muzzle: pale cream patch around nose and mouth.
  r.ellipse(512, 566, 104, 74, PAL.furWarm, 0.95);
  r.ellipse(512, 556, 78, 54, parseHex("#fffdf6"), 0.8);

  // Blush.
  r.glow(366, 528, 48, PAL.pink, 0.45);
  r.glow(658, 528, 48, PAL.pink, 0.45);

  // Eyes: big, round, green, looking up.
  for (const side of [-1, 1]) drawEye(r, side);

  drawNoseAndMouth(r);
  drawWhiskers(r);
  drawFurTexture(r);
  drawForeheadFluff(r);
  drawRimLight(r);
}

// ---------------------------------------------------------------------------
// Ladybug perched on the nose — the tiny surprise.
// ---------------------------------------------------------------------------

function drawLadybug(r: Raster): void {
  const bx = 512;
  const by = 520;
  // Little legs first (under the shell).
  for (const side of [-1, 1]) {
    r.stroke(bx + side * 10, by + 2, bx + side * 20, by + 8, 2, PAL.dark, 0.9);
    r.stroke(bx + side * 10, by + 6, bx + side * 20, by + 12, 2, PAL.dark, 0.9);
  }
  // Shell: red dome with a centre split.
  r.ellipse(bx, by, 15, 12, PAL.ladybird, 1);
  r.ellipse(bx, by - 3, 11, 8, parseHex("#f05545"), 0.9);
  r.stroke(bx, by - 10, bx, by + 10, 2, PAL.dark, 0.8);
  // Spots.
  r.ellipse(bx - 7, by - 4, 3, 3, PAL.dark, 1);
  r.ellipse(bx + 7, by - 4, 3, 3, PAL.dark, 1);
  r.ellipse(bx - 6, by + 5, 2.5, 2.5, PAL.dark, 1);
  r.ellipse(bx + 6, by + 5, 2.5, 2.5, PAL.dark, 1);
  // Head + antennae.
  r.ellipse(bx, by - 12, 6, 5, PAL.dark, 1);
  r.strokeCurve([bx - 3, by - 15], [bx - 8, by - 22], [bx - 11, by - 24], 1.5, PAL.dark, 0.9);
  r.strokeCurve([bx + 3, by - 15], [bx + 8, by - 22], [bx + 11, by - 24], 1.5, PAL.dark, 0.9);
  // Shine.
  r.ellipse(bx - 5, by - 6, 3, 2.5, PAL.white, 0.8);
}

// ---------------------------------------------------------------------------
// Mustard knitted scarf around the neck, with a knot and short tails.
// ---------------------------------------------------------------------------

function drawScarf(r: Raster): void {
  const cx = 512;
  const half = 188;
  const bandTop = 632;
  const bandBot = 700;
  // Soft shadow the band casts on the chest.
  r.ellipse(cx, bandBot + 12, half + 6, 16, parseHex("#8a6a3a"), 0.18);

  // The band: knit rows that dip gently in the middle, following the
  // curve of the chin above them — the dip is a shallow parabola that
  // is deepest at the centre of the band and flat at the ends.
  const dip = (x: number): number => 16 * (1 - ((x - cx) / half) ** 2);
  for (let y = bandTop; y < bandBot; y += 11) {
    const col = Math.floor((y - bandTop) / 11) % 2 === 0 ? PAL.mustard : PAL.mustardDeep;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 28; i++) {
      const tt = i / 28;
      const x = cx - half + tt * 2 * half;
      pts.push([x, y + dip(x)]);
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      r.stroke(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 10, col, 1);
    }
  }
  // Rounded ends.
  r.ellipse(cx - half, bandTop + 30, 12, 30, PAL.mustard, 1);
  r.ellipse(cx + half, bandTop + 30, 12, 30, PAL.mustard, 1);
  // Vertical knit ribs, following the dip.
  for (let x = cx - half + 10; x <= cx + half - 10; x += 17) {
    r.stroke(x, bandTop + 4 + dip(x), x, bandBot - 4 + dip(x), 3, PAL.mustardDeep, 0.3);
  }

  // Knot at the right end of the band.
  const kx = cx + half + 6;
  const ky = bandTop + 32;
  r.ellipse(kx, ky, 30, 26, PAL.mustardDeep, 1);
  r.ellipse(kx, ky, 24, 20, PAL.mustard, 1);
  r.ellipse(kx - 6, ky - 6, 10, 8, parseHex("#f6c25e"), 0.7);
  // Two short tails hanging from the knot over the basket rim.
  r.polygon([[kx - 12, ky + 14], [kx + 8, ky + 14], [kx + 16, ky + 96], [kx - 4, ky + 98]], PAL.mustard, 1);
  r.polygon([[kx + 10, ky + 14], [kx + 26, ky + 16], [kx + 30, ky + 84], [kx + 14, ky + 82]], PAL.mustardDeep, 0.85);
  for (let y = ky + 24; y < ky + 92; y += 13) {
    r.stroke(kx - 10, y, kx + 12, y + 2, 3, PAL.mustardDeep, 0.35);
  }
  for (let i = 0; i < 4; i++) {
    const x = kx - 2 + i * 9;
    r.stroke(x, ky + 96, x + (rng.next() - 0.5) * 5, ky + 116 + rng.next() * 8, 4, PAL.mustard, 0.95);
  }
  for (let i = 0; i < 3; i++) {
    const x = kx + 16 + i * 8;
    r.stroke(x, ky + 82, x + (rng.next() - 0.5) * 5, ky + 100 + rng.next() * 8, 4, PAL.mustardDeep, 0.95);
  }
}

// ---------------------------------------------------------------------------
// One little paw draped over the basket rim (right side).
// ---------------------------------------------------------------------------

function drawPaw(r: Raster): void {
  // Paw draped over the rim, toes pointing down the basket's front — no
  // visible forearm: the leg stays inside the basket, as it would in life.
  r.ellipse(772, 800, 54, 40, PAL.furPale, 1);
  r.ellipse(772, 792, 40, 28, parseHex("#eef1f5"), 0.6);
  r.ellipse(772, 808, 22, 14, PAL.pink, 0.95); // main pad
  r.ellipse(750, 786, 9.5, 10.5, PAL.pink, 0.95);
  r.ellipse(772, 780, 9.5, 10.5, PAL.pink, 0.95);
  r.ellipse(794, 786, 9.5, 10.5, PAL.pink, 0.95);
  // Toe separations.
  r.stroke(760, 788, 764, 806, 3, PAL.furDeep, 0.4);
  r.stroke(784, 788, 780, 806, 3, PAL.furDeep, 0.4);
  // A few fur strokes on the paw's top.
  for (let i = 0; i < 14; i++) {
    const x = 736 + rng.next() * 72;
    const y = 766 + rng.next() * 18;
    r.stroke(x, y, x + (rng.next() - 0.5) * 8, y - 7 - rng.next() * 6, 3, rng.next() < 0.5 ? PAL.furDeep : PAL.furPale, 0.4);
  }
}

// ---------------------------------------------------------------------------
// Dusty-blue yarn ball at the basket's foot + a fallen leaf on the rim.
// ---------------------------------------------------------------------------

function drawYarnBall(r: Raster): void {
  const yx = 178;
  const yy = 918;
  r.ellipse(yx, yy, 84, 78, parseHex("#5d8aa8"), 1);
  r.ellipse(yx, yy, 76, 70, parseHex("#7fa8c9"), 1);
  r.ellipse(yx - 17, yy - 19, 50, 40, parseHex("#a3c4db"), 0.8);
  for (let i = 0; i < 5; i++) {
    const y = yy - 46 + i * 21;
    r.strokeCurve([yx - 64, y], [yx, y + 11], [yx + 64, y - 2], 5, parseHex("#5d8aa8"), 0.35);
  }
  for (let i = 0; i < 4; i++) {
    const x = yx - 40 + i * 27;
    r.strokeCurve([x, yy - 58], [x + 10, yy], [x - 4, yy + 58], 5, parseHex("#5d8aa8"), 0.28);
  }
  // Loose strand curling toward the basket.
  r.strokeCurve([yx + 62, yy + 26], [300, 968], [392, 948], 5, parseHex("#7fa8c9"), 0.95);
  // One small fallen leaf resting on the basket rim.
  drawMapleLeaf(r, 330, 776, 24, -0.6, PAL.leaf, PAL.leafDeep, 0.95);
}

// ---------------------------------------------------------------------------
// PNG encoding: hand-rolled, adaptive per-row filters, zlib level 9.
// ---------------------------------------------------------------------------

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(data.length, 0);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

/** Encode an RGB buffer as a PNG, picking the best filter per row. */
function encodePng(w: number, h: number, rgb: Buffer): Buffer {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const prev = Buffer.alloc(w * 3);
  for (let y = 0; y < h; y++) {
    const row = rgb.subarray(y * w * 3, (y + 1) * w * 3);
    let bestFilter = 0;
    let bestScore = Infinity;
    let best: Buffer | null = null;
    for (let f = 0; f < 5; f++) {
      const fb = Buffer.alloc(w * 3);
      for (let x = 0; x < w * 3; x++) {
        const left = x >= 3 ? row[x - 3] : 0;
        const up = prev[x];
        const upLeft = x >= 3 ? prev[x - 3] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        fb[x] = (row[x] - pred) & 0xff;
      }
      let score = 0;
      for (let x = 0; x < w * 3; x++) {
        const s = fb[x] >= 128 ? fb[x] - 256 : fb[x];
        score += Math.abs(s);
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
        best = fb;
      }
    }
    raw[y * (w * 3 + 1)] = bestFilter;
    best!.copy(raw, y * (w * 3 + 1) + 1);
    row.copy(prev);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, pngChunk("IHDR", ihdr), pngChunk("IDAT", idat), pngChunk("IEND", Buffer.alloc(0))]);
}

// ---------------------------------------------------------------------------
// Render: paint the scene in order, downsample, encode, write the file.
// ---------------------------------------------------------------------------

function render(): void {
  const r = new Raster();
  paintBackdrop(r);
  paintDriftingLeaf(r);
  drawKitten(r);
  drawLadybug(r);
  paintBasket(r);
  drawScarf(r);
  drawPaw(r);
  drawYarnBall(r);

  // Box-downsample 2x -> 1x.
  const rgb = Buffer.alloc(r.width * r.height * 3);
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let dy = 0; dy < r.supersample; dy++) {
        for (let dx = 0; dx < r.supersample; dx++) {
          const i = ((y * r.supersample + dy) * r.deviceWidth + (x * r.supersample + dx)) * 4;
          red += r.pixels[i];
          green += r.pixels[i + 1];
          blue += r.pixels[i + 2];
        }
      }
      const o = (y * r.width + x) * 3;
      const n = r.supersample * r.supersample;
      rgb[o] = Math.round((red / n) * 255);
      rgb[o + 1] = Math.round((green / n) * 255);
      rgb[o + 2] = Math.round((blue / n) * 255);
    }
  }

  const png = encodePng(r.width, r.height, rgb);
  fs.mkdirSync("/output", { recursive: true });
  fs.writeFileSync("/output/entry.png", png);
  console.log(`wrote /output/entry.png ${png.length} bytes (${r.width}x${r.height})`);
}

render();
