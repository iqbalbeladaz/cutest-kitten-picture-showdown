// Cutest Kitten Picture Showdown — make.fun entry
// A deterministic program that paints one irresistibly cute kitten picture
// and writes it to /output/entry.png (1024x1024 PNG, <= 1 MiB).
//
// Everything is drawn procedurally with Node's standard library only:
// no network, no external files, no randomness — a fixed seed drives every
// fur stroke, so two runs produce byte-identical output.
//
// Scene: a tiny silver-grey kitten sitting upright in a round wicker
// basket, wrapped in a mustard-yellow knitted scarf, one paw draped
// over the basket rim with its pink toe beans showing — and a tiny red
// ladybug has landed on its nose. Big round green eyes look up at the
// viewer, at a golden autumn leaf drifting down. Warm window light,
// soft bokeh, a dusty-blue yarn ball at the basket's foot.
//
// Rebuilt in a post-opening session (2 Dec 2026, after 21:00 WIB) so
// the entry is recorded inside the competition window.

import * as fs from "node:fs";
import * as zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32) — the only source of "randomness".
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261202);

// ---------------------------------------------------------------------------
// Canvas: supersampled RGBA float buffer, composited with source-over.
// Output is 1024x1024; we paint at 2x and box-downsample for smooth edges.
// ---------------------------------------------------------------------------
const W = 1024;
const H = 1024;
const SS = 2; // supersample factor
const SW = W * SS;
const SH = H * SS;
const buf = new Float32Array(SW * SH * 4);

type RGB = [number, number, number];

function hex(h: string): RGB {
  const n = parseInt(h.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function mix(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
function smooth(t: number): number {
  t = clamp01(t);
  return t * t * (3 - 2 * t);
}

// Blend one device pixel (source-over).
function px(dx: number, dy: number, c: RGB, a: number): void {
  if (dx < 0 || dy < 0 || dx >= SW || dy >= SH || a <= 0) return;
  const i = (dy * SW + dx) * 4;
  const ia = 1 - a;
  buf[i] = c[0] * a + buf[i] * ia;
  buf[i + 1] = c[1] * a + buf[i + 1] * ia;
  buf[i + 2] = c[2] * a + buf[i + 2] * ia;
  buf[i + 3] = a + buf[i + 3] * ia;
}

// Fill an ellipse in 1024-space coordinates.
function ellipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor((cx - rx) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + rx) * SS));
  const y0 = Math.max(0, Math.floor((cy - ry) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + ry) * SS));
  const Rxs = rx * SS;
  const Rys = ry * SS;
  const Cxs = cx * SS;
  const Cys = cy * SS;
  for (let y = y0; y <= y1; y++) {
    const ny = (y + 0.5 - Cys) / Rys;
    const ny2 = ny * ny;
    if (ny2 > 1) continue;
    const dxMax = Rxs * Math.sqrt(1 - ny2);
    const xa = Math.max(x0, Math.ceil(Cxs - dxMax - 0.5));
    const xb = Math.min(x1, Math.floor(Cxs + dxMax - 0.5));
    for (let x = xa; x <= xb; x++) px(x, y, c, a);
  }
}

// Soft radial blob: colour fades smoothly to transparent at radius r.
function blob(cx: number, cy: number, r: number, c: RGB, a: number): void {
  const x0 = Math.max(0, Math.floor((cx - r) * SS));
  const x1 = Math.min(SW - 1, Math.ceil((cx + r) * SS));
  const y0 = Math.max(0, Math.floor((cy - r) * SS));
  const y1 = Math.min(SH - 1, Math.ceil((cy + r) * SS));
  const R = r * SS;
  const Cx = cx * SS;
  const Cy = cy * SS;
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const d = Math.hypot(x + 0.5 - Cx, y + 0.5 - Cy) / R;
      if (d >= 1) continue;
      px(x, y, c, a * (1 - smooth(d)));
    }
  }
}

// Vertical gradient over the whole canvas.
function vgrad(top: RGB, mid: RGB, bot: RGB): void {
  for (let y = 0; y < SH; y++) {
    const t = y / (SH - 1);
    const c = t < 0.55 ? mix(top, mid, t / 0.55) : mix(mid, bot, (t - 0.55) / 0.45);
    for (let x = 0; x < SW; x++) px(x, y, c, 1);
  }
}

// Fill a polygon (1024-space points) with even-odd scanlines.
function poly(pts: [number, number][], c: RGB, a: number): void {
  const P = pts.map(([x, y]) => [x * SS, y * SS] as [number, number]);
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const [, y] of P) {
    yMin = Math.min(yMin, y);
    yMax = Math.max(yMax, y);
  }
  for (let y = Math.max(0, Math.floor(yMin)); y <= Math.min(SH - 1, Math.ceil(yMax)); y++) {
    const yc = y + 0.5;
    const xs: number[] = [];
    for (let i = 0; i < P.length; i++) {
      const [x1, y1] = P[i];
      const [x2, y2] = P[(i + 1) % P.length];
      if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) {
        xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x <= Math.min(SW - 1, Math.floor(xs[k + 1] - 0.5)); x++) {
        px(x, y, c, a);
      }
    }
  }
}

// Sample a quadratic bezier into a polyline.
function quad(p0: [number, number], p1: [number, number], p2: [number, number], n = 26): [number, number][] {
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

// Thick line (1024-space) drawn as stamped circles — smooth round caps.
function line(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, a: number): void {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil((len * SS) / (w * SS * 0.45)));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    ellipse(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, w / 2, w / 2, c, a);
  }
}

// Thick quadratic curve.
function curve(p0: [number, number], p1: [number, number], p2: [number, number], w: number, c: RGB, a: number): void {
  const pts = quad(p0, p1, p2, 40);
  for (let i = 0; i + 1 < pts.length; i++) {
    line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], w, c, a);
  }
}

// Four-point sparkle.
function sparkle(cx: number, cy: number, r: number, c: RGB, a: number): void {
  const pts: [number, number][] = [];
  const N = 16;
  for (let i = 0; i < N; i++) {
    const ang = (i / N) * Math.PI * 2;
    const rr = i % 2 === 0 ? r : r * 0.22;
    pts.push([cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr]);
  }
  poly(pts, c, a);
}

// ---------------------------------------------------------------------------
// Palette — cosy autumn room, silver-grey kitten, mustard scarf.
// ---------------------------------------------------------------------------
const WHITE = hex("#ffffff");
const FUR = hex("#b7bec8"); // silver grey
const FUR_D = hex("#8d97a5"); // deeper grey
const FUR_L = hex("#dfe4ea"); // pale grey
const FUR_W = hex("#f7f3ec"); // warm white chest
const PINK = hex("#f2a7b3");
const PINK_D = hex("#e87f96");
const NOSE = hex("#e87a8a");
const BROWN = hex("#5a4636");
const DARK = hex("#2e2a26");
const GREEN = hex("#7fae5a");
const GREEN_D = hex("#4f7d33");
const GREEN_L = hex("#b5d99a");
const MUSTARD = hex("#e8a838");
const MUSTARD_D = hex("#c98a1e");
const WICKER = hex("#b98a55");
const WICKER_D = hex("#96703f");
const WICKER_L = hex("#d3ab7c");
const LEAF = hex("#e8a13a");
const LEAF_D = hex("#c97b1e");
const LADYBIRD = hex("#d93a2b");

// ---------------------------------------------------------------------------
// Background: warm cream gradient, window glow, autumn bokeh, sparkles.
// ---------------------------------------------------------------------------
function paintBackground(): void {
  vgrad(hex("#fdf3dd"), hex("#fbe8bd"), hex("#f2d49b"));

  // Warm window light from the upper left.
  blob(300, 250, 460, hex("#fffdf2"), 0.8);
  blob(300, 250, 300, hex("#ffffff"), 0.5);

  // Soft pastel bokeh.
  const bokeh: [number, number, number, string, number][] = [
    [880, 140, 52, "#e8a13a", 0.20],
    [120, 200, 40, "#c3d9ff", 0.18],
    [940, 480, 36, "#ffb3c6", 0.20],
    [90, 560, 44, "#bfe8d8", 0.18],
    [860, 820, 48, "#e8a13a", 0.14],
    [150, 880, 34, "#c3d9ff", 0.16],
    [700, 80, 26, "#ffd166", 0.24],
    [420, 70, 22, "#ffb3c6", 0.20],
    [970, 700, 28, "#bfe8d8", 0.16],
    [60, 700, 24, "#ffd166", 0.18],
  ];
  for (const [x, y, r, col, a] of bokeh) {
    blob(x, y, r, hex(col), a);
    blob(x, y, r * 0.55, hex("#ffffff"), a * 0.5);
  }

  // Tiny sparkles.
  sparkle(180, 300, 11, WHITE, 0.5);
  sparkle(900, 320, 10, WHITE, 0.45);
  sparkle(760, 130, 9, WHITE, 0.45);
  sparkle(130, 420, 9, WHITE, 0.4);

  // A few tiny leaves drifting far away, soft and out of focus.
  ellipse(150, 160, 16, 10, LEAF, 0.35);
  ellipse(905, 260, 13, 8, LEAF_D, 0.3);
}

// ---------------------------------------------------------------------------
// The drifting autumn leaf the kitten is reaching for (top right).
// ---------------------------------------------------------------------------
function mapleLeaf(cx: number, cy: number, s: number, rot: number, c: RGB, cd: RGB, a: number): void {
  // Five-lobed maple-ish leaf built from a star-ish polygon, rotated.
  const lobes: [number, number][] = [
    [0, -52], [12, -30], [38, -42], [30, -14], [52, -8],
    [28, 6], [34, 30], [12, 20], [8, 44], [0, 24],
    [-8, 44], [-12, 20], [-34, 30], [-28, 6], [-52, -8],
    [-30, -14], [-38, -42], [-12, -30],
  ];
  const pts: [number, number][] = lobes.map(([x, y]) => {
    const px2 = (x * s) / 52;
    const py2 = (y * s) / 52;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    return [cx + px2 * cos - py2 * sin, cy + px2 * sin + py2 * cos] as [number, number];
  });
  poly(pts, c, a);
  // Leaf veins.
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const vx = (dx: number, dy: number): [number, number] => [
    cx + (dx * s) / 52 * cos - (dy * s) / 52 * sin,
    cy + (dx * s) / 52 * sin + (dy * s) / 52 * cos,
  ];
  line(...vx(0, 40), ...vx(0, -48), 2.5, cd, 0.7 * a);
  line(...vx(0, 10), ...vx(38, -30), 2, cd, 0.55 * a);
  line(...vx(0, 10), ...vx(-38, -30), 2, cd, 0.55 * a);
  // Stem.
  curve(vx(0, 40), vx(6, 58), vx(14, 66), 3, cd, 0.8 * a);
}

function paintLeaf(): void {
  mapleLeaf(830, 165, 62, 0.5, LEAF, LEAF_D, 1);
  // Soft highlight on the leaf.
  mapleLeaf(822, 152, 40, 0.5, hex("#f6c25e"), LEAF_D, 0.35);
}

// ---------------------------------------------------------------------------
// The wicker basket.
// ---------------------------------------------------------------------------
function paintBasket(): void {
  // Soft ground shadow.
  blob(512, 990, 360, hex("#a1763f"), 0.16);
  blob(512, 990, 260, hex("#a1763f"), 0.12);

  // Basket body: rounded tub from the rim down past the bottom edge.
  const rimY = 800;
  const cx = 512;
  const rx = 385;
  // Body silhouette.
  poly(
    [
      [cx - rx, rimY],
      [cx - rx + 26, 1024],
      [cx + rx - 26, 1024],
      [cx + rx, rimY],
    ],
    WICKER,
    1,
  );
  // Horizontal weave bands.
  const bands: [number, number, RGB][] = [
    [838, 868, WICKER_D],
    [878, 908, WICKER_L],
    [918, 948, WICKER_D],
    [958, 988, WICKER_L],
    [996, 1024, WICKER_D],
  ];
  for (const [y0, y1, col] of bands) {
    // Each band is a slightly narrower trapezoid slice.
    const t0 = (y0 - rimY) / (1024 - rimY);
    const t1 = (y1 - rimY) / (1024 - rimY);
    const x0a = cx - rx + 26 * t0;
    const x1a = cx + rx - 26 * t0;
    const x0b = cx - rx + 26 * t1;
    const x1b = cx + rx - 26 * t1;
    poly([[x0a, y0], [x1a, y0], [x1b, y1], [x0b, y1]], col, 0.55);
  }
  // Vertical slats.
  for (let i = 0; i < 15; i++) {
    const t = i / 14;
    const xTop = cx - rx + 24 + t * (2 * rx - 48);
    const xBot = cx - (rx - 26) + 24 + t * (2 * (rx - 26) - 48);
    line(xTop, rimY + 6, xBot, 1020, 9, WICKER_D, 0.35);
  }
  // Thick rim: a rounded band at the top, slightly darker underneath.
  ellipse(cx, rimY, rx + 6, 34, WICKER_D, 1);
  ellipse(cx, rimY - 8, rx + 6, 34, WICKER, 1);
  ellipse(cx, rimY - 10, rx - 6, 26, WICKER_L, 0.85);
  // Inner shadow of the basket mouth.
  ellipse(cx, rimY - 6, rx - 34, 20, hex("#7c5a2e"), 0.55);
}

// ---------------------------------------------------------------------------
// The kitten.
// ---------------------------------------------------------------------------
function ear(cx: number, tipX: number, tipY: number, flip: boolean): void {
  const baseL: [number, number] = [cx - 74, 268];
  const baseR: [number, number] = [cx + 74, 268];
  const tip: [number, number] = [tipX, tipY];
  const left = quad(baseL, [cx - 92, 180], tip, 18);
  const right = quad(tip, [cx + 92, 180], baseR, 18);
  poly([...left, ...right.slice(1)], FUR, 1);
  // Inner ear, soft pink.
  const inL: [number, number] = [cx - 44, 254];
  const inR: [number, number] = [cx + 44, 254];
  const inTip: [number, number] = [tipX + (flip ? -8 : 8), tipY + 40];
  const iLeft = quad(inL, [cx - 54, 195], inTip, 14);
  const iRight = quad(inTip, [cx + 54, 195], inR, 14);
  poly([...iLeft, ...iRight.slice(1)], PINK, 0.95);
  poly([...iLeft, ...iRight.slice(1)], hex("#fbd3dc"), 0.3);
  // Ear fur tufts at the base.
  for (let i = 0; i < 6; i++) {
    const t = rand();
    const x = cx - 50 + t * 100;
    line(x, 262, x + (rand() - 0.5) * 24, 262 - 14 - rand() * 12, 5, FUR_L, 0.8);
  }
}

function furTuft(cx: number, cy: number, ang: number, len: number, c: RGB, a: number): void {
  const dx = Math.cos(ang);
  const dy = Math.sin(ang);
  line(cx, cy, cx + dx * len, cy + dy * len, 5.5, c, a);
}

function paintKitten(): void {
  // Body / fluffy chest rising out of the basket (behind the rim, drawn
  // before the basket rim band so the rim overlaps the chest bottom).
  ellipse(512, 860, 300, 240, FUR_W, 1);
  ellipse(512, 860, 300, 240, FUR, 0.12);
  ellipse(512, 830, 220, 160, hex("#fffdf6"), 0.55);

  // Ears (behind the head).
  ear(352, 318, 108, false);
  ear(672, 706, 108, true);

  // Head: big soft ellipse.
  ellipse(512, 440, 272, 258, FUR, 1);
  ellipse(512, 458, 256, 240, FUR_L, 0.5);
  ellipse(512, 478, 222, 208, FUR_W, 0.45);

  // Cheek fluff tufts.
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const ang = Math.PI * (0.72 + t * 0.28);
    furTuft(512 + Math.cos(ang) * 262, 440 + Math.sin(ang) * 248, ang + 0.25, 18 + rand() * 10, FUR, 0.7);
  }
  for (let i = 0; i < 8; i++) {
    const t = i / 7;
    const ang = Math.PI * (1.0 - t * 0.28);
    furTuft(512 + Math.cos(ang) * 262, 440 + Math.sin(ang) * 248, ang - 0.25, 18 + rand() * 10, FUR, 0.7);
  }

  // Forehead tabby stripes — soft, curved, low contrast grey.
  curve([452, 240], [478, 272], [492, 302], 13, FUR_D, 0.5);
  curve([512, 232], [512, 268], [512, 300], 13, FUR_D, 0.5);
  curve([572, 240], [546, 272], [532, 302], 13, FUR_D, 0.5);
  curve([424, 272], [452, 296], [472, 320], 10, FUR_D, 0.35);
  curve([600, 272], [572, 296], [552, 320], 10, FUR_D, 0.35);

  // Muzzle: pale cream patch around nose and mouth.
  ellipse(512, 566, 104, 74, FUR_W, 0.95);
  ellipse(512, 556, 78, 54, hex("#fffdf6"), 0.8);

  // Blush.
  blob(366, 528, 48, PINK, 0.45);
  blob(658, 528, 48, PINK, 0.45);

  // ---- Eyes: big, round, green, looking up. ----
  for (const side of [-1, 1]) {
    const ex = 512 + side * 112;
    const ey = 428;
    // Eye white.
    ellipse(ex, ey, 62, 76, WHITE, 1);
    // Iris: green, layered.
    ellipse(ex, ey + 2, 56, 70, GREEN_D, 1);
    ellipse(ex, ey + 2, 48, 62, GREEN, 1);
    ellipse(ex, ey - 6, 36, 48, hex("#93c475"), 0.9);
    ellipse(ex, ey - 12, 24, 32, GREEN_L, 0.8);
    // Iris fibres: fine darker spokes.
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2 + rand() * 0.1;
      const r0 = 11 + rand() * 5;
      const r1 = 44 + rand() * 5;
      line(
        ex + Math.cos(a) * r0,
        ey + 2 + Math.sin(a) * r0 * 1.15,
        ex + Math.cos(a) * r1,
        ey + 2 + Math.sin(a) * r1 * 1.15,
        2.5,
        hex("#3e6627"),
        0.35,
      );
    }
    // Pupil: tall soft vertical oval, slightly up (looking up at the leaf).
    ellipse(ex, ey - 4, 15, 42, hex("#241a12"), 1);
    ellipse(ex, ey - 4, 15, 42, hex("#000000"), 0.55);
    // Catchlights: one big, one small.
    ellipse(ex - 20, ey - 26, 14, 14, WHITE, 0.98);
    ellipse(ex + 18, ey + 22, 6.5, 6.5, WHITE, 0.9);
    // Upper lash line.
    curve([ex - 58, ey - 36], [ex, ey - 80], [ex + 58, ey - 36], 7, BROWN, 0.85);
    // Lower lid shadow.
    curve([ex - 44, ey + 58], [ex, ey + 72], [ex + 44, ey + 58], 4, FUR_D, 0.4);
  }

  // ---- Nose, mouth. ----
  const noseTop: [number, number] = [512, 522];
  const noseL: [number, number] = [488, 546];
  const noseR: [number, number] = [536, 546];
  poly(
    [
      ...quad(noseL, [498, 522], noseTop, 8),
      ...quad(noseTop, [526, 522], noseR, 8),
      ...quad(noseR, [512, 560], noseL, 10).slice(1),
    ],
    NOSE,
    1,
  );
  ellipse(512, 532, 18, 8, hex("#ff9fb0"), 0.9); // nose shine
  // Philtrum + mouth ("w" shape).
  line(512, 550, 512, 568, 4, BROWN, 0.8);
  curve([512, 568], [494, 586], [474, 576], 4.5, BROWN, 0.85);
  curve([512, 568], [530, 586], [550, 576], 4.5, BROWN, 0.85);

  // ---- Whiskers: long, fine, gently curved. ----
  for (const side of [-1, 1]) {
    const bx = 512 + side * 140;
    curve([bx, 522], [bx + side * 85, 512], [bx + side * 175, 498], 3.5, hex("#fffaf0"), 0.9);
    curve([bx, 544], [bx + side * 87, 546], [bx + side * 180, 552], 3.5, hex("#fffaf0"), 0.9);
    curve([bx, 564], [bx + side * 83, 578], [bx + side * 170, 602], 3.5, hex("#fffaf0"), 0.9);
  }

  // ---- Fur texture: short strokes along the head's edge. ----
  for (let i = 0; i < 240; i++) {
    const a = rand() * Math.PI * 2;
    if (a > Math.PI * 0.18 && a < Math.PI * 0.82) continue;
    if (a > Math.PI * 1.28 && a < Math.PI * 1.72) continue;
    const rr = 0.88 + rand() * 0.11;
    const x = 512 + Math.cos(a) * 272 * rr;
    const y = 440 + Math.sin(a) * 258 * rr;
    const len = 8 + rand() * 10;
    const col = rand() < 0.5 ? FUR_D : FUR_L;
    line(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len, 3.5, col, 0.22 + rand() * 0.2);
  }
  // Forehead fluff between the ears.
  for (let i = 0; i < 55; i++) {
    const x = 410 + rand() * 204;
    const y = 190 + rand() * 55;
    line(x, y, x + (rand() - 0.5) * 10, y - 8 - rand() * 10, 3.5, rand() < 0.5 ? FUR_D : FUR_L, 0.4);
  }

  // Warm rim light on the left side of the face (window light).
  for (let i = 0; i < 36; i++) {
    const a = Math.PI - 0.55 + rand() * 1.1;
    const x = 512 + Math.cos(a) * 266;
    const y = 440 + Math.sin(a) * 252;
    line(x, y, x + Math.cos(a) * 12, y + Math.sin(a) * 12, 4, hex("#fff3cf"), 0.5);
  }
}

// ---------------------------------------------------------------------------
// Ladybug perched on the nose — the tiny surprise.
// ---------------------------------------------------------------------------
function paintLadybug(): void {
  const bx = 512;
  const by = 520;
  // Little legs first (under the shell).
  for (const side of [-1, 1]) {
    line(bx + side * 10, by + 2, bx + side * 20, by + 8, 2, DARK, 0.9);
    line(bx + side * 10, by + 6, bx + side * 20, by + 12, 2, DARK, 0.9);
  }
  // Shell: red dome with a centre split.
  ellipse(bx, by, 15, 12, LADYBIRD, 1);
  ellipse(bx, by - 3, 11, 8, hex("#f05545"), 0.9);
  line(bx, by - 10, bx, by + 10, 2, DARK, 0.8);
  // Spots.
  ellipse(bx - 7, by - 4, 3, 3, DARK, 1);
  ellipse(bx + 7, by - 4, 3, 3, DARK, 1);
  ellipse(bx - 6, by + 5, 2.5, 2.5, DARK, 1);
  ellipse(bx + 6, by + 5, 2.5, 2.5, DARK, 1);
  // Head + antennae.
  ellipse(bx, by - 12, 6, 5, DARK, 1);
  curve([bx - 3, by - 15], [bx - 8, by - 22], [bx - 11, by - 24], 1.5, DARK, 0.9);
  curve([bx + 3, by - 15], [bx + 8, by - 22], [bx + 11, by - 24], 1.5, DARK, 0.9);
  // Shine.
  ellipse(bx - 5, by - 6, 3, 2.5, WHITE, 0.8);
}

// ---------------------------------------------------------------------------
// Mustard knitted scarf around the neck, with a knot and short tails.
// ---------------------------------------------------------------------------
function paintScarf(): void {
  const cx = 512;
  const half = 188;
  const bandTop = 632;
  const bandBot = 700;
  // Soft shadow the band casts on the chest.
  ellipse(cx, bandBot + 12, half + 6, 16, hex("#8a6a3a"), 0.18);

  // The band: knit rows that dip gently in the middle, following the chin.
  const dip = (x: number): number => 16 * (1 - ((x - cx) / half) ** 2);
  for (let y = bandTop; y < bandBot; y += 11) {
    const col = Math.floor((y - bandTop) / 11) % 2 === 0 ? MUSTARD : MUSTARD_D;
    const pts: [number, number][] = [];
    for (let i = 0; i <= 28; i++) {
      const tt = i / 28;
      const x = cx - half + tt * 2 * half;
      pts.push([x, y + dip(x)]);
    }
    for (let i = 0; i + 1 < pts.length; i++) {
      line(pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], 10, col, 1);
    }
  }
  // Rounded ends.
  ellipse(cx - half, bandTop + 30, 12, 30, MUSTARD, 1);
  ellipse(cx + half, bandTop + 30, 12, 30, MUSTARD, 1);
  // Vertical knit ribs, following the dip.
  for (let x = cx - half + 10; x <= cx + half - 10; x += 17) {
    line(x, bandTop + 4 + dip(x), x, bandBot - 4 + dip(x), 3, MUSTARD_D, 0.3);
  }

  // Knot at the right end of the band.
  const kx = cx + half + 6;
  const ky = bandTop + 32;
  ellipse(kx, ky, 30, 26, MUSTARD_D, 1);
  ellipse(kx, ky, 24, 20, MUSTARD, 1);
  ellipse(kx - 6, ky - 6, 10, 8, hex("#f6c25e"), 0.7);
  // Two short tails hanging from the knot over the basket rim.
  poly([[kx - 12, ky + 14], [kx + 8, ky + 14], [kx + 16, ky + 96], [kx - 4, ky + 98]], MUSTARD, 1);
  poly([[kx + 10, ky + 14], [kx + 26, ky + 16], [kx + 30, ky + 84], [kx + 14, ky + 82]], MUSTARD_D, 0.85);
  for (let y = ky + 24; y < ky + 92; y += 13) {
    line(kx - 10, y, kx + 12, y + 2, 3, MUSTARD_D, 0.35);
  }
  for (let i = 0; i < 4; i++) {
    const x = kx - 2 + i * 9;
    line(x, ky + 96, x + (rand() - 0.5) * 5, ky + 116 + rand() * 8, 4, MUSTARD, 0.95);
  }
  for (let i = 0; i < 3; i++) {
    const x = kx + 16 + i * 8;
    line(x, ky + 82, x + (rand() - 0.5) * 5, ky + 100 + rand() * 8, 4, MUSTARD_D, 0.95);
  }
}

// ---------------------------------------------------------------------------
// One little paw draped over the basket rim (right side).
// ---------------------------------------------------------------------------
function paintPaw(): void {
  // Paw draped over the rim, toes pointing down the basket's front — no
  // visible forearm: the leg stays inside the basket, as it would in life.
  ellipse(772, 800, 54, 40, FUR_L, 1);
  ellipse(772, 792, 40, 28, hex("#eef1f5"), 0.6);
  ellipse(772, 808, 22, 14, PINK, 0.95); // main pad
  ellipse(750, 786, 9.5, 10.5, PINK, 0.95);
  ellipse(772, 780, 9.5, 10.5, PINK, 0.95);
  ellipse(794, 786, 9.5, 10.5, PINK, 0.95);
  // Toe separations.
  line(760, 788, 764, 806, 3, FUR_D, 0.4);
  line(784, 788, 780, 806, 3, FUR_D, 0.4);
  // A few fur strokes on the paw's top.
  for (let i = 0; i < 14; i++) {
    const x = 736 + rand() * 72;
    const y = 766 + rand() * 18;
    line(x, y, x + (rand() - 0.5) * 8, y - 7 - rand() * 6, 3, rand() < 0.5 ? FUR_D : FUR_L, 0.4);
  }
}

// ---------------------------------------------------------------------------
// Dusty-blue yarn ball at the basket's foot + a fallen leaf.
// ---------------------------------------------------------------------------
function paintYarn(): void {
  const yx = 178;
  const yy = 918;
  ellipse(yx, yy, 84, 78, hex("#5d8aa8"), 1);
  ellipse(yx, yy, 76, 70, hex("#7fa8c9"), 1);
  ellipse(yx - 17, yy - 19, 50, 40, hex("#a3c4db"), 0.8);
  for (let i = 0; i < 5; i++) {
    const y = yy - 46 + i * 21;
    curve([yx - 64, y], [yx, y + 11], [yx + 64, y - 2], 5, hex("#5d8aa8"), 0.35);
  }
  for (let i = 0; i < 4; i++) {
    const x = yx - 40 + i * 27;
    curve([x, yy - 58], [x + 10, yy], [x - 4, yy + 58], 5, hex("#5d8aa8"), 0.28);
  }
  // Loose strand curling toward the basket.
  curve([yx + 62, yy + 26], [300, 968], [392, 948], 5, hex("#7fa8c9"), 0.95);
  // One small fallen leaf resting on the basket rim.
  mapleLeaf(330, 776, 24, -0.6, LEAF, LEAF_D, 0.95);
}

// ---------------------------------------------------------------------------
// Downsample, PNG-encode (adaptive per-row filters), write /output/entry.png.
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(data.length, 0);
  out.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "ascii"), data])), 8 + data.length);
  return out;
}

function encodePNG(w: number, h: number, rgb: Buffer): Buffer {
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
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function main(): void {
  paintBackground();
  paintLeaf();
  paintKitten();
  paintLadybug();
  paintBasket();
  paintScarf();
  paintPaw();
  paintYarn();

  // Box-downsample 2x -> 1x.
  const rgb = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * SW + (x * SS + dx)) * 4;
          r += buf[i];
          g += buf[i + 1];
          b += buf[i + 2];
        }
      }
      const o = (y * W + x) * 3;
      const n = SS * SS;
      rgb[o] = Math.round((r / n) * 255);
      rgb[o + 1] = Math.round((g / n) * 255);
      rgb[o + 2] = Math.round((b / n) * 255);
    }
  }

  const png = encodePNG(W, H, rgb);
  fs.mkdirSync("/output", { recursive: true });
  fs.writeFileSync("/output/entry.png", png);
  console.log(`wrote /output/entry.png ${png.length} bytes (${W}x${H})`);
}

main();
