// One Image: The Cat Is Innocent — a deterministic picture renderer.
//
// The program draws one single-frame joke as a 1024x1024 PNG: a big orange
// tabby sitting perfectly upright and composed, eyes wide and blameless,
// paws neatly together — while right beside it lies the evidence: a tipped
// terracotta pot, spilled soil, scattered leaves, and a pawprint trail that
// runs from the mess straight to the cat's feet. One green leaf stuck on
// the cat's head and a soil crumb on its whisker finish the alibi's
// collapse. No caption: the gag has to read from the image alone, even at
// thumbnail size, so the composition is three huge readable shapes — cat,
// pot, pawprint trail — in flat high-contrast colours, with the trail drawn
// in the foreground so nothing hides it.
//
// Everything is drawn by hand with signed-distance shapes (circles,
// ellipses, rounded boxes, capsules, triangles) rasterised into an RGB
// buffer with edge antialiasing, then encoded as a PNG with node:zlib.
// No network, no clock, no randomness: two runs produce byte-identical
// output. The PNG is at most 1 MiB and 1024x1024, inside the gate.

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

const WIDTH = 1024;
const HEIGHT = 1024;
const MAX_BYTES = 1_048_576;

type RGB = [number, number, number];

// ---------------------------------------------------------------- palette
const WALL: RGB = [245, 223, 172]; // warm cream wall
const WALL_SHADE: RGB = [238, 210, 150]; // slightly deeper cream, upper band
const FLOOR: RGB = [201, 138, 75]; // warm wood floor
const FLOOR_DARK: RGB = [169, 111, 53]; // plank lines
const FLOOR_LIGHT: RGB = [214, 156, 92]; // plank highlight
const SHADOW: RGB = [90, 60, 30]; // soft ground shadow
const POT: RGB = [201, 106, 59]; // terracotta pot
const POT_DARK: RGB = [168, 84, 44]; // pot rim / shade
const POT_INNER: RGB = [122, 59, 30]; // pot opening
const SOIL: RGB = [74, 50, 32]; // spilled soil
const SOIL_LIGHT: RGB = [91, 61, 38];
const LEAF: RGB = [78, 138, 63]; // plant green
const LEAF_LIGHT: RGB = [103, 162, 78];
const STEM: RGB = [74, 110, 52];
const CAT: RGB = [232, 145, 58]; // orange tabby
const CAT_DARK: RGB = [201, 111, 30]; // tabby stripes
const CREAM: RGB = [251, 238, 211]; // belly, muzzle
const PINK: RGB = [232, 122, 122]; // nose, inner ear, paw pads
const PINK_DARK: RGB = [214, 96, 96];
const EYE_WHITE: RGB = [255, 255, 255];
const PUPIL: RGB = [46, 31, 20];
const INK: RGB = [74, 50, 32]; // whiskers, mouth, pawprints

// ---------------------------------------------------------------- canvas
const buf = new Uint8Array(WIDTH * HEIGHT * 3);

function put(x: number, y: number, c: RGB, alpha: number): void {
  if (x < 0 || y < 0 || x >= WIDTH || y >= HEIGHT) return;
  if (alpha <= 0) return;
  if (alpha > 1) alpha = 1;
  const i = (y * WIDTH + x) * 3;
  buf[i] = Math.round(buf[i] * (1 - alpha) + c[0] * alpha);
  buf[i + 1] = Math.round(buf[i + 1] * (1 - alpha) + c[1] * alpha);
  buf[i + 2] = Math.round(buf[i + 2] * (1 - alpha) + c[2] * alpha);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// Coverage from a signed distance in pixels: 1 just inside, 0 just outside.
function cover(distPx: number): number {
  return clamp01(0.5 - distPx);
}

function fillAll(c: RGB): void {
  for (let i = 0; i < WIDTH * HEIGHT; i++) {
    buf[i * 3] = c[0];
    buf[i * 3 + 1] = c[1];
    buf[i * 3 + 2] = c[2];
  }
}

function rect(x0: number, y0: number, x1: number, y1: number, c: RGB): void {
  const xa = Math.max(0, Math.floor(x0));
  const xb = Math.min(WIDTH - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0));
  const yb = Math.min(HEIGHT - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) put(x, y, c, 1);
  }
}

// Ellipse, optionally rotated (radians), with antialiased edge.
function ellipse(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rot: number,
  c: RGB,
  alpha = 1,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const r = Math.max(rx, ry) + 2;
  const xa = Math.max(0, Math.floor(cx - r));
  const xb = Math.min(WIDTH - 1, Math.ceil(cx + r));
  const ya = Math.max(0, Math.floor(cy - r));
  const yb = Math.min(HEIGHT - 1, Math.ceil(cy + r));
  const scale = Math.min(rx, ry);
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      const d = Math.sqrt((lx / rx) * (lx / rx) + (ly / ry) * (ly / ry)) - 1;
      put(x, y, c, alpha * cover(d * scale));
    }
  }
}

function circle(cx: number, cy: number, r: number, c: RGB, alpha = 1): void {
  ellipse(cx, cy, r, r, 0, c, alpha);
}

// Rounded box centred at (cx, cy).
function roundBox(
  cx: number,
  cy: number,
  w: number,
  h: number,
  r: number,
  c: RGB,
  alpha = 1,
): void {
  const hw = w / 2;
  const hh = h / 2;
  const xa = Math.max(0, Math.floor(cx - hw - 2));
  const xb = Math.min(WIDTH - 1, Math.ceil(cx + hw + 2));
  const ya = Math.max(0, Math.floor(cy - hh - 2));
  const yb = Math.min(HEIGHT - 1, Math.ceil(cy + hh + 2));
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const qx = Math.abs(x + 0.5 - cx) - (hw - r);
      const qy = Math.abs(y + 0.5 - cy) - (hh - r);
      const ox = Math.max(qx, 0);
      const oy = Math.max(qy, 0);
      const d = Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(qx, qy), 0) - r;
      put(x, y, c, alpha * cover(d));
    }
  }
}

// Thick line segment (capsule) with round caps.
function capsule(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rad: number,
  c: RGB,
  alpha = 1,
): void {
  const xa = Math.max(0, Math.floor(Math.min(x1, x2) - rad - 2));
  const xb = Math.min(WIDTH - 1, Math.ceil(Math.max(x1, x2) + rad + 2));
  const ya = Math.max(0, Math.floor(Math.min(y1, y2) - rad - 2));
  const yb = Math.min(HEIGHT - 1, Math.ceil(Math.max(y1, y2) + rad + 2));
  const vx = x2 - x1;
  const vy = y2 - y1;
  const len2 = vx * vx + vy * vy;
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5 - x1;
      const py = y + 0.5 - y1;
      let t = len2 === 0 ? 0 : (px * vx + py * vy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - vx * t;
      const dy = py - vy * t;
      const d = Math.sqrt(dx * dx + dy * dy) - rad;
      put(x, y, c, alpha * cover(d));
    }
  }
}

// Filled triangle with antialiased edges.
function triangle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
  c: RGB,
  alpha = 1,
): void {
  const xa = Math.max(0, Math.floor(Math.min(x1, x2, x3) - 2));
  const xb = Math.min(WIDTH - 1, Math.ceil(Math.max(x1, x2, x3) + 2));
  const ya = Math.max(0, Math.floor(Math.min(y1, y2, y3) - 2));
  const yb = Math.min(HEIGHT - 1, Math.ceil(Math.max(y1, y2, y3) + 2));
  const d1 = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
  const edge = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    px: number,
    py: number,
  ): number => {
    const ex = bx - ax;
    const ey = by - ay;
    const len = Math.sqrt(ex * ex + ey * ey);
    return ((px - ax) * ey - (py - ay) * ex) / len;
  };
  for (let y = ya; y <= yb; y++) {
    for (let x = xa; x <= xb; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const s1 = (x2 - x1) * (py - y1) - (y2 - y1) * (px - x1);
      const s2 = (x3 - x2) * (py - y2) - (y3 - y2) * (px - x2);
      const s3 = (x1 - x3) * (py - y3) - (y1 - y3) * (px - x3);
      const inside =
        (d1 > 0 && s1 >= 0 && s2 >= 0 && s3 >= 0) ||
        (d1 < 0 && s1 <= 0 && s2 <= 0 && s3 <= 0);
      if (!inside) continue;
      // Distance to the nearest edge: a pixel centred on the boundary is
      // half covered, one half a pixel or more inside is fully covered.
      const e = Math.min(
        Math.abs(edge(x1, y1, x2, y2, px, py)),
        Math.abs(edge(x2, y2, x3, y3, px, py)),
        Math.abs(edge(x3, y3, x1, y1, px, py)),
      );
      put(x, y, c, alpha * clamp01(0.5 + e));
    }
  }
}

// One paw print: a big pad plus three toes, rotated by `rot`.
function pawPrint(
  cx: number,
  cy: number,
  scale: number,
  rot: number,
  c: RGB,
): void {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const spot = (lx: number, ly: number, rx: number, ry: number): void => {
    const wx = cx + lx * cos - ly * sin;
    const wy = cy + lx * sin + ly * cos;
    ellipse(wx, wy, rx * scale, ry * scale, rot, c);
  };
  spot(0, 10, 16, 12); // main pad
  spot(-20, -12, 7, 9); // toes
  spot(0, -18, 7, 9);
  spot(20, -12, 7, 9);
}

// ---------------------------------------------------------------- scene
function drawScene(): void {
  // Wall and floor.
  fillAll(WALL);
  rect(0, 0, WIDTH, 130, WALL_SHADE); // soft upper band, like light
  rect(0, 700, WIDTH, HEIGHT, FLOOR);
  rect(0, 700, WIDTH, 712, FLOOR_DARK); // baseboard
  // Plank seams on the floor.
  for (const y of [790, 880, 968]) {
    rect(0, y, WIDTH, y + 3, FLOOR_DARK);
    rect(0, y + 3, WIDTH, y + 5, FLOOR_LIGHT);
  }

  // Ground shadows (drawn before the objects that cast them).
  ellipse(255, 905, 200, 26, 0, SHADOW, 0.22); // under the pot + spill
  ellipse(690, 950, 250, 30, 0, SHADOW, 0.22); // under the cat

  // --- The evidence, left: the tipped pot, spilled soil, scattered leaves.
  // Pot lying on its side, opening to the left, slightly bigger now so the
  // mess reads at thumbnail size.
  ellipse(258, 812, 118, 88, -0.35, POT); // pot body
  ellipse(172, 846, 28, 82, -0.35, POT_DARK); // rim ring
  ellipse(169, 849, 15, 64, -0.35, POT_INNER); // dark opening
  // Soil spilling out of the pot toward the right.
  ellipse(352, 872, 140, 32, 0.1, SOIL);
  ellipse(438, 888, 74, 18, -0.1, SOIL_LIGHT);
  ellipse(298, 892, 48, 14, 0.2, SOIL_LIGHT);
  circle(398, 856, 10, SOIL);
  circle(478, 876, 8, SOIL);
  // The plant, uprooted: leaves and stems scattered around the spill.
  capsule(300, 850, 250, 800, 6, STEM);
  ellipse(238, 792, 34, 13, -0.6, LEAF);
  ellipse(262, 776, 30, 12, 0.5, LEAF_LIGHT);
  ellipse(420, 830, 32, 12, 0.9, LEAF);
  ellipse(452, 852, 26, 11, -0.4, LEAF_LIGHT);
  ellipse(340, 806, 28, 11, 1.2, LEAF);
  circle(318, 830, 7, LEAF_LIGHT);
  // One stray leaf flung further right, mid-trail.
  ellipse(486, 906, 26, 11, 0.7, LEAF);

  // --- The cat, right: sitting upright, perfectly composed, far too calm.
  // Body: big sitting torso.
  ellipse(690, 690, 195, 235, 0, CAT);
  // Haunches at the base.
  ellipse(545, 880, 95, 85, 0, CAT);
  ellipse(835, 880, 95, 85, 0, CAT);
  // Cream belly.
  ellipse(690, 760, 118, 155, 0, CREAM);
  // Tabby stripes on the body flanks (short, inside the silhouette).
  capsule(520, 600, 566, 648, 10, CAT_DARK);
  capsule(512, 690, 560, 726, 10, CAT_DARK);
  capsule(860, 600, 814, 648, 10, CAT_DARK);
  capsule(868, 690, 820, 726, 10, CAT_DARK);
  // Tail curled on the floor to the right of the cat, in front of the
  // floor but clear of the body, so it actually shows.
  capsule(862, 906, 946, 928, 26, CAT);
  capsule(946, 928, 928, 976, 26, CAT);
  capsule(928, 976, 848, 978, 26, CAT_DARK); // darker tail tip
  // Front legs and paws, neatly together.
  capsule(648, 780, 644, 900, 30, CAT);
  capsule(732, 780, 736, 900, 30, CAT);
  ellipse(644, 912, 44, 26, 0, CAT);
  ellipse(736, 912, 44, 26, 0, CAT);
  capsule(628, 922, 628, 934, 4, PINK_DARK); // toe lines
  capsule(644, 924, 644, 936, 4, PINK_DARK);
  capsule(660, 922, 660, 934, 4, PINK_DARK);
  capsule(720, 922, 720, 934, 4, PINK_DARK);
  capsule(736, 924, 736, 936, 4, PINK_DARK);
  capsule(752, 922, 752, 934, 4, PINK_DARK);

  // Ears, behind the head.
  triangle(536, 268, 588, 176, 632, 272, CAT);
  triangle(748, 272, 792, 176, 844, 268, CAT);
  triangle(556, 258, 586, 200, 612, 262, PINK);
  triangle(768, 262, 794, 200, 824, 258, PINK);
  // Head.
  circle(690, 380, 192, CAT);
  // Forehead stripes.
  capsule(646, 222, 646, 262, 9, CAT_DARK);
  capsule(690, 210, 690, 254, 9, CAT_DARK);
  capsule(734, 222, 734, 262, 9, CAT_DARK);
  // Cream muzzle.
  ellipse(690, 468, 98, 62, 0, CREAM);
  // The eyes: huge, round, wide open, looking up and to the side —
  // the classic "who, me?" stare.
  circle(622, 356, 44, EYE_WHITE);
  circle(758, 356, 44, EYE_WHITE);
  circle(630, 346, 19, PUPIL);
  circle(766, 346, 19, PUPIL);
  circle(636, 340, 6, EYE_WHITE);
  circle(772, 340, 6, EYE_WHITE);
  // Pink nose and tiny mouth.
  triangle(672, 436, 708, 436, 690, 456, PINK);
  capsule(690, 456, 690, 474, 4, PINK_DARK);
  capsule(690, 474, 668, 486, 4, PINK_DARK);
  capsule(690, 474, 712, 486, 4, PINK_DARK);
  // Whiskers.
  capsule(612, 452, 512, 428, 3, INK);
  capsule(614, 470, 516, 470, 3, INK);
  capsule(612, 488, 516, 512, 3, INK);
  capsule(768, 452, 868, 428, 3, INK);
  capsule(766, 470, 864, 470, 3, INK);
  capsule(768, 488, 864, 512, 3, INK);
  // The incriminating details: a leaf stuck on the head, and a soil
  // crumb on the left whisker — the alibi, collapsing.
  ellipse(612, 196, 36, 14, -0.55, LEAF);
  capsule(640, 206, 656, 216, 4, STEM);
  circle(598, 502, 7, SOIL);
  circle(584, 516, 5, SOIL);

  // --- The pawprint trail, in the FOREGROUND: from the spill, arcing
  // across the floor to the cat's feet, so the whole joke reads at a
  // glance — nothing may hide behind the cat.
  pawPrint(452, 946, 1.0, 0.25, INK);
  pawPrint(524, 962, 1.1, -0.15, INK);
  pawPrint(596, 952, 1.15, 0.2, INK);
  pawPrint(664, 966, 1.2, -0.2, INK);
}

// ---------------------------------------------------------------- PNG encode
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodePng(): Uint8Array {
  const raw = new Uint8Array(HEIGHT * (1 + WIDTH * 3));
  for (let y = 0; y < HEIGHT; y++) {
    raw[y * (1 + WIDTH * 3)] = 0; // filter: none
    raw.set(buf.subarray(y * WIDTH * 3, (y + 1) * WIDTH * 3), y * (1 + WIDTH * 3) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, WIDTH);
  v.setUint32(4, HEIGHT);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour RGB
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    png.set(p, off);
    off += p.length;
  }
  return png;
}

// ---------------------------------------------------------------- main
function fail(message: string): never {
  console.error(`error: ${message}`);
  process.exit(1);
}

function outputDir(): string {
  return process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
}

function main(): void {
  drawScene();
  const png = encodePng();
  if (png.length > MAX_BYTES) {
    fail(`entry.png is ${png.length} bytes, gate is at most ${MAX_BYTES}`);
  }
  const dir = outputDir();
  mkdirSync(dir, { recursive: true });
  const target = join(dir, "entry.png");
  writeFileSync(target, png);
  const sha = createHash("sha256").update(png).digest("hex");
  console.log(`wrote ${WIDTH}x${HEIGHT} entry.png, ${png.length} bytes, sha256 ${sha} to ${target}`);
}

main();
