#!/usr/bin/env node
/**
 * Pixel-level verification for the MayoCut renderer.
 *
 * WHY THIS EXISTS
 * ---------------
 * Every stage so far has had to say "there is no rasteriser in this
 * environment, so the wiring is asserted but no pixel was looked at". That is an
 * honest limit, but it let a whole class of bug through: a curve that is read,
 * stored, plotted — and then never applied. Source regexes cannot catch that,
 * because the call is right there; only the output can.
 *
 * `@napi-rs/canvas` is a real Skia-backed canvas, so the engine can be driven
 * exactly as the browser drives it and the resulting pixels inspected. This
 * script renders solid-colour sources through the real `Engine.draw()` and
 * asserts the numbers that come out.
 *
 * It is deliberately a separate script from `audit.mjs`: that one bundle is pure
 * logic with no dependencies, and this one needs a native canvas. Keeping them
 * apart means a checkout without the native module still runs the audit.
 */
import { createCanvas, Image } from "@napi-rs/canvas";
import assert from "node:assert/strict";

// --- the minimum browser surface the engine touches --------------------------
const docCreate = (tag) => {
  if (tag === "canvas") return createCanvas(1, 1);
  return null;
};
globalThis.document = { createElement: docCreate, createElementNS: () => createCanvas(1, 1) };
globalThis.HTMLCanvasElement = createCanvas(1, 1).constructor;
globalThis.HTMLVideoElement = class {};
globalThis.HTMLImageElement = Image;
globalThis.Image = Image;
globalThis.ImageBitmap = class {};

const E = await import("../.diag/b-engine.mjs");
const T = await import("../.diag/b-types.mjs");
const PC = await import("../.diag/b-property-curves.mjs");

let passed = 0;
let failed = 0;
const results = [];
async function t(name, fn) {
  try {
    await fn();
    passed++;
    results.push(["PASS", name, ""]);
  } catch (e) {
    failed++;
    results.push(["FAIL", name, e.message]);
  }
}

// --- harness ----------------------------------------------------------------

/** A solid-colour PNG the engine can treat as an image clip. */
async function solid(r, g, b, w = 320, h = 180) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = `rgb(${r},${g},${b})`;
  x.fillRect(0, 0, w, h);
  const img = new Image();
  img.src = c.toBuffer("image/png");
  await new Promise((res) => {
    img.onload = res;
    img.onerror = res;
  });
  return img;
}

/** An ASYMMETRIC source: left half red, right half blue, top strip green.
 *  Solid colours cannot tell a flip from a no-op — this one can, because every
 *  candidate flip moves a different colour into a different corner. */
async function corners(w = 320, h = 180) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  x.fillStyle = "#ff0000";
  x.fillRect(0, 0, w / 2, h);
  x.fillStyle = "#0000ff";
  x.fillRect(w / 2, 0, w / 2, h);
  x.fillStyle = "#00ff00";
  x.fillRect(0, 0, w, h * 0.15);
  const img = new Image();
  img.src = c.toBuffer("image/png");
  await new Promise((res) => {
    img.onload = res;
    img.onerror = res;
  });
  return img;
}

/** A BUSY source: many small hard-edged patches, so the frame is full of real
 *  luminance edges. Pairs with `corners()` to prove an outline effect responds
 *  to how much edge content is in the picture, not to a formula. */
async function busy(w = 320, h = 180) {
  const c = createCanvas(w, h);
  const x = c.getContext("2d");
  for (let i = 0; i < 60; i++) {
    x.fillStyle = `hsl(${(i * 47) % 360} 70% ${20 + (i % 50)}%)`;
    x.fillRect((i * 37) % w, (i * 61) % h, 70, 44);
  }
  x.fillStyle = "#ffffff";
  x.fillRect(0, 0, w, 20);
  x.fillStyle = "#000000";
  x.fillRect(w - 60, 0, 60, h);
  const img = new Image();
  img.src = c.toBuffer("image/png");
  await new Promise((res) => {
    img.onload = res;
    img.onerror = res;
  });
  return img;
}

const W = 320;
const H = 180;

/** Build an engine around one image clip, at time `at`, and render a frame. */
async function render({
  clip = {},
  at = 0,
  overlay = null,
  tracks = null,
  source = null,
  overlaySource = null,
  elements = null,
  background = null,
} = {}) {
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
    ...clip,
  });
  if (overlay) p.tracks[0].clips.push(overlay);
  if (tracks) for (const tr of tracks) p.tracks.push(tr);
  if (background) p.background = background;

  const e = new E.Engine(p);
  e.setMedia([
    {
      id: "img1",
      name: "src.png",
      kind: "image",
      size: 10,
      createdAt: Date.now(),
      duration: 0,
      width: W,
      height: H,
    },
    {
      id: "img2",
      name: "ov.png",
      kind: "image",
      size: 10,
      createdAt: Date.now(),
      duration: 0,
      width: W,
      height: H,
    },
  ]);
  const src = source ? await source() : await solid(128, 128, 128);
  const ov = overlaySource ? await overlaySource() : await solid(255, 0, 0);
  e.els.set("img1", { el: src, url: "a" });
  e.els.set("img2", { el: ov, url: "b" });
  if (elements) for (const [id, el] of Object.entries(elements)) e.els.set(id, { el, url: id });

  const cv = createCanvas(W, H);
  e.bind(cv);
  e.canvas = cv;
  e.ctx = cv.getContext("2d");
  e.t = at;
  e.draw();
  const ctx = cv.getContext("2d");
  const px = (x, y) => {
    const d = ctx.getImageData(x, y, 1, 1).data;
    return [d[0], d[1], d[2], d[3]];
  };
  const centre = () => px(Math.round(W / 2), Math.round(H / 2));
  /** mean luminance over a sparse grid — cheap, and colour-independent */
  const meanLuma = () => {
    let sum = 0;
    let n = 0;
    for (let y = 8; y < H; y += 16) {
      for (let x = 8; x < W; x += 16) {
        const d = ctx.getImageData(x, y, 1, 1).data;
        sum += 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
        n++;
      }
    }
    return sum / n;
  };
  return { px, centre, meanLuma, canvas: cv, ctx, engine: e };
}

// --- the assertions ---------------------------------------------------------

await t("a plain clip renders its source colour", async () => {
  const r = await render();
  const c = r.centre();
  assert.ok(Math.abs(c[0] - 128) < 3, `expected ~128 grey, got ${c[0]}`);
  assert.ok(Math.abs(c[1] - 128) < 3);
  assert.ok(Math.abs(c[2] - 128) < 3);
  assert.equal(c[3], 255, "the frame must be opaque");
});

await t("an opacity curve FADES the rendered frame", async () => {
  // This is the assertion the whole harness exists for: the curve is applied,
  // or the pixels do not move. Wired-but-ignored cannot pass.
  const start = await render({
    clip: {
      propCurves: {
        opacity: [
          { x: 0, y: 1 },
          { x: 1, y: 0 },
        ],
      },
    },
    at: 0.05,
  });
  const end = await render({
    clip: {
      propCurves: {
        opacity: [
          { x: 0, y: 1 },
          { x: 1, y: 0 },
        ],
      },
    },
    at: 3.6,
  });
  // the background is black, so a faded clip is darker
  assert.ok(
    end.meanLuma() < start.meanLuma() - 20,
    `fade did not darken the frame: ${start.meanLuma().toFixed(1)} -> ${end.meanLuma().toFixed(1)}`,
  );
});

await t("a brightness curve CHANGES the rendered pixels over time", async () => {
  const dark = await render({
    clip: {
      propCurves: {
        brightness: [
          { x: 0, y: 0.25 },
          { x: 1, y: 0.75 },
        ],
      },
    },
    at: 0.05,
  });
  const bright = await render({
    clip: {
      propCurves: {
        brightness: [
          { x: 0, y: 0.25 },
          { x: 1, y: 0.75 },
        ],
      },
    },
    at: 3.6,
  });
  assert.ok(
    bright.meanLuma() > dark.meanLuma() + 15,
    `brightness curve did not change the image: ${dark.meanLuma().toFixed(1)} -> ${bright.meanLuma().toFixed(1)}`,
  );
});

await t("a brightness curve lands on the RIGHT value, not just somewhere brighter", async () => {
  // M1 lesson: the first version of this check only asked "is the end brighter
  // than the start", and a mutation that dropped the curve from the pixel path
  // still passed — because the CSS `ctx.filter` path applies brightness as well,
  // so the picture moved either way. The absolute value is what discriminates,
  // so it is asserted here against the curve's own arithmetic.
  //
  // Real skia note: ctx.filter is honoured here, so brightness is applied exactly
  // ONCE overall — once in the CSS pass and NOT again in gradePixels (which only
  // handles temperature/tint/split/sharpen/vignette). A double application would
  // show up as 255-clipped output, which this catches.
  const curve = {
    brightness: [
      { x: 0, y: 0.5 },
      { x: 1, y: 0.75 },
    ],
  }; // 100% -> 150%
  const expected = (128 * 1.5) | 0; // ~192 for a 128 grey source
  const plain = await render({ clip: { propCurves: curve }, at: 3.9 });
  const graded = await render({
    clip: {
      propCurves: curve,
      adjust: { brightness: 100, contrast: 100, saturation: 100, hue: 0, vignette: 1 },
    },
    at: 3.9,
  });
  const pv = plain.centre()[0];
  const gv = graded.centre()[0];
  assert.ok(Math.abs(pv - expected) <= 4, `the CSS path should land on ${expected}, got ${pv}`);
  // the centre of a vignette is unaffected, so the graded frame must match
  assert.ok(
    Math.abs(gv - expected) <= 6,
    `with a pixel grade present the result should still be ~${expected}, got ${gv} — ` +
      `255-clipping would mean brightness was applied twice`,
  );
  assert.ok(gv < 250, `the pixel path clipped to ${gv}, suggesting a double application`);
});

await t("a scale curve RESIZES the picture", async () => {
  const small = await render({
    clip: {
      propCurves: {
        scale: [
          { x: 0, y: 0.1667 },
          { x: 1, y: 0.5 },
        ],
      },
    },
    at: 0.05,
  });
  // at 0.05 s the curve is near its first point (0.5x) so the frame is mostly
  // black bars; later it fills the frame
  const big = await render({
    clip: {
      propCurves: {
        scale: [
          { x: 0, y: 0.1667 },
          { x: 1, y: 0.5 },
        ],
      },
    },
    at: 3.9,
  });
  const cornerEarly = small.px(6, 6);
  const cornerLate = big.px(6, 6);
  assert.ok(
    cornerLate[0] > cornerEarly[0] + 10 || cornerLate[0] < cornerEarly[0] - 10,
    `the corner did not change as the clip scaled: ${cornerEarly[0]} -> ${cornerLate[0]}`,
  );
});

await t("an OVERLAY opacity curve fades the overlay, not the main track", async () => {
  // Overlays were the gap fixed in Stage 9: the curve was plotted and never
  // applied. The overlay is red on grey, so a fade is visible as a colour shift.
  const mk = (t2) =>
    render({
      at: t2,
      overlay: {
        id: "o1",
        kind: "image",
        mediaId: "img2",
        start: 0,
        duration: 4,
        scale: 1,
        x: 0,
        y: 0,
        opacity: 1,
        propCurves: {
          opacity: [
            { x: 0, y: 1 },
            { x: 1, y: 0 },
          ],
        },
      },
    });
  // Sample AFTER the built-in 0.4 s fade-in and before the 0.3 s fade-out, so
  // the overlay's own appearance animation is not mistaken for the curve.
  const early = await mk(1.0);
  const late = await mk(3.85);
  const e = early.centre();
  const l = late.centre();
  assert.ok(
    e[0] > 200 && e[1] < 60,
    `the overlay should be solid red mid-clip, got ${e.slice(0, 3)}`,
  );
  assert.ok(
    l[1] > 90,
    `the overlay should have faded towards grey by the end, got ${l.slice(0, 3)}`,
  );
  // and the fade must be a real gradient, not a jump at the sample points
  const mid = await mk(2.4);
  const m = mid.centre();
  assert.ok(m[1] > 20 && m[1] < 90, `mid-clip should be partially faded, got ${m.slice(0, 3)}`);
});

await t("flip horizontal MIRRORS the picture (left and right trade places)", async () => {
  // Sample by FRACTION of the rendered canvas, not absolute pixels: the project
  // is 16:9 and the engine renders 1920x1080 here, so a fixed coordinate is a
  // different part of the frame than it looks.
  const base = await render({ source: corners });
  const flat = await render({ clip: { flipX: true }, source: corners });
  const at = (r, fx, fy) => r.px(Math.round(fx * r.canvas.width), Math.round(fy * r.canvas.height));
  const [bl, br] = [at(base, 0.15, 0.5), at(base, 0.85, 0.5)];
  assert.ok(bl[0] > 200 && bl[2] < 60, `baseline left should be red, got ${bl}`);
  assert.ok(br[2] > 200, `baseline right should be blue, got ${br}`);
  const [fl, fr] = [at(flat, 0.15, 0.5), at(flat, 0.85, 0.5)];
  assert.ok(fl[2] > 200, `left should now be BLUE, got ${fl}`);
  assert.ok(fr[0] > 200, `right should now be RED, got ${fr}`);
});

await t("flip vertical MOVES the top strip to the bottom", async () => {
  const base = await render({ source: corners });
  const flat = await render({ clip: { flipY: true }, source: corners });
  const at = (r, fx, fy) => r.px(Math.round(fx * r.canvas.width), Math.round(fy * r.canvas.height));
  // the source has a green strip across its top 15%
  assert.ok(at(base, 0.5, 0.05)[1] > 200, "baseline top should be the green strip");
  assert.ok(
    at(flat, 0.5, 0.05)[1] < 100,
    `top should no longer be green, got ${at(flat, 0.5, 0.05)}`,
  );
  assert.ok(at(flat, 0.5, 0.95)[1] > 200, `bottom should now be GREEN, got ${at(flat, 0.5, 0.95)}`);
});

await t("an OVERLAY can be mirrored too, not just the main track", async () => {
  // Overlays are drawn by a different code path from the main track, so a flip
  // that works on the main track proves nothing about them. The overlay must be
  // ASYMMETRIC: mirroring a solid colour is invisible, so it would pass whether
  // the flip worked or not.
  //
  // Note the flip mirrors about the OVERLAY's own centre, not the frame — that
  // is the correct behaviour (mirror in place), so the test checks the colours
  // SWAP rather than the overlay moving.
  const ov = {
    id: "o1",
    mediaId: "img2",
    start: 0,
    duration: 4,
    kind: "image",
    x: 0,
    y: 0,
    scale: 0.6,
  };
  const row = (r) => {
    const out = [];
    for (let x = 0; x < r.canvas.width; x += 4) {
      const d = r.px(x, Math.round(r.canvas.height / 2));
      if (d[0] > 150 && d[2] < 90) out.push("R");
      else if (d[2] > 150 && d[0] < 90) out.push("B");
    }
    return out.join("");
  };
  // at: 1 — an overlay has a built-in 0.4 s fade-in, so t=0 renders nothing.
  const base = row(await render({ overlay: ov, at: 1, overlaySource: corners }));
  const flat = row(
    await render({ overlay: { ...ov, flipX: true }, at: 1, overlaySource: corners }),
  );
  assert.ok(
    base.includes("R") && base.includes("B"),
    `the overlay should show both halves, got ${base}`,
  );
  assert.ok(/^R+B+$/.test(base), `baseline should be red half then blue half, got ${base}`);
  assert.ok(/^B+R+$/.test(flat), `mirrored overlay should be BLUE then RED, got ${flat}`);
  assert.ok(Math.abs(base.length - flat.length) <= 2, "mirroring must not resize the overlay");
});

await t("reverse plays the clip BACKWARDS from its out-point", async () => {
  // A reverse clip is frame-stepped: the element is held paused and re-seeked to
  // the mirrored source position. So the mapping is what must be right, and it
  // is pure maths — assert it at both ends and in the middle.
  const c = { in: 1, out: 5, speed: 1, reverse: true, filter: "none", fit: "cover" };
  assert.ok(Math.abs(T.mainSrcAt(c, 0) - 5) < 0.01, "a reversed clip STARTS at its out-point");
  assert.ok(Math.abs(T.mainSrcAt(c, 4) - 1) < 0.01, "and ENDS at its in-point");
  assert.ok(Math.abs(T.mainSrcAt(c, 2) - 3) < 0.02, "halfway through is the middle frame");
  assert.equal(T.mainRateAt(c, 2), 1, "reverse is frame-stepped, so the element rate stays 1");
});

await t("a CUT does not flash black while the incoming clip is still decoding", async () => {
  // The report: "if you edit and add videos together … it shows a mini black
  // screen instead of seamlessly". At a cut the incoming decoder has not
  // produced its first frame, `drawMainItem` paints nothing, and the canvas has
  // already been cleared to the project background. On a phone that gap is
  // several frames, at every cut.
  //
  // A green background makes the failure unmistakable: green means NO picture
  // was drawn. The first clip is red, so holding the previous frame must keep
  // the centre red rather than letting the background through.
  const red = await solid(255, 0, 0);
  // a video element that has not decoded anything yet
  class ColdVideo {
    constructor() {
      this.readyState = 0;
      this.videoWidth = 0;
      this.videoHeight = 0;
      this.currentTime = 0;
      this.paused = true;
      this.preload = "auto";
    }
    play() {
      return Promise.resolve();
    }
    pause() {}
    addEventListener() {}
    removeEventListener() {}
  }
  globalThis.HTMLVideoElement = ColdVideo;
  const p = T.newProject("seam", "16:9");
  p.background = "#00ff00";
  const mk = (id, mediaId, at) => ({
    id,
    mediaId,
    in: at,
    out: at + 2,
    speed: 1,
    reverse: false,
    filter: "none",
    fit: "cover",
    adjust: { brightness: 100, contrast: 100, saturation: 100, hue: 0 },
    volume: 1,
    muted: true,
    transitionIn: "none",
    transitionDur: 0,
  });
  p.main = [mk("a", "warm", 0), mk("b", "cold", 0)];
  const e = new E.Engine(p);
  e.setMedia(
    [1, 2].map(() => ({
      id: "",
      name: "",
      kind: "video",
      size: 1,
      createdAt: 1,
      duration: 4,
      width: W,
      height: H,
    })),
  );
  e.setMedia([
    {
      id: "warm",
      name: "warm",
      kind: "video",
      size: 1,
      createdAt: 1,
      duration: 4,
      width: W,
      height: H,
    },
    {
      id: "cold",
      name: "cold",
      kind: "video",
      size: 1,
      createdAt: 1,
      duration: 4,
      width: W,
      height: H,
    },
  ]);
  const cv = createCanvas(W, H);
  e.bind(cv);
  e.canvas = cv;
  e.ctx = cv.getContext("2d");
  // clip A is a real image element, so it paints; clip B never decodes
  e.els.set("warm", { el: red, url: "a" });
  e.els.set("cold", { el: new ColdVideo(), url: "b" });
  e.t = 0.5;
  e.draw();
  const at = (x, y) => {
    const d = e.ctx.getImageData(x, y, 1, 1).data;
    return [d[0], d[1], d[2]];
  };
  const good = at(Math.round(W / 2), Math.round(H / 2));
  assert.ok(good[0] > 200 && good[1] < 60, `clip A should be red, got ${good}`);
  // Step INSIDE clip B, where B has nothing to show. Not "just before the
  // cut": clip spans are widened by transitions, so a time near the boundary
  // still resolves to clip A and would test nothing.
  e.t = 2.2;
  e.draw();
  const seam = at(Math.round(W / 2), Math.round(H / 2));
  assert.ok(
    !(seam[1] > 200 && seam[0] < 60),
    `the background showed through at the cut — that is the black flash. got ${seam}`,
  );
  assert.ok(seam[0] > 200, `the previous frame should be held at the cut, got ${seam}`);
});

await t("text alignment actually MOVES the text (left / centre / right)", async () => {
  // The align buttons stored a value and the renderer never read it, so all
  // three looked identical. A two-line block makes it measurable: with a
  // shorter first line, left/centre/right put that line's RIGHT EDGE in three
  // different places while the longest line stays put.
  const p0 = W;
  const bands = async (align) => {
    const p = T.newProject("align", "16:9");
    p.background = "#000000";
    p.tracks = [
      {
        id: "t1",
        kind: "overlay",
        clips: [
          {
            id: "o1",
            kind: "text",
            text: "SHORT\nLONGER LINE",
            start: 0,
            duration: 4,
            x: 0,
            y: 0,
            scale: 1,
            size: 48,
            color: "#ffffff",
            align,
            pos: "mc",
            font: "system",
          },
        ],
      },
    ];
    const e = new E.Engine(p);
    const cv = createCanvas(W, H);
    e.bind(cv);
    e.canvas = cv;
    e.ctx = cv.getContext("2d");
    e.t = 1.0;
    e.draw();
    const g = cv.getContext("2d");
    const rows = [];
    for (let y = 0; y < cv.height; y += 2) {
      let min = 1e9,
        max = -1;
      for (let x = 0; x < cv.width; x += 2) {
        const d = g.getImageData(x, y, 1, 1).data;
        if (d[0] + d[1] + d[2] > 300) {
          if (x < min) min = x;
          if (x > max) max = x;
        }
      }
      if (max > 0) rows.push({ y, min, max });
    }
    const out = [];
    let cur = null;
    for (const r of rows) {
      if (!cur || r.y - cur.yEnd > 6) {
        cur = { yStart: r.y, yEnd: r.y, min: r.min, max: r.max };
        out.push(cur);
      } else {
        cur.yEnd = r.y;
        cur.min = Math.min(cur.min, r.min);
        cur.max = Math.max(cur.max, r.max);
      }
    }
    return out;
  };
  const L = await bands("left");
  const C = await bands("center");
  const R = await bands("right");
  assert.ok(L.length >= 2, `expected two text lines, found ${L.length}`);
  // the FIRST line is the short one: its right edge must advance left->centre->right
  assert.ok(
    L[0].max < C[0].max && C[0].max < R[0].max,
    `short line should sit progressively further right: ${L[0].max} / ${C[0].max} / ${R[0].max}`,
  );
  assert.ok(
    L[0].max - R[0].max < -30,
    `left and right must differ by a real distance, not a pixel: ${L[0].max} vs ${R[0].max}`,
  );
  // the LONGEST line keeps the same extent under all three settings
  const longOf = (b) => b[b.length - 1];
  assert.ok(
    Math.abs(longOf(L).min - longOf(R).min) <= 3 && Math.abs(longOf(L).max - longOf(R).max) <= 3,
    `the longest line defines the block edge and should not move: ` +
      `L ${longOf(L).min}-${longOf(L).max} R ${longOf(R).min}-${longOf(R).max}`,
  );
  void p0;
});

await t("a fresh engine with no curves is unchanged by all of this", async () => {
  // The regression guard: every feature above must be inert when unused.
  const a = await render({ at: 1 });
  const b = await render({ at: 3.5 });
  assert.ok(
    Math.abs(a.meanLuma() - b.meanLuma()) < 1.5,
    "a clip with no curves should render identically at any time",
  );
});

// ================= stage 16: the effect catalogue is not one effect =========
//
// The complaint was "the effects look similar". A source regex cannot judge
// that, and neither can a name. These render the real catalogue through the real
// draw() and assert on what comes out.

const EFFECT_SHOTS = [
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
  "aura-pulse",
  "glow-up",
];

/** A colour vector sampled over the WHOLE frame, not one row. */
function frameVector(r) {
  const out = [];
  const w = r.ctx.canvas.width;
  const h = r.ctx.canvas.height;
  for (let y = 20; y < h; y += 37) {
    for (let x = 20; x < w; x += 37) {
      const d = r.ctx.getImageData(x, y, 1, 1).data;
      out.push(d[0], d[1], d[2]);
    }
  }
  return out;
}

/** Mean absolute per-channel difference between two frame vectors. */
function meanAbsDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

/** Mean luminance over a sparse grid. */
function meanOf(ctx) {
  let sum = 0;
  let n = 0;
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  for (let y = 8; y < h; y += 23) {
    for (let x = 8; x < w; x += 23) {
      const d = ctx.getImageData(x, y, 1, 1).data;
      sum += 0.299 * d[0] + 0.587 * d[1] + 0.114 * d[2];
      n++;
    }
  }
  return sum / n;
}

await t("a pixel effect CHANGES the frame — none of them is a no-op", async () => {
  // Sampled across the clip, not at one instant: Glow-up is a REVEAL, so by
  // 1.1 s it has deliberately finished and is the identity. Judging it at that
  // moment called a correct effect a no-op. The honest rule is that every
  // effect must visibly change the frame somewhere in its own window.
  const TIMES = [0.15, 0.5, 1.1, 1.9];
  const base = {};
  for (const at of TIMES) base[at] = frameVector(await render({ at }));
  for (const effect of EFFECT_SHOTS) {
    let best = 0;
    let bestAt = 0;
    for (const at of TIMES) {
      const v = frameVector(await render({ clip: { effect }, at }));
      const d = meanAbsDiff(v, base[at]);
      if (d > best) {
        best = d;
        bestAt = at;
      }
    }
    assert.ok(
      best > 3,
      `${effect} never changed the frame (best ${best.toFixed(1)} at ${bestAt}s)`,
    );
  }
});

await t("1-bit effects stay 1-bit — the upscale must not interpolate them away", async () => {
  // Leaving image smoothing on looked harmless and quietly destroyed the look:
  // a 240-pixel dither blown up to 1920 averages ink and paper into dozens of
  // blended greys, so the effect still renders and no longer looks dithered.
  // The napi-rs canvas here is Skia, like Chrome, so this is the same resample
  // the app does.
  for (const effect of ["dither", "halftone"]) {
    const r = await render({ clip: { effect }, at: 1.1 });
    const counts = new Map();
    const w = r.ctx.canvas.width;
    const h = r.ctx.canvas.height;
    let n = 0;
    for (let y = 20; y < h; y += 41) {
      for (let x = 20; x < w; x += 41) {
        const d = r.ctx.getImageData(x, y, 1, 1).data;
        const key = `${d[0]},${d[1]},${d[2]}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
        n++;
      }
    }
    const sorted = [...counts.values()].sort((a, b) => b - a);
    const topTwo = (sorted[0] + (sorted[1] ?? 0)) / n;
    assert.ok(
      topTwo > 0.85,
      `${effect} produced ${counts.size} shades; two ink levels should dominate (got ${(topTwo * 100).toFixed(0)}%)`,
    );
  }
});

await t("the pixel effects look at the PICTURE, not at a formula", async () => {
  // The assertion for a bug that actually shipped: the first per-pixel pass
  // synthesised its "edge" from sine waves, so Neon edge painted the same noise
  // field over any footage. It rendered, it animated, and it was wrong. Two
  // DIFFERENT sources must therefore produce different frames.
  const TIMES = [0.15, 0.5, 1.1];
  for (const effect of ["neon-edge", "xray", "halftone", "dither", "heat-haze"]) {
    let moved = 0;
    for (const at of TIMES) {
      const a = await render({ clip: { effect }, at, source: () => corners() });
      const b = await render({ clip: { effect }, at });
      moved = Math.max(moved, meanAbsDiff(frameVector(a), frameVector(b)));
    }
    // Real effects separate the two sources by 30-110; a formula-driven one by
    // ~4. The first threshold was EXACTLY 4 and a mutant landed on 4.038, so the
    // test passed a broken effect by a rounding error. 15 sits clear of both.
    //
    // `neon-edge` is exempt from the MEAN test and gets the right one below.
    // It crushes the frame to near-black and lights only genuine luminance
    // edges, so on a fixture made of flat colour quadrants it lights 6.7% of
    // pixels: a small mean shift even though the effect is entirely
    // content-driven. The old code passed this test at 56 because it read
    // luminance out of the buffer it was writing into, so every scanned pixel
    // saw already-processed neighbours and the "edges" were corruption that
    // flickered with the source. Passing that number was a symptom, not a
    // feature.
    if (effect === "neon-edge") continue;
    assert.ok(
      moved > 15,
      `${effect} renders nearly the same thing over two different sources (${moved.toFixed(1)})`,
    );
  }
});

await t("Neon edge lights up REAL edges — none on a flat frame, many on a busy one", async () => {
  // The correct assertion for an outline effect, and the one the mean test
  // cannot make. Three sources of increasing edge content must light up in
  // strictly increasing proportion: a formula-driven or corrupted gradient
  // lights the same amount whatever it is looking at.
  const flat = () => solid(128, 128, 128);
  /** Fraction of the frame where a neon-coloured pixel is actually showing. */
  const litFraction = (r) => {
    const { width: w, height: h } = r.ctx.canvas;
    const d = r.ctx.getImageData(0, 0, w, h).data;
    let lit = 0;
    let total = 0;
    for (let i = 0; i < d.length; i += 4) {
      total++;
      const mx = Math.max(d[i], d[i + 1], d[i + 2]);
      const mn = Math.min(d[i], d[i + 1], d[i + 2]);
      if (mx > 90 && mx - mn > 40) lit++;
    }
    return lit / total;
  };
  const onFlat = litFraction(
    await render({ clip: { effect: "neon-edge" }, at: 0.5, source: flat }),
  );
  const onCorners = litFraction(
    await render({ clip: { effect: "neon-edge" }, at: 0.5, source: () => corners() }),
  );
  const onBusy = litFraction(
    await render({ clip: { effect: "neon-edge" }, at: 0.5, source: () => busy() }),
  );
  assert.equal(onFlat, 0, `a flat frame has no edges, so nothing may light up (got ${onFlat})`);
  // `corners()` is mostly flat quadrants: only its colour boundaries are edges,
  // and a real Sobel finds ~1.5% of the frame there. The flat assertion above is
  // what proves the response is driven by content; this one proves it is not
  // uniformly black.
  assert.ok(onCorners > 0.005, `real edges must light up (got ${(onCorners * 100).toFixed(2)}%)`);
  assert.ok(
    onBusy > onCorners,
    `a busier picture must light MORE than a simple one (${(onBusy * 100).toFixed(2)}% vs ${(onCorners * 100).toFixed(2)}%)`,
  );
});

await t("Hype ramp is a real TIME warp, not a zoom pretending to be one", async () => {
  const base = { id: "c1", mediaId: "img1", in: 0, out: 4, speed: 1, reverse: false };
  const plain = T.mainClipDuration(base);
  const hype = T.mainClipDuration({ ...base, effect: "hype-ramp" });
  assert.ok(hype < plain * 0.95, `the clip must get shorter on the timeline (${plain} -> ${hype})`);
  // Through the wind-up, source time must LAG timeline time; through the hit it
  // must OVERTAKE it. A zoom does neither.
  const lag = T.mainSrcAt({ ...base, effect: "hype-ramp" }, 1.0);
  assert.ok(lag < 0.86, `wind-up should hold the source back, got ${lag.toFixed(2)}s at 1.0s`);
  const surge = T.mainSrcAt({ ...base, effect: "hype-ramp" }, 2.5);
  assert.ok(surge > 2.8, `the hit should surge past, got ${surge.toFixed(2)}s at 2.5s`);
  // And it must still land: the whole source segment is consumed, no more.
  assert.ok(Math.abs(T.mainSrcAt({ ...base, effect: "hype-ramp" }, hype) - 4) < 0.02);
});

await t("Hype ramp's warp reaches the sound and the export, not just the preview", async () => {
  // It is a curve in types.ts, which is the SAME source of truth the element
  // playback rate and the offline export read. That is the whole reason it is
  // built this way: a visually-faked speed ramp would desync from the audio.
  const clip = {
    id: "c1",
    mediaId: "m",
    in: 0,
    out: 4,
    speed: 1,
    reverse: false,
    effect: "hype-ramp",
  };
  const curve = T.speedCurveOf(clip);
  assert.ok(curve && curve.length >= 2, "no curve for hype-ramp");
  assert.equal(T.speedCurveOf({ ...clip, effect: "none" }), null, "other effects must not warp");
  const mid = T.mainPlaybackRate(clip, 2.0);
  assert.ok(mid > 1.5, `the media element must actually speed up, got ${mid}x`);
  const early = T.mainPlaybackRate(clip, 1.0);
  assert.ok(early < 0.95, `and slow down for the wind-up, got ${early}x`);
});

// --- report -----------------------------------------------------------------
const pad = (s, n) => String(s).padEnd(n);
for (const [status, name, msg] of results) {
  console.log(`  ${status} ${name}${msg ? ` — ${msg}` : ""}`);
}
console.log("");
if (failed) {
  console.log(`PIXEL-RENDER FAIL — ${failed} of ${passed + failed} checks failed`);
  process.exit(1);
}
console.log(`PIXEL-RENDER PASS — ${passed} checks rendered and verified pixel-by-pixel`);
