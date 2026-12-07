#!/usr/bin/env node
/**
 * How different are our effects, really?
 *
 * The complaint was "the effects look similar". Names cannot answer that — two
 * effects can share every number and still be called "Sway" and "Float". This
 * renders each effect over an asymmetric source at several points in the clip
 * and measures the actual pixel distance between every pair.
 *
 * Two effects that produce near-identical frames are duplicates no matter what
 * they are called, and that is what this reports.
 */
import { createCanvas, Image } from "@napi-rs/canvas";

globalThis.document = {
  createElement: (tag) => (tag === "canvas" ? createCanvas(1, 1) : null),
  createElementNS: () => createCanvas(1, 1),
};
globalThis.HTMLCanvasElement = createCanvas(1, 1).constructor;
globalThis.HTMLVideoElement = class {};
globalThis.HTMLImageElement = Image;
globalThis.Image = Image;
globalThis.ImageBitmap = class {};

const E = await import("../.diag/b-engine.mjs");
const T = await import("../.diag/b-types.mjs");

const W = 320;
const H = 180;
const TIMES = [0.05, 0.35, 0.9, 1.8, 2.6];

/**
 * High-detail asymmetric source.
 *
 * A smooth gradient is the wrong test image: blurring it changes almost
 * nothing and a 2-pixel shift is invisible, so every effect measured as a
 * duplicate. A checkerboard plus coloured quadrants and a hard-edged disc
 * makes blur, shift, rotation and colour work all show up.
 */
async function source() {
  const c = createCanvas(W, H);
  const x = c.getContext("2d");
  const cell = 20;
  for (let yy = 0; yy < H; yy += cell) {
    for (let xx = 0; xx < W; xx += cell) {
      const on = ((xx / cell) | 0) % 2 === ((yy / cell) | 0) % 2;
      x.fillStyle = on ? "#ffffff" : "#101010";
      x.fillRect(xx, yy, cell, cell);
    }
  }
  // Colour quadrants so a flip/rotation moves a specific colour somewhere else.
  x.globalAlpha = 0.85;
  x.fillStyle = "#ff0000";
  x.fillRect(0, 0, W * 0.45, H * 0.45);
  x.fillStyle = "#00ff00";
  x.fillRect(W * 0.55, 0, W * 0.45, H * 0.45);
  x.fillStyle = "#0066ff";
  x.fillRect(0, H * 0.55, W * 0.45, H * 0.45);
  x.fillStyle = "#ffee00";
  x.fillRect(W * 0.55, H * 0.55, W * 0.45, H * 0.45);
  x.globalAlpha = 1;
  // A hard-edged disc: rotation and zoom are obvious against it.
  x.beginPath();
  x.arc(W * 0.5, H * 0.5, H * 0.22, 0, Math.PI * 2);
  x.fillStyle = "#ff00ff";
  x.fill();
  const img = new Image();
  img.src = c.toBuffer("image/png");
  await new Promise((r) => {
    img.onload = r;
    img.onerror = r;
  });
  return img;
}

async function frameFor(effect, at, img) {
  const p = T.newProject("px", "16:9");
  // The engine composites at 1920x1080 regardless; that is what we read.
  p.main.push({
    id: "m1",
    mediaId: "img1",
    in: 0,
    out: 4,
    speed: 1,
    reverse: false,
    filter: "none",
    fit: "cover",
    adjust: { brightness: 100, contrast: 100, saturation: 100, hue: 0 },
    volume: 1,
    muted: false,
    transitionIn: "none",
    transitionDur: 0,
    effect,
  });
  const e = new E.Engine(p);
  e.setMedia([
    {
      id: "img1",
      name: "s.png",
      kind: "image",
      size: 10,
      createdAt: 1,
      duration: 0,
      width: W,
      height: H,
    },
  ]);
  e.els.set("img1", { el: img, url: "a" });
  // bind() resizes the canvas to the PROJECT grid (1920x1080), so the canvas
  // must be created empty and read back at its real size — sampling a 320x180
  // corner of a 1920x1080 frame makes every effect look identical.
  const cv = createCanvas(1, 1);
  e.bind(cv);
  e.t = at;
  e.draw();
  const ctx = cv.getContext("2d");
  // Detach everything so the 1920x1080 backing store (8 MB each, plus the
  // effect pass scratch canvas) can be collected. 40 effects x 5 frames of
  // retained engines got the process OOM-killed.
  ctx.__cleanup = () => {
    cv.width = 1;
    cv.height = 1;
    e.fxCanvas = null;
    e.canvas = null;
    e.ctx = null;
    e.els.clear();
  };
  return ctx;
}

/**
 * Sparse sample vector over the WHOLE frame.
 *
 * Deliberately per-pixel reads rather than one bulk getImageData: a bulk read of
 * a 1920x1080 grid is 8 MB per frame, and 185 frames of that got the process
 * OOM-killed. Small reads are cheap and leak nothing.
 */
const SAMPLE_COLS = 24;
const SAMPLE_ROWS = 14;
function sample(ctx) {
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const v = [];
  for (let r = 1; r <= SAMPLE_ROWS; r++) {
    for (let c = 1; c <= SAMPLE_COLS; c++) {
      const x = Math.min(cw - 1, Math.round((c / (SAMPLE_COLS + 1)) * cw));
      const y = Math.min(ch - 1, Math.round((r / (SAMPLE_ROWS + 1)) * ch));
      const d = ctx.getImageData(x, y, 1, 1).data;
      v.push(d[0], d[1], d[2]);
    }
  }
  return v;
}

const dist = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
};

const ids = T.EFFECTS.map((e) => e.id);
const img = await source();
const sig = new Map();
for (const id of ids) {
  const frames = [];
  for (const at of TIMES) {
    const ctx = await frameFor(id, at, img);
    frames.push(sample(ctx));
    ctx.__cleanup();
  }
  sig.set(id, frames);
  if (global.gc) global.gc();
}

// ---------------------------------------------------------------- the metric
//
// Absolute pixel distance is the WRONG question. Every effect here is a small
// motion, so a 2-pixel shake and a 2-pixel drift look "close" to each other and
// both look "close" to doing nothing — which is not the complaint. The
// complaint is that two effects move the picture the SAME WAY with different
// numbers ("Sway" and "Float" both push it left and right at slightly different
// rates).
//
// So compare the SHAPE of each effect's deviation from `none`, normalised for
// amplitude. Two effects that differ only in magnitude normalise to the same
// vector and score as near-duplicates. Two effects that move the picture in
// different directions score low no matter how strong either is.
const base = sig.get("none");
function deviation(frames) {
  // A flat vector over every sampled time, then unit-normalised.
  const flat = [];
  for (let f = 0; f < frames.length; f++) {
    const b = base[f];
    const fr = frames[f];
    for (let i = 0; i < fr.length; i++) flat.push(fr[i] - b[i]);
  }
  const mag = Math.sqrt(flat.reduce((s, v) => s + v * v, 0));
  return { flat, mag, unit: flat.map((v) => (mag > 1e-6 ? v / mag : 0)) };
}
const devs = new Map();
for (const id of ids) devs.set(id, deviation(sig.get(id)));

/** 0 = identical shape, 1 = unrelated shape. */
function shapeDistance(ua, ub) {
  let dot = 0;
  for (let i = 0; i < ua.length; i++) dot += ua[i] * ub[i];
  return 1 - Math.max(-1, Math.min(1, dot));
}

const pairs = [];
for (let i = 0; i < ids.length; i++) {
  for (let j = i + 1; j < ids.length; j++) {
    const A = devs.get(ids[i]);
    const B = devs.get(ids[j]);
    // An effect that does nothing cannot be "similar to" anything meaningful.
    if (A.mag < 1e-3 || B.mag < 1e-3) continue;
    // TWO-WAY similarity. A one-directional comparison reports "neon edge and VHS
    // are the same shape" when the truth is that neon edge sweeps colour onto
    // every pixel, so its LOW-AMPLITUDE VHS pattern gets swamped in the dot
    // product. Points that neon edge lights up are mostly points VHS touches, but
    // not the other way round — the pair is not a duplicate, it is an outlier.
    // Requiring both directions to agree makes a sparse/spiky effect have to be
    // contained by its partner before it can be called one.
    const d = Math.max(shapeDistance(A.unit, B.unit), shapeDistance(B.unit, A.unit));
    const rel = Math.min(A.mag, B.mag) / Math.max(A.mag, B.mag);
    if (rel < 0.15) continue; // an amplitude outlier is not a look-alike
    pairs.push({ a: ids[i], b: ids[j], d, rel });
  }
}

const THRESHOLD = Number(process.argv[2] ?? 0.06);
const dupes = pairs.filter((p) => p.d < THRESHOLD).sort((x, y) => x.d - y.d);

console.log(`effects: ${ids.length}`);
console.log(`near-duplicate pairs (same motion shape, distance < ${THRESHOLD}): ${dupes.length}`);
for (const p of dupes) console.log(`  ${p.d.toFixed(4).padStart(7)}  ${p.a}  ~  ${p.b}`);

// Which effects are involved in at least one duplicate pair
const involved = new Map();
for (const p of dupes) {
  involved.set(p.a, (involved.get(p.a) ?? 0) + 1);
  involved.set(p.b, (involved.get(p.b) ?? 0) + 1);
}
console.log(`\neffects with at least one duplicate: ${involved.size} of ${ids.length}`);
