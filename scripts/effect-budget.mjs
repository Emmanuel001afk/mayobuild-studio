#!/usr/bin/env node
// Every effect must fit inside a frame.
//
// The measured cause of two reported playback stalls was per-frame effect cost
// exceeding the 30 fps budget (33.3 ms) before any video decoding — see the
// Stage 20/21 notes in MAYOCUT.md. This drives the shipped Engine.draw() at the
// top preview tier and fails if any effect is over budget, so the cost cannot
// creep back unnoticed.
//
// Deliberately NOT part of `audit`: it needs @napi-rs/canvas, and the audit must
// keep running in a checkout without native modules. Run it from CI separately.
import { createCanvas, Image } from "@napi-rs/canvas";

const docCreate = (tag) => (tag === "canvas" ? createCanvas(1, 1) : null);
globalThis.document = { createElement: docCreate, createElementNS: () => createCanvas(1, 1) };
globalThis.HTMLCanvasElement = createCanvas(1, 1).constructor;
globalThis.HTMLVideoElement = class {};
globalThis.HTMLImageElement = Image;
globalThis.Image = Image;
globalThis.ImageBitmap = class {};

const E = await import("../.diag/b-engine.mjs");
const T = await import("../.diag/b-types.mjs");

const W = 1920;
const H = 1080;
/**
 * 30 fps is 33.3 ms. The budget is set to 30 ms, deliberately BELOW the frame
 * time, for two reasons:
 *
 *   1. draw() is not the only thing in a frame — the play loop also has to
 *      composite overlays, paint the timeline UI and let the decoder run.
 *   2. A budget set exactly at the limit has no teeth: a regression that doubles
 *      a 17 ms pass still lands under 33.3 ms, so the test passes while the app
 *      stutters. Measured worst cases here are 27-28 ms, so 30 catches a real
 *      regression and still leaves room for CI noise.
 */
const BUDGET_MS = 30;

const src = createCanvas(W, H);
const sctx = src.getContext("2d");
for (let i = 0; i < 600; i++) {
  sctx.fillStyle = `hsl(${(i * 47) % 360} 70% ${20 + (i % 60)}%)`;
  sctx.fillRect((i * 97) % W, (i * 61) % H, 180, 120);
}
const SRC = new Image();
SRC.src = src.toBuffer("image/png");
await new Promise((r) => {
  SRC.onload = r;
  SRC.onerror = r;
});

function engine(effect) {
  const p = T.newProject("px", "16:9");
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
      name: "s",
      kind: "image",
      size: 10,
      createdAt: 1,
      duration: 0,
      width: W,
      height: H,
    },
  ]);
  e.els.set("img1", { el: SRC, url: "a" });
  e.previewMaxSide = 1920;
  const cv = createCanvas(1, 1);
  e.bind(cv);
  return e;
}

const EFFECTS = [
  "neon-edge",
  "heat-haze",
  "shockwave",
  "ripple",
  "glass",
  "dither",
  "halftone",
  "xray",
  "strobe",
  "displace",
  "mirror-world",
  "color-freeze",
  "glow-up",
];
// Times chosen to include each effect's most expensive moment: glow-up's reveal
// is its worst case, and a steady-state measurement would miss it entirely.
const TIMES = [0.2, 0.5, 1.0, 2.0];

let failures = 0;
console.log(`effect budgets at ${W}x${H} (30 fps budget ${BUDGET_MS} ms)`);
for (const effect of EFFECTS) {
  const e = engine(effect);
  let worst = 0;
  let worstAt = 0;
  for (const at of TIMES) {
    e.t = at;
    e.draw(); // warm
    let best = Infinity;
    for (let r = 0; r < 3; r++) {
      e.t = at;
      const t0 = process.hrtime.bigint();
      e.draw();
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (ms < best) best = ms;
    }
    if (best > worst) {
      worst = best;
      worstAt = at;
    }
  }
  const ok = worst <= BUDGET_MS;
  if (!ok) failures++;
  console.log(
    `  ${ok ? "PASS" : "FAIL"} ${effect.padEnd(13)} worst ${worst.toFixed(1)} ms at t=${worstAt}`,
  );
  e.canvas = null;
  e.ctx = null;
}
console.log("");
if (failures) {
  console.log(`EFFECT-BUDGET FAIL — ${failures} effect(s) over ${BUDGET_MS} ms`);
  process.exitCode = 1;
} else {
  console.log(`EFFECT-BUDGET PASS — all ${EFFECTS.length} effects inside ${BUDGET_MS} ms`);
}
