// MayoCut engine — client-side playback, compositing and export.
// Runs entirely in the browser (also inside Electron / Capacitor).
// No server, no database: media lives in IndexedDB, export is canvas + WebAudio
// (WebM via MediaRecorder, MP4 via WebCodecs + mp4-muxer).

// Muxers are imported on demand, not at module load.
//
// mp4-muxer (60 KB) + webm-muxer (818 KB) are only ever touched inside an
// export. Statically importing them put 878 KB into the startup path of the
// editor route — the single largest remaining item in the main chunk after the
// rnnoise blob was moved out — for code that cannot possibly run until the user
// presses Export. They are now resolved at the moment of use.
type Muxers = {
  Mp4: typeof import("mp4-muxer");
  Webm: typeof import("webm-muxer");
};

let muxersPromise: Promise<Muxers> | null = null;

/** Load both muxers once, on first export. Kept in the bundle, so still offline. */
function loadMuxers(): Promise<Muxers> {
  if (!muxersPromise) {
    muxersPromise = Promise.all([import("mp4-muxer"), import("webm-muxer")]).then(
      ([Mp4, Webm]) => ({ Mp4, Webm }),
    );
    // Never cache a rejection: a transient chunk-load failure would otherwise
    // make export permanently dead for the session.
    muxersPromise.catch(() => {
      muxersPromise = null;
    });
  }
  return muxersPromise;
}
import {
  ASPECTS,
  DEFAULT_ADJUST,
  DEFAULT_ANIM,
  fontCss,
  mainClipDuration,
  mainClipGain,
  wipeDir,
  mainSpans,
  mainSrcAt,
  projectDuration,
  uid,
  type AnimValues,
  type EffectId,
  type FilterAdjust,
  type Keyframe,
  type MainClip,
  type MediaItem,
  type MediaKind,
  type OverlayClip,
  type OverlayTrack,
  type PropCurves,
  type Project,
  type TextPos,
  type TransitionKind,
  isDipTo,
  freezeClipFrom,
} from "./types";
import { resolveComposition } from "./timeline-resolver";
import { easeValue, type EaseId, type Bezier4 } from "./easings";
import { applyOverlayCurves, propValueAt, tracksActive } from "./property-curves";
import type { CurvePoint } from "./curves";
import { LOOK_BY_ID, LOOKS, resolveLookId, type LookFinish } from "./looks";
import {
  reverseAudioPlayable,
  reverseChannels,
  reverseReadOffset,
  reverseWindow,
} from "./reverse-audio";
import { clampGeometry, coverSourceRect, isDefaultGeometry, type FrameGeometry } from "./geometry";
import {
  exportSpan,
  gifSpanMs,
  planSteppedExport,
  recordThroughput,
  type ExportPlan,
} from "./export-plan";
import { audioFxRecipe, buildAudioFx, makeImpulse, type AudioFxId } from "./audio-fx";
import {
  MIN_TIMER_MS,
  NS_PER_MS,
  NS_PER_SECOND,
  reached,
  systemClock,
  timerDelayMs,
  toMs,
} from "./clock";
import { applyCurveLuts, buildCurveLuts, curvesActive } from "./curves";
import { applyHsl, hslActive } from "./hsl";
import {
  blocksPlayback,
  driftCorrection,
  DRIFT_SEEK_COOLDOWN_NS,
  HAVE_ENOUGH_DATA,
  mayPauseElement,
  overlaySharesMainVideo,
  playbackStartTime,
  playStartBudgetMs,
  pushStall,
  seekCost,
  stallCause,
  type SeekKind,
  type StallCause,
  type StallEntry,
  shouldHardStop,
  shouldHoldLastFrame,
  warmTargets,
  type VideoPlaybackState,
} from "./playback";
import { sourceFor } from "./proxy";
import { applyLut, type LutTable } from "./luts";
import { sampleTimeline } from "./timeline";
import { removeMainClip, type RemoveMainResult, type RippleMode } from "./ripple";
import { buildScopes, type Histogram, type Vectorscope, type Waveform } from "./scopes";
import { probeGif } from "./utils";
import { GifReader, GifWriter } from "omggif";

/** Decode every frame of a GIF into canvases (capped; null if too big). */
function decodeGifFrames(blob: Blob): Promise<{ frames: CanvasImageSource[]; fps: number } | null> {
  return new Promise((resolve) => {
    if (blob.size > 8 * 1024 * 1024) return resolve(null);
    blob
      .arrayBuffer()
      .then((ab) => {
        const reader = new GifReader(new Uint8Array(ab));
        const count = Math.min(48, reader.numFrames());
        const info = reader.frameInfo(0);
        if (!info || count === 0) return resolve(null);
        if (info.width > 400 || info.height > 400) return resolve(null);
        const frames: CanvasImageSource[] = [];
        let ms = 0;
        for (let k = 0; k < count; k++) {
          const fi = reader.frameInfo(k);
          ms += fi?.delay ?? 0.1;
          const image = new ImageData(info.width, info.height);
          reader.decodeAndBlitFrameRGBA(k, image.data);
          const c = document.createElement("canvas");
          c.width = info.width;
          c.height = info.height;
          c.getContext("2d")?.putImageData(image, 0, 0);
          frames.push(c);
        }
        const fps = ms > 0 ? Math.min(60, Math.max(2, count / (ms / 1000))) : 12;
        resolve({ frames, fps });
      })
      .catch(() => resolve(null));
  });
}

// ---------------------------------------------------------------------------
// Filter presets (rendered via canvas ctx.filter)
// ---------------------------------------------------------------------------
/**
 * The colour looks, as the rest of the app expects them.
 *
 * The catalogue lives in looks.ts now (with the finish layer that makes a look
 * read as finished). This array is the flat list the picker, the inspector and
 * the templates consume, so nothing else had to change when the catalogue grew.
 */
export const FILTER_PRESETS: { id: string; name: string; css: string }[] = [
  { id: "none", name: "Original", css: "" },
  ...LOOKS.map((l) => ({ id: l.id, name: l.name, css: l.css })),
];

/**
 * A tile of monochrome grain, generated once and reused.
 *
 * Grain is what separates "vintage" from "washed out": real film has clumped,
 * uneven silver, and a flat grey overlay reads as fog. Generated at 96x96 and
 * tiled — big enough that the repeat is not obvious at preview size, small
 * enough to cost one canvas fill.
 *
 * Seeded by a fixed constant so the same project always looks the same: a
 * re-export must match the preview, and noise that changes every call would
 * make "did the grade change?" impossible to answer.
 */
let grainTile: HTMLCanvasElement | null = null;
/**
 * Patterns are owned by the context that created them, so the cache has to be
 * per-context. Without this the grain pattern was rebuilt on every draw of every
 * grained clip — small, but it was allocation churn in the one place the preview
 * cannot afford it.
 */
const grainPatterns = new WeakMap<CanvasRenderingContext2D, CanvasPattern>();
export function grainTexture(): HTMLCanvasElement | null {
  if (grainTile) return grainTile;
  if (typeof document === "undefined") return null;
  const size = 96;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const g = c.getContext("2d");
  if (!g) return null;
  const img = g.createImageData(size, size);
  // xorshift, so the pattern is deterministic across engines and runs.
  let seed = 0x9e3779b9;
  for (let i = 0; i < img.data.length; i += 4) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    seed >>>= 0;
    const v = seed & 0xff;
    img.data[i] = v;
    img.data[i + 1] = v;
    img.data[i + 2] = v;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  grainTile = c;
  return c;
}

/**
 * Paint a look's finish (tint, grain, vignette, caption) over the frame.
 *
 * Kept separate from the CSS filter because these are not expressible as filter
 * functions: a tint needs a blend mode, grain needs a texture, a vignette needs
 * a radial gradient, a caption needs glyphs. All of it is drawn inside the
 * caller's save/restore, and all of it is skipped when `scale` is 0, so the
 * export path pays only for the looks that actually use it.
 */
export function paintFinish(
  ctx: CanvasRenderingContext2D,
  look: LookFinish | undefined,
  W: number,
  H: number,
  alpha = 1,
) {
  if (!look || alpha <= 0) return;
  const prevOp = ctx.globalCompositeOperation;
  const prevAlpha = ctx.globalAlpha;

  if (look.tint) {
    ctx.save();
    ctx.globalCompositeOperation = look.tint.mode;
    ctx.globalAlpha = prevAlpha * look.tint.alpha * alpha;
    ctx.fillStyle = look.tint.color;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  if (look.vignette && look.vignette > 0) {
    ctx.save();
    const r = Math.hypot(W, H) / 2;
    const grad = ctx.createRadialGradient(W / 2, H / 2, r * 0.45, W / 2, H / 2, r);
    grad.addColorStop(0, "rgba(0,0,0,0)");
    grad.addColorStop(1, `rgba(0,0,0,${(0.62 * look.vignette * alpha).toFixed(3)})`);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }

  if (look.grain && look.grain > 0) {
    const tile = grainTexture();
    if (tile) {
      ctx.save();
      // overlay keeps midtones intact and only roughens the edges of brightness,
      // which is how film grain actually behaves
      ctx.globalCompositeOperation = "overlay";
      ctx.globalAlpha = prevAlpha * Math.min(0.9, look.grain) * alpha;
      let pat = grainPatterns.get(ctx);
      if (!pat) {
        const made = ctx.createPattern(tile, "repeat");
        if (made) {
          pat = made;
          grainPatterns.set(ctx, made);
        }
      }
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, W, H);
      }
      ctx.restore();
    }
  }

  if (look.label) {
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = prevAlpha * 0.85 * alpha;
    const size = Math.max(10, Math.round(H * 0.038));
    ctx.font = `600 ${size}px "Helvetica Neue", Arial, sans-serif`;
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.shadowColor = "rgba(0,0,0,0.6)";
    ctx.shadowBlur = size * 0.35;
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText(look.label, W - size * 0.6, H - size * 0.5);
    ctx.restore();
  }

  ctx.globalCompositeOperation = prevOp;
  ctx.globalAlpha = prevAlpha;
}

/** The finish for a filter id, or undefined when the look has none. */
export function finishFor(filterId: string): LookFinish | undefined {
  const look = LOOK_BY_ID.get(resolveLookId(filterId));
  if (!look) return undefined;
  const { tint, grain, vignette, label } = look;
  if (!tint && !grain && !vignette && !label) return undefined;
  return { tint, grain, vignette, label };
}

export function presetCss(id: string): string {
  // resolveLookId keeps a renamed look attached to the projects that use it
  const real = resolveLookId(id);
  return FILTER_PRESETS.find((p) => p.id === real)?.css ?? "";
}

export function buildFilterCss(clip: MainClip): string {
  const parts: string[] = [presetCss(clip.filter)];
  const a = clip.adjust;
  const parts2: string[] = [];
  if (a.brightness !== 100) parts2.push(`brightness(${(a.brightness / 100).toFixed(3)})`);
  if (a.contrast !== 100) parts2.push(`contrast(${(a.contrast / 100).toFixed(3)})`);
  if (a.saturation !== 100) parts2.push(`saturate(${(a.saturation / 100).toFixed(3)})`);
  if (a.hue !== 0) parts2.push(`hue-rotate(${a.hue}deg)`);
  // Fade (matte film look): squash contrast and lift the mids a touch.
  const fade = a.fade ?? 0;
  if (fade > 0) {
    parts2.push(`contrast(${(1 - 0.32 * (fade / 100)).toFixed(3)})`);
    parts2.push(`brightness(${(1 + 0.07 * (fade / 100)).toFixed(3)})`);
  }
  return [...parts, ...parts2].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// Keyframes — interpolation of animation values over clip-local time
// ---------------------------------------------------------------------------

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

function srcW(src: CanvasImageSource): number {
  if (src instanceof HTMLVideoElement) return src.videoWidth;
  if (src instanceof HTMLImageElement) return src.naturalWidth;
  if (src instanceof HTMLCanvasElement) return src.width;
  if (src instanceof ImageBitmap) return src.width;
  return 0;
}
function srcH(src: CanvasImageSource): number {
  if (src instanceof HTMLVideoElement) return src.videoHeight;
  if (src instanceof HTMLImageElement) return src.naturalHeight;
  if (src instanceof HTMLCanvasElement) return src.height;
  if (src instanceof ImageBitmap) return src.height;
  return 0;
}
/** Small stable numeric seed from a string id (deterministic effects). */
function hashId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
  return Math.abs(h) % 1000;
}

function easeOutBounce(t: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  if (t < 1 / d1) return n1 * t * t;
  if (t < 2 / d1) return n1 * (t -= 1.5 / d1) * t + 0.75;
  if (t < 2.5 / d1) return n1 * (t -= 2.25 / d1) * t + 0.9375;
  return n1 * (t -= 2.625 / d1) * t + 0.984375;
}

/** Overshoot easing — the "pop" that settles slightly past its target. */
function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Interpolated animation values at clip-local time `t`.
 * Before the first keyframe the base value holds; between keyframes values
 * lerp; after the last keyframe the last value holds.
 */
export function animAt(kfs: Keyframe[] | undefined, base: AnimValues, t: number): AnimValues {
  if (!kfs || kfs.length === 0) return base;
  if (t < kfs[0].at) return base;
  const last = kfs[kfs.length - 1];
  if (t >= last.at) return last.v;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (t >= a.at && t < b.at) {
      const span = b.at - a.at;
      const k = span > 0.0001 ? clamp01((t - a.at) / span) : 1;
      // The ease belongs to the outgoing keyframe, so it is `a` that carries it.
      // An absent ease is linear — every keyframe saved before easing existed.
      const e = easeValue(a.ease, k, a.bez);
      return {
        x: lerp(a.v.x, b.v.x, e),
        y: lerp(a.v.y, b.v.y, e),
        scale: lerp(a.v.scale, b.v.scale, e),
        rotation: lerp(a.v.rotation, b.v.rotation, e),
        opacity: lerp(a.v.opacity, b.v.opacity, e),
      };
    }
  }
  return last.v;
}

// ---------------------------------------------------------------------------

type MediaEl = HTMLVideoElement | HTMLAudioElement | HTMLImageElement;
type AudioEl = HTMLVideoElement | HTMLAudioElement;

interface FxChain {
  in: GainNode; // dry input
  out: GainNode; // → master
  delay: DelayNode;
  /** wet level for the echo path — 0 unless the clip asks for echo */
  delayWet: GainNode;
  feedback: GainNode;
  conv: ConvolverNode;
  convWet: GainNode;
  /** voice shaping: low shelf → mid peak → high shelf */
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  /**
   * The one-tap audio effect (telephone, chipmunk, cave…), rebuilt whenever the
   * active clip changes effect. Sits between the voice EQ and the output, and
   * is bypassed by setting its gain to 1 with no filters — never by leaving a
   * stale half-built chain connected.
   */
  fxIn?: GainNode;
  fxOut?: GainNode;
  fxNodes: AudioNode[];
  /** which effect the chain currently holds, so we rebuild only on change */
  fxId?: string;
}

interface ElRecord {
  el: MediaEl;
  url: string;
  sourceNode?: MediaElementAudioSourceNode;
  fx?: FxChain;
  gif?: { frames: CanvasImageSource[]; fps: number };
  audioBuffer?: AudioBuffer;
  bufSrc?: AudioBufferSourceNode;
  bufClip?: { clipId: string; start: number };
  bufStartWall?: number;
  /**
   * The video track can't be decoded on this device (codec, e.g. HEVC
   * camera clips). The <video> stays as a visual placeholder; a shadow
   * <audio> element (same object URL) carries the sound so preview,
   * volume/FX, captions and export-audio keep working.
   */
  videoBroken?: boolean;
  audioFallback?: HTMLAudioElement;
  /** low-res preview copy (never used for export) */
  proxyUrl?: string;
  /** which url is currently applied to the element */
  appliedUrl?: string;
  videoLoadRequested?: boolean;
  seekTimer?: number;
  /** Nanosecond deadline for the in-flight seek, checked by the watchdog. */
  seekDeadlineNs?: number;
  /**
   * A seek was issued but its `seeked` event has not arrived yet.
   *
   * Browsers report `readyState < 2` for the whole duration of a seek, and the
   * play loop pauses the entire transport while any active video is below that
   * — so without this flag one seek could freeze playback indefinitely (the
   * pause/play calls the loop issues keep cancelling the seek that would clear
   * it). Only a seek-in-flight may block; plain buffering must not.
   */
  seeking?: boolean;
  /**
   * Why the seek in flight was issued.
   *
   * A "drift" seek is the loop nudging an element back onto the playhead. It
   * must not hold the transport: the element is already showing the right part
   * of the clip, so freezing the whole show for it converts a slow decoder into
   * an unwatchable video. Only a "sync" seek — a cut, a Play, a wrap — marks the
   * place where the transport genuinely has nowhere to go until the frame lands.
   */
  seekKind?: SeekKind;
  /** Nanoseconds (system clock) of the last drift correction, for the cooldown */
  lastDriftSeekAt?: number;
  /**
   * This element has produced a frame for the current clip, so a later dip in
   * `readyState` is ordinary re-buffering, not "it never loaded". A video that
   * has played before is allowed to keep running while it refills.
   */
  warm?: boolean;
  videoLoadTimer?: number;
  /** true once a slow load has already been retried — avoids a retry loop */
  videoSlowLoadRetried?: boolean;
}

export interface ExportOptions {
  fps: number;
  videoBitsPerSecond: number;
  audioBitsPerSecond: number;
  scale?: 1 | 2; // 2 = 4K render (canvas buffer doubled)
}

const MIME_CANDIDATES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
  "video/mp4",
];

/** Human-readable reason a video export cannot run on this device, or null. */
export function exportBlocker(): string | null {
  if (typeof MediaRecorder === "undefined") {
    return "This browser has no video recorder (MediaRecorder), so it cannot write a video file. Export a PNG frame or the WAV audio instead — both work here.";
  }
  if (!pickMime()) {
    return "This browser's recorder supports none of the formats this editor can write (WebM/MP4), so a video file cannot be produced here. Export a PNG frame or the WAV audio instead.";
  }
  return null;
}

export function pickMime(): { mime: string; ext: string } | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const mime of MIME_CANDIDATES) {
    try {
      if (MediaRecorder.isTypeSupported(mime)) {
        return { mime, ext: mime.includes("mp4") ? "mp4" : "webm" };
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Pick a WebM video codec string this device can actually encode.
 *
 * VP9 first (better quality per bit), then VP8 (older phones), then AV1 (rare
 * but real). Returns both the WebCodecs config codec and the Matroska
 * `CodecID` the muxer needs, because they are not the same string.
 */
async function pickVpCodec(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<{ config: string; mkv: string } | null> {
  const Ctor = (
    window as unknown as {
      VideoEncoder?: { isConfigSupported: (c: object) => Promise<{ supported: boolean }> };
    }
  ).VideoEncoder;
  if (!Ctor?.isConfigSupported) return null;
  const candidates: { config: string; mkv: string }[] = [
    { config: "vp09.00.10.08", mkv: "V_VP9" },
    { config: "vp8", mkv: "V_VP8" },
    { config: "av01.0.04M.08", mkv: "V_AV1" },
  ];
  for (const c of candidates) {
    try {
      const res = await Ctor.isConfigSupported({
        codec: c.config,
        width,
        height,
        framerate: fps,
        bitrate,
      });
      if (res.supported) return c;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** MP4 path needs WebCodecs (Chrome, Edge, recent Samsung Internet). */
export function mp4Supported(): boolean {
  return (
    typeof (window as unknown as { VideoEncoder?: unknown }).VideoEncoder !== "undefined" &&
    typeof (window as unknown as { AudioEncoder?: unknown }).AudioEncoder !== "undefined" &&
    typeof (window as unknown as { VideoFrame?: unknown }).VideoFrame !== "undefined"
  );
}

const AVC_CANDIDATES = ["avc1.640028", "avc1.640021", "avc1.64001f", "avc1.42002a", "avc1.42001f"];

async function pickAvcCodec(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<string | null> {
  const Ctor = (
    window as unknown as {
      VideoEncoder?: { isConfigSupported: (c: object) => Promise<{ supported: boolean }> };
    }
  ).VideoEncoder;
  if (!Ctor?.isConfigSupported) return null;
  for (const codec of AVC_CANDIDATES) {
    try {
      const r = await Ctor.isConfigSupported({ codec, width, height, framerate: fps, bitrate });
      if (r.supported) return codec;
    } catch {
      /* try next */
    }
  }
  return null;
}

async function supportsAacEncoder(
  sampleRate: number,
  numberOfChannels: number,
  bitrate: number,
): Promise<boolean> {
  const Ctor = (
    window as unknown as {
      AudioEncoder?: {
        isConfigSupported: (config: AudioEncoderConfig) => Promise<{ supported: boolean }>;
      };
    }
  ).AudioEncoder;
  if (!Ctor?.isConfigSupported) return false;
  try {
    const result = await Ctor.isConfigSupported({
      codec: "mp4a.40.2",
      sampleRate,
      numberOfChannels,
      bitrate,
    });
    return result.supported;
  } catch {
    return false;
  }
}

/**
 * Copy a keyframe, optionally shifted in time.
 *
 * Every path that duplicates a clip or splits one has to copy the keyframes,
 * and each of them used to rebuild `{ at, v }` by hand — which silently drops
 * any field added later. Easing and its control points are exactly that kind of
 * field, so the copy lives in one place now.
 */
function cloneKeyframe(k: Keyframe, at = k.at): Keyframe {
  const out: Keyframe = { at, v: { ...k.v } };
  if (k.ease) out.ease = k.ease;
  if (k.bez) out.bez = { x1: k.bez.x1, y1: k.bez.y1, x2: k.bez.x2, y2: k.bez.y2 };
  return out;
}

/**
 * Deep-copy a per-property curve set.
 *
 * `{ ...clip }` copies the object reference, so a duplicated clip shared its
 * curve arrays with the original — dragging a point on the copy silently moved
 * the original's curve too. Every field that holds nested objects needs this,
 * and every clone site must call it.
 */
function clonePropCurves(src?: PropCurves): PropCurves | undefined {
  if (!src) return undefined;
  const out: PropCurves = {};
  for (const [k, pts] of Object.entries(src)) {
    if (Array.isArray(pts)) out[k] = pts.map((p) => ({ x: p.x, y: p.y }));
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * How much to shrink the adjustment-layer buffer by.
 *
 * A band grades the whole frame, so it pays a full-frame readback plus a
 * per-pixel pass. In the preview that is capped to 1280 px on the long side so
 * scrubbing stays responsive. Exports must not be capped: `previewMaxSide` is 0
 * while exporting, and honouring that is the difference between a sharp 4K
 * render and a visibly soft band.
 */
/**
 * How long the previous frame may stand in for a missing one, in milliseconds.
 *
 * Generous enough to hide a phone's slow first decode, short enough that a real
 * stall still looks like a stall instead of a frozen picture.
 */
export const MISSING_FRAME_LIMIT_MS = 250;

/** 4x4 Bayer matrix, /16. Standard ordered-dither thresholds. */
/** What a per-pixel effect gets to look at: its own pixel plus real neighbours. */
export interface PixelView {
  r: number;
  g: number;
  b: number;
  /** pixel coordinates on the reduced pass grid */
  x: number;
  y: number;
  /** normalised 0..1 coordinates */
  nx: number;
  ny: number;
  /** luminance of this pixel, 0..1 */
  lum: number;
  /** read an actual neighbour pixel at normalised (u,v) */
  sample: (u: number, v: number) => [number, number, number];
  /** real luminance gradient magnitude here, 0..1 */
  edge: () => number;
}

const DITHER_BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/**
 * The neon bank: the colours a neon sign actually comes in.
 *
 * Cycled slowly rather than picked per clip, so two clips with the same effect
 * read as one look instead of two unrelated ones.
 */
const NEON_BANK: [number, number, number][] = [
  [255, 62, 214],
  [64, 232, 255],
  [160, 255, 96],
  [255, 202, 40],
];

export function adjustmentScale(previewMaxSide: number, W: number, H: number): number {
  if (previewMaxSide <= 0) return 1;
  return Math.min(1, 1280 / Math.max(1, W, H));
}

/**
 * How much to reduce the per-frame GRADE buffer by.
 *
 * Separate from `adjustmentScale` because the trade is different. An adjustment
 * band is a deliberate colour effect on a whole band, so softening it would be
 * visible. The per-clip grade buffer is re-read and re-written every frame, and
 * its cost is what stops a phone playing anything at all once a filter is
 * applied — 10 ms for a temperature grade and 27 ms with vignette+sharpen on a
 * fast laptop, i.e. several times a phone's entire frame budget.
 *
 * The cheap CSS path (brightness/contrast/saturation/hue/fade) never touches
 * this and stays at full preview resolution, so adding a filter that is purely
 * CSS costs nothing.
 *
 * `heavy` scales the reduction by how much work the grade actually does. On a
 * weak device a heavy grade previews at half resolution; on a strong one it
 * stays sharp. Exports (previewMaxSide === 0) always render full quality.
 */
export function gradeScale(previewMaxSide: number, W: number, H: number, heavy: boolean): number {
  if (previewMaxSide <= 0) return 1; // exporting: full quality, always
  const base = Math.min(1, previewMaxSide / Math.max(1, W, H));
  // only reduce below the device's own cap when the grade is expensive
  return heavy ? base * 0.6 : base;
}

export class Engine {
  project: Project;
  media: Map<string, MediaItem> = new Map();
  els: Map<string, ElRecord> = new Map();
  canvas: HTMLCanvasElement | null = null;
  ctx: CanvasRenderingContext2D | null = null;

  t = 0;
  playing = false;
  /** transport speed multiplier (J/K/L); 1 = real time, clamped to a sane range */
  playbackRate = 1;
  /** when set, playback loops between these two timeline seconds */
  loopRegion: { a: number; b: number } | null = null;
  loop = true;
  private raf = 0;
  /** A coalesced repaint is already scheduled for the next animation frame. */
  private drawPending = false;
  /** Handle for that repaint, so destroy() can cancel it. */
  private pendingDrawRaf: number | null = null;
  /** Set by destroy(); a queued repaint must not run against a dead engine. */
  private destroyed = false;
  /** Null until the play loop adopts its first rAF timestamp. */
  private lastNow: number | null = null;
  /** ms the clock has been held waiting for a frame (reset when ready) */
  private stallMs = 0;
  /** measured frame throughput, from measureThroughput() */
  private throughput: import("./export-plan").ExportThroughput | null = null;
  /** proxies registered before their element existed */
  private pendingProxies = new Map<string, string>();
  private lastPaintAt = 0;
  private lastUiTimeAt = 0;
  private buffering = false;
  onBufferingChange: ((buffering: boolean) => void) | null = null;

  private audioCtx: AudioContext | null = null;
  private master: GainNode | null = null;
  private exportDest: MediaStreamAudioDestinationNode | null = null;

  private chromaCache = new Map<string, HTMLCanvasElement>();
  private keyColorCache = new Map<string, [number, number, number]>();
  private lutCache = new Map<string, LutTable>();
  /** The last frame that actually contained main-track picture. */
  private lastGoodFrame: HTMLCanvasElement | null = null;
  /** When the current stretch of missing main-track picture began, ms. */
  private missingSince: number | null = null;
  /** Set by drawMainItem so draw() knows whether the main track produced pixels. */
  private mainPaintedThisFrame = false;

  private lutOff: HTMLCanvasElement | null = null;
  /** scratch copy for the sharpen pass, reused across frames */
  private sharpenBuf: Uint8ClampedArray | null = null;
  /** scratch buffer for adjustment layers (readback + put-back) */
  private adjustBuf: HTMLCanvasElement | null = null;
  /**
   * The vignette falloff ramp, built once for the strength it was built for.
   *
   * It used to be rebuilt inside gradePixels on *every* frame — 1025 entries of
   * a `**` power — for a curve that depends only on the vignette amount. Same
   * numbers, computed once instead of 30 times a second.
   */
  private vigRamp: { amount: number; ramp: Float32Array } | null = null;
  /**
   * dx² per column, so the vignette loop never recomputes it. Float64, not
   * Float32: rounding here shifts the ramp index and moves pixels by one level,
   * which would make the pass no longer bit-identical to the original.
   */
  private vigCols = new Float64Array(0);
  private vhsPattern: HTMLCanvasElement | null = null;
  /** Scratch canvas for the per-pixel effect pass (allocated once, reused). */
  /**
   * Composite cadence, in NANOSECONDS.
   *
   * The loop is driven by requestAnimationFrame (the display's own rate); this
   * only decides whether THIS frame is painted or skipped. Expressed in ns so it
   * lines up with `nowNs()` and with every other timing value in the engine, and
   * so the fractional sub-millisecond remainder is not rounded away on every
   * comparison — at 30 Hz the interval is 33_333_333 ns, not 33 ms.
   */
  private static readonly PAINT_INTERVAL_NS = Math.round(1_000_000_000 / 30);
  /** React's timeline state at 15 Hz: frequent enough to look live, slow enough
   *  not to re-render the editor on every painted frame. */
  private static readonly UI_INTERVAL_NS = Math.round(1_000_000_000 / 15);
  /**
   * How long a seek may be considered in flight before the loop stops trusting
   * the `seeked` event.
   *
   * A browser that never fires `seeked` must not wedge the loop. Previously 600
   * ms; a seek on a phone is a decode, and the measured cost of one on a long
   * file is 0.3-1.4 s, so the budget is now stated in nanoseconds and checked
   * against the clock rather than being an opaque timer.
   */
  private static readonly SEEK_BUDGET_NS = 600 * NS_PER_MS;

  private fxCanvas: HTMLCanvasElement | null = null;
  /**
   * Luma plane for the pixel-effect pass, with a one-pixel border.
   *
   * Held on the engine and grown as needed so a per-frame effect allocates
   * nothing. Recomputing luminance per neighbour read — and allocating a fresh
   * RGB tuple on every read — was what made the effects cost 31-53 ms a frame.
   */
  private fxLuma: Float64Array | null = null;
  /**
   * Media that are loading/pre-decoding for an upcoming cut.
   *
   * Kept as a field because TWO places need the same answer: the loader, and the
   * cleanup loop that pauses idle elements. When only the loader knew, the
   * cleanup loop paused exactly the element being prepared.
   */
  private warmSet = new Set<string>();
  /** Set when the engine was created, so stall times read as "3.2 s in". */
  /** Nanoseconds since the engine was created; the origin for every stall time. */
  private readonly createdAtNs = systemClock.nowNs();
  /** The wait in progress, and a bounded log of finished ones. */
  private stallOpen: StallEntry | null = null;
  stallLog: StallEntry[] = [];
  /** Fired when a wait starts (cause named) and when it ends (duration known). */
  onStall?: (cause: StallCause, entry: StallEntry) => void;
  onStallEnd?: (entry: StallEntry) => void;
  private impulse: AudioBuffer | null = null;

  /**
   * Hit rectangles of the overlays drawn in the last draw() — canvas-space
   * pixels, in draw order. Used by pickOverlayAt() so "drag the text on the
   * preview" hit-tests the exact pixels that were painted.
   */
  private overlayRects: { clipId: string; x: number; y: number; w: number; h: number }[] = [];

  /** 1 = canvas native, 2 = 4K (export only; draw() resizes the buffer). */
  exportScale = 1;

  /** True while an export is rendering — placeholders draw plain black
   *  (no "loading…" text baked into the exported video). */
  exporting = false;

  /**
   * Live-preview stabilization (from device.ts): longest canvas buffer side
   * allowed for the preview, in pixels. 0 = no cap (full quality). Export
   * always renders at full quality — the export paths temporarily clear this.
   */
  previewMaxSide = 0;

  setLuts(map: Map<string, LutTable>) {
    this.lutCache = map;
  }

  /** Decode a media blob to an AudioBuffer (cached) — used by pitch FX + captions. */
  async audioBuffer(mediaId: string): Promise<AudioBuffer | null> {
    const rec = this.els.get(mediaId);
    if (rec?.audioBuffer) return rec.audioBuffer;
    if (!rec?.url || !this.audioCtx) return null;
    try {
      const blob = await fetch(rec.url).then((r) => r.blob());
      const buf = await this.audioCtx.decodeAudioData(await blob.arrayBuffer());
      rec.audioBuffer = buf;
      return buf;
    } catch {
      return null;
    }
  }

  getMedia(mediaId: string): MediaItem | undefined {
    return this.media.get(mediaId);
  }

  /** Public span view (used by the captions module). */
  mainSpansPublic() {
    return mainSpans(this.project);
  }

  /** bump whenever the document mutates, so React can autosave/refresh */
  version = 0;
  onVersion: (() => void) | null = null;
  onTime: ((t: number) => void) | null = null;
  onPlayingChange: ((playing: boolean) => void) | null = null;

  constructor(project: Project) {
    this.project = project;
  }

  // ------------------------------------------------------------------ media

  setMedia(items: MediaItem[]) {
    this.media = new Map(items.map((m) => [m.id, m]));
  }

  private ensureEl(media: MediaItem): ElRecord {
    const rec = this.els.get(media.id);
    if (rec) return rec;
    let el: MediaEl;
    if (media.kind === "video") {
      el = document.createElement("video");
      const v = el as HTMLVideoElement;
      // Active clips are promoted to auto-preload by requestVideoLoad().
      v.preload = "metadata";
      v.playsInline = true;
    } else if (media.kind === "audio") {
      el = document.createElement("audio");
      (el as HTMLAudioElement).preload = "auto";
    } else {
      el = document.createElement("img");
    }
    // Object URLs are resolved from the IndexedDB blob by the host app and
    // handed over via attachUrl().
    const record: ElRecord = { el, url: "" };
    this.els.set(media.id, record);
    this.routeEl(record, media.id);
    return record;
  }

  hasMediaUrl(mediaId: string): boolean {
    return !!this.els.get(mediaId)?.url;
  }

  /**
   * Register a preview proxy for a media item.
   *
   * The proxy is used for decoding while editing; `attachUrl` is then re-called
   * for the active source. Exports never see this.
   */
  attachProxy(mediaId: string, proxyUrl: string) {
    const rec = this.els.get(mediaId);
    if (rec) {
      if (rec.proxyUrl && rec.proxyUrl !== proxyUrl) URL.revokeObjectURL(rec.proxyUrl);
      rec.proxyUrl = proxyUrl;
      return;
    }
    this.pendingProxies.set(mediaId, proxyUrl);
  }

  /** Which URL should a consumer use for this media right now? */
  private urlForMedia(mediaId: string, consumer: "preview" | "export"): string | undefined {
    const rec = this.els.get(mediaId);
    if (!rec) return undefined;
    return sourceFor(consumer, rec.url, rec.proxyUrl);
  }

  /**
   * Point the element at the right source for a consumer.
   *
   * Preview gets the proxy when one exists, export always gets the original.
   * Everything that chooses between the two goes through sourceFor(), so proxy
   * quality cannot leak into a delivered file.
   */
  private applySource(
    rec: ElRecord,
    media: MediaItem,
    mediaId: string,
    consumer: "preview" | "export",
  ) {
    const url = sourceFor(consumer, rec.url, rec.proxyUrl);
    if (!url) return;
    if (rec.appliedUrl === url) return;
    rec.appliedUrl = url;
    if (rec.el instanceof HTMLImageElement) {
      rec.el.src = url;
      return;
    }
    const element = rec.el as HTMLVideoElement | HTMLAudioElement;
    if (media.kind === "video") {
      const video = element as HTMLVideoElement;
      video.preload = "metadata";
      video.playsInline = true;
      // Attach listeners before src: cached object URLs may dispatch quickly.
      video.addEventListener("loadedmetadata", () => {
        if (
          Number.isFinite(video.duration) &&
          video.duration > 0 &&
          (!media.duration || media.duration <= 0)
        ) {
          media.duration = video.duration;
          this.bump();
        }
        if (video.readyState >= 2 && rec.videoLoadTimer) {
          window.clearTimeout(rec.videoLoadTimer);
          rec.videoLoadTimer = undefined;
        }
      });
      const clearWatchdog = () => {
        if (rec.videoLoadTimer) window.clearTimeout(rec.videoLoadTimer);
        rec.videoLoadTimer = undefined;
      };
      video.addEventListener("loadeddata", () => {
        clearWatchdog();
        this.draw();
      });
      video.addEventListener("seeked", () => {
        if (!this.playing) this.draw();
      });
      video.addEventListener("canplay", clearWatchdog);
      // A PROXY failing to decode must not condemn the original: fall back to
      // the real file before declaring the media unplayable.
      video.addEventListener("error", () => {
        clearWatchdog();
        if (consumer === "preview" && rec.proxyUrl && rec.appliedUrl === rec.proxyUrl) {
          rec.proxyUrl = undefined;
          rec.appliedUrl = undefined;
          this.applySource(rec, media, mediaId, "preview");
          return;
        }
        this.markVideoBroken(mediaId, "video decoder rejected this media file");
      });
    }
    element.src = url;
    element.load();
  }

  /** Re-point every element at the original files, for an export. */
  private useOriginalSources() {
    for (const [id, rec] of this.els) {
      const media = this.media.get(id);
      if (!media || !rec.url) continue;
      this.applySource(rec, media, id, "export");
    }
  }

  /** Re-point every element back at preview sources (proxies). */
  private usePreviewSources() {
    for (const [id, rec] of this.els) {
      const media = this.media.get(id);
      if (!media || !rec.url) continue;
      this.applySource(rec, media, id, "preview");
    }
  }

  attachUrl(mediaId: string, url: string) {
    const media = this.media.get(mediaId);
    if (!media) return;
    const rec = this.ensureEl(media);
    const proxy = rec.proxyUrl ?? this.pendingProxies.get(mediaId);
    if (proxy) {
      rec.proxyUrl = proxy;
      this.pendingProxies.delete(mediaId);
    }
    // preview prefers the proxy; keep BOTH urls alive so export can switch back
    rec.url = url;
    this.chromaCache.forEach((c, k) => {
      void c;
      if (this.clipUsingMedia(k, mediaId)) {
        this.chromaCache.delete(k);
        this.keyColorCache.delete(k);
      }
    });
    this.applySource(rec, media, mediaId, "preview");
    if (media.isGif && !rec.gif) {
      void fetch(url)
        .then((r) => r.blob())
        .then((blob) => decodeGifFrames(blob))
        .then((frames) => {
          const rec2 = this.els.get(mediaId);
          if (frames && rec2 && frames.frames.length > 0) {
            rec2.gif = frames;
            this.bump();
          }
        })
        .catch(() => undefined);
    }
  }

  /** Load full video data only when a clip becomes active on the timeline. */
  private requestVideoLoad(mediaId: string) {
    const rec = this.els.get(mediaId);
    if (!rec || rec.videoBroken || !(rec.el instanceof HTMLVideoElement)) return;
    const video = rec.el;
    if (video.readyState >= 2) {
      // Already have frames — clear any stale latch so a later seek can
      // re-issue a load if the decoder dropped them.
      rec.videoLoadRequested = false;
      if (rec.videoLoadTimer) {
        window.clearTimeout(rec.videoLoadTimer);
        rec.videoLoadTimer = undefined;
      }
      return;
    }
    if (rec.videoLoadRequested) return;
    rec.videoLoadRequested = true;
    video.preload = "auto";
    // Changing preload is enough for a media element which already has a
    // source. Calling load() here resets its seek position and interrupts
    // playback, especially at cuts on slower phones.
    if (video.networkState === HTMLMediaElement.NETWORK_EMPTY) {
      try {
        video.load();
      } catch {
        /* browser rejected the load */
      }
    }
    rec.videoLoadTimer = window.setTimeout(() => {
      rec.videoLoadTimer = undefined;
      if (this.els.get(mediaId) !== rec || rec.videoBroken) return;
      if (video.readyState >= 2) return;
      // A hard decoder error is the only reliable evidence. Give a slow load
      // more rope instead of condemning the clip: retry once, and only call it
      // broken if the element has actively errored.
      rec.videoLoadRequested = false;
      if (video.error) {
        this.markVideoBroken(mediaId, `decoder error ${video.error.code}: ${video.error.message}`);
      } else if (!rec.videoSlowLoadRetried) {
        rec.videoSlowLoadRetried = true;
        this.requestVideoLoad(mediaId);
      }
      // still no frame and no error: leave it alone — it may yet arrive
    }, 45000);
  }

  /** A video track can't be decoded here: switch its sound to a shadow
   *  <audio> element so the editor stays fully usable (audio, captions,
   *  export audio) while the preview shows a clear placeholder. */
  private markVideoBroken(mediaId: string, why: string) {
    const rec = this.els.get(mediaId);
    if (!rec || rec.videoBroken) return;
    rec.videoBroken = true;
    if (rec.videoLoadTimer) {
      window.clearTimeout(rec.videoLoadTimer);
      rec.videoLoadTimer = undefined;
    }
    console.warn(
      `[mayocut] video not playable on this device — ${why}: ${this.media.get(mediaId)?.name ?? mediaId}`,
    );
    // The <video>'s own audio path must go quiet (it can't render anyway);
    // the shadow element takes over the WebAudio routing.
    if (rec.sourceNode) {
      try {
        rec.sourceNode.disconnect();
      } catch {
        /* already disconnected */
      }
      rec.sourceNode = undefined;
    }
    const a = document.createElement("audio");
    a.preload = "auto";
    a.src = rec.url;
    rec.audioFallback = a;
    this.routeEl(rec, mediaId, a);
    this.bump();
    this.draw();
  }

  /** Is a video's track undecodable on this device (runtime-confirmed)? */
  isVideoBroken(mediaId: string): boolean {
    return this.els.get(mediaId)?.videoBroken ?? false;
  }

  /** The element record for a media id, creating it if needed. */
  private ensureMediaRec(mediaId: string): ElRecord {
    const media = this.media.get(mediaId);
    if (!media) throw new Error(`unknown media ${mediaId}`);
    return this.ensureEl(media);
  }

  private clipUsingMedia(clipId: string, mediaId: string): boolean {
    if (this.project.main.some((c) => c.id === clipId && c.mediaId === mediaId)) return true;
    for (const tr of this.project.tracks)
      if (tr.clips.some((c) => c.id === clipId && c.mediaId === mediaId)) return true;
    return false;
  }

  private audioEl(mediaId: string): AudioEl | undefined {
    const media = this.media.get(mediaId);
    if (!media || media.kind === "image") return undefined;
    const rec = this.ensureEl(media);
    if (rec.videoBroken && rec.audioFallback) return rec.audioFallback;
    return rec.el as AudioEl;
  }

  // ------------------------------------------------- audio FX (reverb/echo)
  // Every media element's source node flows through a per-media FX chain
  // (dry + delay/feedback echo + convolution reverb) before the master gain,
  // so effects apply to live preview *and* export alike.

  private ensureFx(mediaId: string): FxChain | null {
    const ctx = this.audioCtx;
    if (!ctx) return null;
    const rec = this.els.get(mediaId);
    if (rec?.fx) return rec.fx;
    const inNode = ctx.createGain();
    const out = ctx.createGain();
    const delay = ctx.createDelay(1.5);
    delay.delayTime.value = 0.3;
    // The echo must be a *send*: delay → delayWet → out. Without this gain
    // stage the dry and delayed signals were summed 1:1 into the output,
    // which is the "two voices at once" artefact.
    const delayWet = ctx.createGain();
    delayWet.gain.value = 0;
    const feedback = ctx.createGain();
    feedback.gain.value = 0;
    const conv = ctx.createConvolver();
    if (!this.impulse) this.impulse = makeImpulse(ctx, 1.8);
    conv.buffer = this.impulse;
    const convWet = ctx.createGain();
    convWet.gain.value = 0;
    // voice-shaping EQ sits on the dry path, before the output
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 220;
    low.gain.value = 0;
    const mid = ctx.createBiquadFilter();
    mid.type = "peaking";
    mid.frequency.value = 1600;
    mid.Q.value = 1;
    mid.gain.value = 0;
    const high = ctx.createBiquadFilter();
    high.type = "highshelf";
    high.frequency.value = 4800;
    high.gain.value = 0;
    inNode.connect(low);
    low.connect(mid);
    mid.connect(high);
    // One-tap effects live in a swappable stage after the voice EQ, so
    // preview and export share one graph and a clip's effect can change
    // without tearing down the delay/reverb sends.
    const fxIn = ctx.createGain();
    const fxOut = ctx.createGain();
    high.connect(fxIn);
    fxIn.connect(fxOut);
    fxOut.connect(out); // dry
    inNode.connect(delay);
    delay.connect(delayWet);
    delayWet.connect(out);
    delay.connect(feedback);
    feedback.connect(delay);
    inNode.connect(conv);
    conv.connect(convWet);
    convWet.connect(out);
    out.connect(this.master!);
    const chain: FxChain = {
      in: inNode,
      out,
      delay,
      delayWet,
      feedback,
      conv,
      convWet,
      low,
      mid,
      high,
      fxIn,
      fxOut,
      fxNodes: [],
    };
    if (rec) {
      if (rec.sourceNode) {
        try {
          rec.sourceNode.disconnect();
          rec.sourceNode.connect(inNode);
        } catch {
          /* node may be unconnected */
        }
      }
      rec.fx = chain;
    }
    return chain;
  }

  /**
   * Route a media element into the WebAudio FX chain exactly once.
   *
   * Every audible element MUST go through WebAudio: once routed, the
   * element's audio can never also leak out the native output (which is how
   * "double audio" / echo happens on Android Chromium when an element plays
   * both ways). Elements created BEFORE the AudioContext exists are
   * back-filled by the syncElements sweep — without that, clips added after
   * the first play would bypass volume/FX AND be silent in exports.
   */
  private routeEl(rec: ElRecord, mediaId: string, target?: AudioEl) {
    const ctx = this.audioCtx;
    const el = target ?? (rec.el as AudioEl);
    if (!ctx || el instanceof HTMLImageElement || rec.sourceNode) return;
    try {
      rec.sourceNode = ctx.createMediaElementSource(el);
      rec.sourceNode.connect(this.ensureFx(mediaId)!.in);
    } catch {
      /* element already routed elsewhere — ignore */
    }
  }

  /**
   * Decode a source segment [inS, outS), preserving its channels and also
   * producing a mono waveform for analysis. Powers "Extract audio". Limit: sources
   * up to ~15 min (decodeAudioData needs the whole file in memory).
   */
  async extractAudioWav(
    mediaId: string,
    inS: number,
    outS: number,
  ): Promise<{
    samples: Float32Array;
    channels: Float32Array[];
    sampleRate: number;
    duration: number;
  } | null> {
    if (!this.audioBufferAllowed(mediaId)) return null;
    await this.ensureAudio();
    const buf = await this.audioBuffer(mediaId);
    if (!buf) return null;
    const sr = buf.sampleRate;
    const start = Math.max(0, Math.floor(inS * sr));
    const end = Math.min(buf.length, Math.ceil(outS * sr));
    if (end - start < sr * 0.15) return null;
    const n = end - start;
    const chs = buf.numberOfChannels;
    const out = new Float32Array(n);
    for (let c = 0; c < chs; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] += d[start + i] / chs;
    }
    const channels = Array.from({ length: chs }, (_, c) => buf.getChannelData(c).slice(start, end));
    return { samples: out, channels, sampleRate: sr, duration: n / sr };
  }

  /** On-device memory guard for full-file audio decode. */
  private audioBufferAllowed(mediaId: string): boolean {
    const m = this.media.get(mediaId);
    if (!m) return false;
    if (m.duration == null) return true; // unknown length — let decode decide
    return m.duration <= 15 * 60;
  }

  /** Apply the active clip's FX to its media chain (no-op when nothing is active). */
  private syncFx() {
    const t = this.t;
    const active = new Map<
      string,
      {
        reverb: number;
        echo: number;
        low?: number;
        mid?: number;
        high?: number;
        fx: AudioFxId;
      }
    >();
    for (const tr of this.project.tracks)
      for (const c of tr.clips) {
        if (c.kind !== "audio" || !c.mediaId) continue;
        if (t >= c.start && t < c.start + c.duration) {
          active.set(c.mediaId, {
            reverb: clamp01(c.fx?.reverb ?? 0),
            echo: clamp01(c.fx?.echo ?? 0),
            fx: c.audioFx ?? "none",
          });
        }
      }
    // voice shaping from main clips (bass / mid / treble "voice enhance")
    for (const s2 of mainSpans(this.project)) {
      if (!s2.clip.voice) continue;
      if (t >= s2.start && t < s2.end) {
        const cur = active.get(s2.clip.mediaId) ?? { reverb: 0, echo: 0, fx: "none" as AudioFxId };
        active.set(s2.clip.mediaId, {
          ...cur,
          low: s2.clip.voice.low,
          mid: s2.clip.voice.mid,
          high: s2.clip.voice.high,
        });
      }
    }
    for (const [id, rec] of this.els) {
      if (!rec.el || rec.el instanceof HTMLImageElement) continue;
      const fx = this.ensureFx(id);
      if (!fx) continue;
      const a = active.get(id);
      const reverb = a?.reverb ?? 0;
      const echo = a?.echo ?? 0;
      fx.delay.delayTime.value = 0.22 + 0.18 * echo;
      // wet level scales with the amount; 0 means genuinely silent
      fx.delayWet.gain.value = echo > 0 ? 0.65 * echo : 0;
      fx.feedback.gain.value = echo > 0 ? 0.45 * echo : 0;
      fx.convWet.gain.value = reverb;
      // voice shaping (dB: ±12 for a strong but usable range)
      fx.low.gain.value = (a?.low ?? 0) * 12;
      fx.mid.gain.value = (a?.mid ?? 0) * 10;
      fx.high.gain.value = (a?.high ?? 0) * 12;
      // pull dry down slightly when wet is hot to avoid clipping
      fx.in.gain.value = 1 - 0.35 * Math.max(reverb, echo);
      // One-tap effect: swapped only when it changes, and cleared for media
      // that is not currently under an effected clip.
      this.setAudioFx(rec, a?.fx ?? "none");
    }
  }

  /**
   * Put a one-tap audio effect on a media's chain, or clear it.
   *
   * Rebuilds only when the effect actually changes: a rebuild disconnects and
   * reconnects nodes, which would click if it happened on every frame.
   */
  private setAudioFx(rec: ElRecord, id: AudioFxId) {
    const ctx = this.audioCtx;
    const fx = rec.fx;
    if (!ctx || !fx || !fx.fxIn || !fx.fxOut) return;
    if (fx.fxId === id) return;
    // tear down the previous effect
    for (const n of fx.fxNodes) {
      try {
        n.disconnect();
      } catch {
        /* already disconnected */
      }
      const maybe = n as AudioNode & { stop?: (when?: number) => void };
      if (typeof maybe.stop === "function") {
        try {
          maybe.stop();
        } catch {
          /* an oscillator can only be stopped once */
        }
      }
    }
    fx.fxNodes = [];
    try {
      fx.fxIn.disconnect();
    } catch {
      /* nothing connected yet */
    }
    if (id === "none") {
      fx.fxIn.connect(fx.fxOut);
      fx.fxId = id;
      return;
    }
    const chain = buildAudioFx(ctx, id, {
      impulse: (sec) => {
        if (!this.impulse || Math.abs(this.impulse.duration - sec) > 0.05) {
          this.impulse = makeImpulse(ctx, sec);
        }
        return this.impulse;
      },
    });
    fx.fxIn.connect(chain.input);
    chain.output.connect(fx.fxOut);
    fx.fxNodes = [chain.input, chain.output, ...chain.nodes];
    fx.fxId = id;
  }

  /** Pitch-shifted playback of a short overlay audio clip via buffer source. */
  private async startBufferSource(c: OverlayClip, local: number) {
    if (!this.audioCtx) return;
    const mediaId = c.mediaId!;
    const rec = this.els.get(mediaId);
    if (!rec) return;
    if (
      rec.bufSrc &&
      rec.bufClip?.clipId === c.id &&
      Math.abs(rec.bufClip.start + (this.audioCtx.currentTime - (rec.bufStartWall ?? 0)) - local) <
        0.4
    )
      return; // still the same clip, close enough — keep playing
    this.stopBufSource(mediaId);
    const buf = rec.audioBuffer ?? (await this.audioBuffer(mediaId));
    if (!buf || !rec.fx) return;
    const src = this.audioCtx.createBufferSource();
    src.buffer = buf;
    src.detune.value = Math.max(-1200, Math.min(1200, (c.fx?.pitch ?? 0) * 100));
    src.connect(rec.fx.in);
    rec.bufSrc = src;
    rec.bufClip = { clipId: c.id, start: local };
    rec.bufStartWall = this.audioCtx.currentTime;
    try {
      src.start(0, Math.min(local, buf.duration));
    } catch {
      /* overlapping start — ignore */
    }
  }

  private stopBufSource(mediaId: string) {
    const rec = this.els.get(mediaId);
    if (rec?.bufSrc) {
      try {
        rec.bufSrc.onended = null;
        rec.bufSrc.stop();
      } catch {
        /* already stopped */
      }
      rec.bufSrc = undefined;
      rec.bufClip = undefined;
    }
  }

  // ------------------------------------------------------------- timebase

  duration(): number {
    return projectDuration(this.project);
  }

  seek(t: number) {
    // Clamp into a guaranteed-finite range. `Math.max(0, Math.min(NaN, x))` is
    // NaN — the clamp helpers do NOT reject a non-finite bound — so a single bad
    // duration used to leave `this.t` permanently NaN, and every frame then threw
    // "Invalid timeline time" out of sampleTimeline and took the editor down.
    const dur = this.duration();
    const limit = Number.isFinite(dur) && dur > 0 ? dur : 0;
    const want = Number.isFinite(t) ? t : 0;
    this.t = Math.max(0, Math.min(limit, want));
    this.syncElements(true);
    this.draw();
    this.onTime?.(this.t);
  }

  async play() {
    if (this.playing) return;
    if (this.duration() === 0) return;
    await this.ensureAudio();
    // Where Play actually starts. This used to rewind only at the very end of
    // the timeline, so Play from the first fraction of a second "did not start
    // from the beginning" and could look like it never moved.
    this.t = playbackStartTime(this.t, this.duration());
    this.syncElements(true);
    this.onTime?.(this.t);
    // Wait for the opening frame before the clock starts moving, but only while
    // something on screen has never produced a frame. Without the wait the first
    // ~0.3 s of a cold video played over a blank frame (the "starts black"
    // report); with an unconditional wait, Play on an already-visible clip
    // stalled for up to 700 ms and felt dead.
    const cold = this.videosAwaitingFrame().length > 0;
    await this.awaitFrameFor(this.t, playStartBudgetMs(!cold));
    this.playing = true;
    // Seeded on the SAME clock the loop will use.
    //
    // This used to be `performance.now() * NS_PER_MS` while the loop derived
    // `now` from the requestAnimationFrame timestamp. Those are different
    // readings of the same clock: the rAF timestamp is the moment the frame
    // STARTED, which can be tens of milliseconds BEFORE a performance.now()
    // taken during that frame. The first frame therefore computed a NEGATIVE
    // dt, `this.t` went negative, and sampleTimeline threw "Invalid timeline
    // time (-0.0548…)" — the reported crash, which took the editor down on a
    // phone where a frame legitimately takes ~50 ms.
    //
    // The loop adopts this value on its first frame (see `if (this.lastNow ===
    // null)`), so playback costs no forced layout here and every dt is
    // measured on one clock.
    this.lastNow = null;
    this.lastPaintAt = 0;
    this.lastUiTimeAt = 0;
    this.onPlayingChange?.(true);
    this.syncElements(true);
    const els = this.activeAudioEls();
    for (const e of els) if (!e.clipReverse) void e.el.play().catch(() => undefined);
    this.loopRaf();
  }

  private setBuffering(value: boolean) {
    if (this.buffering === value) return;
    this.buffering = value;
    if (value) this.noteStallStart();
    else this.noteStallEnd();
    this.onBufferingChange?.(value);
  }

  /** Only active visual sources can hold up the timeline. */
  /**
   * Seek an element and remember that a seek is in flight.
   *
   * Every `el.currentTime = x` in this file goes through here so the play loop
   * can tell "we asked it to jump and it is honouring that" from "the decoder
   * has stalled". The old code could not, so it treated both the same way — it
   * paused every element, which on several browsers cancels the very seek that
   * would have cleared the condition, and the transport stayed stuck.
   */
  private seekEl(rec: ElRecord, mediaId: string, to: number, kind: SeekKind = "sync") {
    // Seek the element this record owns: for a broken-video fallback that is
    // the shadow <audio>, and seeking a different element would report success
    // while the audible one stayed put.
    const el = (rec.videoBroken && rec.audioFallback ? rec.audioFallback : rec.el) as
      HTMLVideoElement | HTMLAudioElement | HTMLImageElement;
    if (el instanceof HTMLImageElement) return;
    const target = Math.max(0, to);
    if (!Number.isFinite(target)) return;
    try {
      rec.seeking = true;
      rec.seekKind = kind;
      if (kind === "drift") rec.lastDriftSeekAt = systemClock.nowNs();
      // A small FORWARD jump is nearly free: the element already holds that
      // data. `fastSeek` takes the nearest keyframe instead of decoding
      // precisely, which is the difference between a cut that flows and one
      // that stops to think. Only used when no drift correction will follow
      // immediately, and only forwards — a backward fastSeek lands further off
      // than the seek it replaced.
      const cost = seekCost(el.currentTime, target);
      const fast = el as HTMLVideoElement & { fastSeek?: (t: number) => void };
      if (cost.forward && !cost.expensive && typeof fast.fastSeek === "function") {
        fast.fastSeek(target);
      } else {
        el.currentTime = target;
      }
    } catch {
      rec.seeking = false; /* not seekable yet — nothing in flight */
      return;
    }
    if (rec.seekTimer) window.clearTimeout(rec.seekTimer);
    // A browser that never fires `seeked` must not wedge the loop: clear the
    // flag on a budget, well past any plausible seek on a phone.
    //
    // The budget is a NANOSECOND deadline and the timer is only a wake-up. The
    // timer cannot be more precise than a millisecond, so it is re-armed from the
    // remaining time rather than trusted to land exactly — a handler that fires
    // a fraction early must not clear a seek that still has time on the clock.
    rec.seekDeadlineNs = systemClock.nowNs() + Engine.SEEK_BUDGET_NS;
    const onSeekBudget = () => {
      const nowNs = systemClock.nowNs();
      if (!reached(nowNs, rec.seekDeadlineNs ?? 0)) {
        // Woken early: ask for exactly what is left.
        rec.seekTimer = window.setTimeout(
          onSeekBudget,
          timerDelayMs(rec.seekDeadlineNs ?? nowNs, nowNs),
        );
        return;
      }
      rec.seekTimer = undefined;
      rec.seekDeadlineNs = undefined;
      rec.seeking = false;
      rec.seekKind = undefined;
    };
    rec.seekTimer = window.setTimeout(
      onSeekBudget,
      timerDelayMs(rec.seekDeadlineNs, systemClock.nowNs()),
    );
    const clear = () => {
      // Clearing the kind matters as much as clearing the latch: a stale
      // "drift" left on the record would excuse the NEXT seek — including a
      // genuine cut — from holding the transport, and the picture would race
      // ahead of the decoder.
      rec.seeking = false;
      rec.seekKind = undefined;
      if (rec.seekTimer) {
        window.clearTimeout(rec.seekTimer);
        rec.seekTimer = undefined;
      }
      el.removeEventListener("seeked", clear);
    };
    el.addEventListener("seeked", clear, { once: true });
  }

  /**
   * Videos that the play loop must not run past yet.
   *
   * This used to be "any active video whose readyState is below HAVE_CURRENT_DATA
   * or is seeking". `readyState < 2` is also what a browser reports for normal
   * re-buffering mid-playback, and seeking is what the loop itself causes by
   * correcting drift every frame — so with an overlay video present the loop
   * kept tripping over its own seeks, pausing every element, and the picture
   * froze for a moment, again and again, until the clip ended.
   *
   * The rule now:
   *   - a seek WE issued and whose `seeked` has not arrived: wait (bounded);
   *   - a clip that has never shown a frame: wait, but do not pause the others;
   *   - anything that has played and dipped below readyState 2: keep going. A
   *     stale frame for a few milliseconds is invisible; a stall is not.
   */
  /**
   * Decoders that must produce a frame before the clock may advance.
   *
   * ONLY clips on screen now count. A clip being warmed for the next cut, or a
   * decoder reloading after an edit elsewhere, used to be included — so the
   * transport waited on work nobody was looking at, and the editor announced
   * "Preparing video" for background preparation. Changing the speed of a clip
   * of a DIFFERENT part of the timeline, or adding an overlay that forced a
   * reload, was enough to show it.
   */
  private videosAwaitingFrame(): HTMLVideoElement[] {
    const ids = new Set<string>();
    const sample = sampleTimeline(this.project, this.t);
    for (const s of sample.main) ids.add(s.clip.mediaId);
    for (const layer of sample.overlays) {
      const track = this.project.tracks.find((tr) => tr.id === layer.trackId);
      if (!track?.hidden && layer.clip.kind === "video" && layer.clip.mediaId)
        ids.add(layer.clip.mediaId);
    }
    const pending: HTMLVideoElement[] = [];
    for (const id of ids) {
      const rec = this.els.get(id);
      if (!rec || rec.videoBroken || !(rec.el instanceof HTMLVideoElement)) continue;
      this.requestVideoLoad(id);
      const el = rec.el;
      if (el.readyState >= 2) rec.warm = true;
      if (
        blocksPlayback({
          readyState: el.readyState,
          seeking: !!rec.seeking,
          blocksWhileSeeking: rec.seekKind !== "drift",
          warm: !!rec.warm,
          videoBroken: !!rec.videoBroken,
        })
      ) {
        pending.push(el);
      }
    }
    return pending;
  }

  /** Wait for the first frame before starting a real-time export recording. */
  private async prepareExportFrame() {
    this.syncElements(true);
    const pending = this.videosAwaitingFrame();
    await Promise.all(
      pending.map(
        (el) =>
          new Promise<void>((resolve, reject) => {
            const cleanup = () => {
              clearTimeout(timer);
              el.removeEventListener("loadeddata", check);
              el.removeEventListener("seeked", check);
              el.removeEventListener("error", fail);
            };
            const check = () => {
              if (el.readyState >= 2 && !el.seeking) {
                cleanup();
                resolve();
              }
            };
            const fail = () => {
              cleanup();
              reject(new Error("Video could not be decoded for export"));
            };
            el.addEventListener("loadeddata", check);
            el.addEventListener("seeked", check);
            el.addEventListener("error", fail);
            const timer = setTimeout(() => {
              cleanup();
              reject(
                new Error("Video took too long to load for export. Try a smaller H.264 video."),
              );
            }, 15000);
            check();
          }),
      ),
    );
    this.draw();
  }

  pause() {
    if (!this.playing) return;
    this.playing = false;
    this.setBuffering(false);
    cancelAnimationFrame(this.raf);
    for (const rec of this.els.values()) {
      const e = rec.el as Partial<AudioEl>;
      if (e && !e.paused) e.pause?.();
      if (rec.audioFallback && !rec.audioFallback.paused) rec.audioFallback.pause();
    }
    this.onPlayingChange?.(false);
    this.draw();
    this.onTime?.(this.t);
  }

  toggle() {
    if (this.playing) this.pause();
    else void this.play();
  }

  /**
   * Position the timeline at `t` and make sure the picture is actually ready
   * before a frame is captured.
   *
   * The real-time export paths sampled `draw()` on a timer, so any moment where
   * the element was still seeking became a blank (black) frame in the exported
   * file — the same class of bug as the black opening in the preview. Export
   * must never capture a frame it has not confirmed.
   */
  private async frameReadyAt(t: number, budgetMs = 500): Promise<void> {
    this.seek(t);
    const comp = resolveComposition(this.project, t);
    const waits: Promise<void>[] = [];
    for (const layer of comp.main) {
      const rec = this.els.get(layer.clip.mediaId);
      const el = rec?.el;
      if (!(el instanceof HTMLVideoElement)) continue;
      if (el.readyState >= 2 && Math.abs(el.currentTime - layer.src) <= 0.15) continue;
      waits.push(
        new Promise<void>((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.clearTimeout(timer);
            el.removeEventListener("seeked", finish);
            el.removeEventListener("loadeddata", finish);
            el.removeEventListener("canplay", finish);
            resolve();
          };
          const timer = window.setTimeout(finish, budgetMs);
          el.addEventListener("seeked", finish);
          el.addEventListener("loadeddata", finish);
          el.addEventListener("canplay", finish);
          try {
            el.currentTime = layer.src;
          } catch {
            finish();
          }
        }),
      );
    }
    if (waits.length) await Promise.all(waits);
    this.draw();
  }

  /**
   * Is the picture for `t` actually on screen?
   *
   * Returns "loading" when a visible layer's element has no decoded frame yet,
   * so the transport can hold the clock rather than run over a blank frame.
   * Images and text are always ready; only video can be late.
   */
  private visibleLayerReady(t: number): "ready" | "loading" {
    const comp = resolveComposition(this.project, t);
    for (const layer of comp.main) {
      const rec = this.els.get(layer.clip.mediaId);
      const el = rec?.el;
      if (!(el instanceof HTMLVideoElement)) continue;
      if (el.readyState < 2 || el.videoWidth === 0) return "loading";
    }
    return "ready";
  }

  /**
   * Wait (bounded) until every visible media element has a frame for `t`.
   *
   * Resolves early if everything is already ready, and gives up after
   * `budgetMs` so a genuinely broken source cannot hang the transport. The
   * caller uses this before starting playback, which is what stops the first
   * moments of a clip from being black.
   */
  /**
   * Ask an element to have a SPECIFIC frame ready, while it is still off screen.
   *
   * `requestVideoLoad` only starts the network fetch, so the browser buffers
   * from the start of the file and the first seek at the cut is a cold one.
   * Parking the element a frame inside the clip it is about to play means the
   * decoder has already opened that GOP by the time the playhead arrives.
   *
   * Deliberately cheap and safe: only moves an element that is NOT playing and
   * has not already got data for that position. It must never fight playback, so
   * a warm target that is also on screen is left completely alone.
   */
  private prerollVideoLoad(mediaId: string, to: number) {
    const rec = this.els.get(mediaId);
    if (!rec || rec.videoBroken || !(rec.el instanceof HTMLVideoElement)) return;
    const video = rec.el;
    if (!video.paused) return; // never reposition something that is running
    if (rec.seeking) return; // a seek is already in flight
    if (video.readyState >= HAVE_ENOUGH_DATA) return; // already prepared
    const target = Math.max(0, to);
    if (!Number.isFinite(target)) return;
    // Under a tenth of a second away is already the right frame.
    if (Math.abs(video.currentTime - target) < 0.1) return;
    try {
      // `fastSeek` is the cheap path: nearest keyframe, no re-decode of the
      // whole file. Where it is missing, a normal seek is still better aimed
      // than nothing, and this only ever runs off screen.
      const el = video as HTMLVideoElement & { fastSeek?: (t: number) => void };
      if (typeof el.fastSeek === "function") el.fastSeek(target);
      else video.currentTime = target;
    } catch {
      /* a browser that refuses an off-screen seek is not an error */
    }
  }

  private awaitFrameFor(t: number, budgetMs = 700): Promise<void> {
    const comp = resolveComposition(this.project, t);
    const pending: { el: HTMLVideoElement; src: number }[] = [];
    for (const layer of comp.main) {
      const rec = this.els.get(layer.clip.mediaId);
      const el = rec?.el;
      if (!(el instanceof HTMLVideoElement)) continue;
      if (el.readyState >= 2) {
        // have data; nudge it to the exact position if it is far off
        if (Math.abs(el.currentTime - layer.src) > 0.2) {
          try {
            el.currentTime = layer.src;
          } catch {
            /* not seekable yet */
          }
        }
        continue;
      }
      this.requestVideoLoad(layer.clip.mediaId);
      pending.push({ el, src: layer.src });
    }
    if (!pending.length) return Promise.resolve();

    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        for (const p of pending) {
          p.el.removeEventListener("loadeddata", onReady);
          p.el.removeEventListener("canplay", onReady);
          p.el.removeEventListener("seeked", onReady);
        }
        resolve();
      };
      const onReady = () => {
        if (pending.every((p) => p.el.readyState >= 2)) finish();
      };
      const timer = window.setTimeout(finish, budgetMs);
      for (const p of pending) {
        p.el.addEventListener("loadeddata", onReady);
        p.el.addEventListener("canplay", onReady);
        p.el.addEventListener("seeked", onReady);
      }
    });
  }

  private loopRaf() {
    cancelAnimationFrame(this.raf);
    /**
     * SUPERVISED STEP.
     *
     * The loop body calls into the timeline resolver, the media elements and the
     * renderer. If any of those throws, the old code simply never re-armed the
     * requestAnimationFrame: playback froze, the transport stayed in "playing",
     * and the transport could not be restarted because `play()` early-returns
     * when it already thinks it is playing. That is a ZOMBIE TRANSPORT — the
     * reported crash left exactly that state behind.
     *
     * Now a throw stops the transport cleanly and is reported, so the user can
     * press Play again instead of being stuck. The error is still surfaced (it
     * is not swallowed), but the editor stays usable.
     */
    this.raf = requestAnimationFrame((t) => this.loopSupervised(t));
  }

  /** Entry point for every frame: runs the step, or stops the transport cleanly. */
  private loopSupervised(rafMs: number) {
    try {
      this.loopStep(rafMs);
    } catch (error) {
      this.stopOnLoopError(error);
    }
  }

  /**
   * The transport failed mid-frame: stop it in a state the user can recover from.
   *
   * Deliberately NOT silent: the error is re-thrown out of a microtask so the
   * existing global handler still records it (the red bar in the shell names the
   * real cause). What changes is that `playing` goes false and the loop stops,
   * so the next Play press works.
   */
  private stopOnLoopError(error: unknown) {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    try {
      for (const rec of this.els.values()) {
        const e = rec.el as Partial<AudioEl>;
        if (e && !e.paused) e.pause?.();
        if (rec.audioFallback && !rec.audioFallback.paused) rec.audioFallback.pause();
      }
    } catch {
      /* stopping audio must not mask the original failure */
    }
    this.onPlayingChange?.(false);
    // NOT reported via onStall: a stall has a cause and a duration, and this is
    // neither. Fabricating a stall entry would pollute the stall report that
    // exists to explain playback problems.
    // Re-throw asynchronously so the reporter records the real cause without
    // re-entering this handler synchronously from inside the rAF callback.
    queueMicrotask(() => {
      throw error instanceof Error ? error : new Error(String(error));
    });
  }

  /** One frame of the transport. Extracted so `loopRaf` can supervise it. */
  private loopStep(rafMs: number) {
    {
      if (!this.playing) return;
      // requestAnimationFrame hands us MILLISECONDS. Every cadence in this class
      // is expressed in NANOSECONDS (PAINT_INTERVAL_NS, UI_INTERVAL_NS), so the
      // timestamp is converted once, here, and `now` is ns for the rest of the
      // frame.
      //
      // This conversion is the whole bug that made playback paint nothing: the
      // loop used to compare the ms timestamp directly against the ns constants,
      // so `now - lastPaintAt >= 33_333_333` needed 9.26 HOURS of playback to
      // become true and the guard was false on every frame. draw() and onTime()
      // were therefore never called from the play loop at all — the preview only
      // advanced on incidental events (a `seeked`, a `loadeddata`), and the
      // timeline time text never moved. All the "seamless playback" work beneath
      // this line was dead code in practice.
      const now = rafMs * NS_PER_MS;
      // Do not advance the timeline or let audio run ahead while a preview
      // video is still loading or seeking. Real-time exports preflight their
      // first frame separately and must not silently insert recording time.
      if (!this.exporting && this.videosAwaitingFrame().length) {
        if (!this.buffering) {
          this.setBuffering(true);
          // A hard stop pauses every element, so the audio stops too. That was
          // the "it goes silent" half of the report: a cut that needed a frame
          // killed the sound the user was listening to, and held a still picture
          // while it waited.
          //
          // It is now the last resort, and it can only happen when there is no
          // picture to hold AND nothing audible to keep. If anything is still
          // making sound, the picture holds its last frame and the audio runs
          // on — which is what an NLE does and what a viewer expects.
          if (this.allActiveVideosCold() && !this.anyElementAudible()) {
            for (const [id, rec] of this.els) {
              const el = rec.el as Partial<AudioEl>;
              if (el && !el.paused) el.pause?.();
              if (rec.audioFallback && !rec.audioFallback.paused) rec.audioFallback.pause();
              if (rec.bufSrc) this.stopBufSource(id);
            }
          }
          // Otherwise something IS on screen: let it keep playing while the
          // other element catches up. Pausing here used to interrupt the seek
          // that was going to resolve the wait, so the loop waited for ever.
        }
        this.lastNow = now;
        this.raf = requestAnimationFrame((t) => this.loopSupervised(t));
        return;
      }
      if (this.buffering) {
        this.setBuffering(false);
        this.syncElements(true);
        this.lastNow = now;
      }
      // dt is CLAMPED TO BOTH ENDS, and a null lastNow only happens on the
      // first frame after play(). A negative dt is not theoretical: it is what
      // the reported RangeError was made of. An unclamped negative step moved
      // the playhead before zero, sampleTimeline rejected it, and the throw
      // escaped the draw loop into the global error handler — the editor stayed
      // on screen behind a red bar, and every later frame threw the same way.
      const previous = this.lastNow;
      const dt =
        previous === null ? 0 : Math.min(0.25, Math.max(0, (now - previous) / NS_PER_SECOND));
      const dur = this.duration();
      this.lastNow = now;
      // Transport rate. Clamped rather than trusted: a stale or NaN rate would
      // either freeze the clock or run it at 1000x.
      const rate = Number.isFinite(this.playbackRate)
        ? Math.max(0.1, Math.min(8, this.playbackRate))
        : 1;
      this.t += dt * rate;
      // A loop region is what makes frame-level review bearable: watch the same
      // second of a cut until it is right, without re-seeking by hand.
      const region = this.loopRegion;
      const regionEnd = region && region.b > region.a ? Math.min(region.b, dur) : null;
      const regionStart = region ? Math.max(0, region.a) : 0;
      if (regionEnd !== null && this.t >= regionEnd) {
        this.t = regionStart;
        this.syncElements(true);
      } else if (this.t >= dur) {
        if (this.loop && dur > 0) {
          this.t = 0;
          // Restarting is not drift correction: every element is sitting at the
          // END of its clip and must be rewound, so this pass has to be hard.
          // It used to be indistinguishable from a normal frame's sync, which is
          // why a looped preview appeared to "prepare the video again" every time
          // it finished.
          this.rewindElements();
          this.syncElements(true);
        } else {
          this.t = dur;
          this.playing = false;
          for (const rec of this.els.values()) {
            const e = rec.el as Partial<AudioEl>;
            if (e && !e.paused) e.pause?.();
            if (rec.audioFallback && !rec.audioFallback.paused) rec.audioFallback.pause();
          }
          this.onPlayingChange?.(false);
          this.draw();
          this.onTime?.(this.t);
          return;
        }
      }
      // Keep clock precision at display refresh; composite preview at 30 fps
      // and update React's timeline state at 15 fps to avoid render thrashing.
      if (now - this.lastPaintAt >= Engine.PAINT_INTERVAL_NS) {
        this.lastPaintAt = now;
        this.syncElements(false);
        this.draw();
      }
      if (now - this.lastUiTimeAt >= Engine.UI_INTERVAL_NS) {
        this.lastUiTimeAt = now;
        this.onTime?.(this.t);
      }
      this.raf = requestAnimationFrame((t) => this.loopSupervised(t));
    }
  }

  /**
   * True when no active video can show a frame right now.
   *
   * Distinct from `videosAwaitingFrame().length > 0`: one element can be
   * catching up while another is happily showing a frame, and in that case
   * stopping the transport is the wrong call.
   */
  /**
   * Is anything currently making sound?
   *
   * Used to decide whether a stall is allowed to stop the world. Silencing a
   * running soundtrack to wait for a picture is never the right trade.
   */
  private anyElementAudible(): boolean {
    for (const rec of this.els.values()) {
      const el = rec.el as Partial<AudioEl>;
      if (el && !el.paused && (el.volume ?? 0) > 0.001) return true;
      const fb = rec.audioFallback as Partial<AudioEl> | undefined;
      if (fb && !fb.paused && (fb.volume ?? 0) > 0.001) return true;
      if (rec.bufSrc) return true;
    }
    return false;
  }

  /**
   * Which clips are on screen right now, and what state their decoders are in.
   *
   * Exposed so a stall can be REPORTED with its cause instead of guessed at.
   */
  private activePlaybackStates(): VideoPlaybackState[] {
    const out: VideoPlaybackState[] = [];
    const sample = sampleTimeline(this.project, this.t);
    for (const s of sample.main) {
      const rec = this.els.get(s.clip.mediaId);
      if (!rec || !(rec.el instanceof HTMLVideoElement)) continue;
      out.push({
        readyState: rec.el.readyState,
        seeking: !!rec.seeking,
        blocksWhileSeeking: rec.seekKind !== "drift",
        warm: !!rec.warm,
        videoBroken: !!rec.videoBroken,
      });
    }
    return out;
  }

  /** Record the start of a wait, with its cause. Ends when buffering clears. */
  private noteStallStart() {
    const cause = stallCause(this.activePlaybackStates());
    const t = this.t;
    const span = mainSpans(this.project).find((s) => t >= s.start && t < s.end);
    this.stallOpen = {
      at: Math.round(systemClock.nowNs() - this.createdAtNs),
      cause,
      clip: span?.clip.id ?? "—",
    };
    this.onStall?.(cause, {
      at: this.stallOpen.at,
      cause,
      clip: this.stallOpen.clip,
    });
  }

  private noteStallEnd() {
    if (!this.stallOpen) return;
    const waitedNs = Math.round(systemClock.nowNs() - this.createdAtNs) - this.stallOpen.at;
    const done = { ...this.stallOpen, waited: Math.max(0, waitedNs) };
    this.stallLog = pushStall(this.stallLog, done);
    this.stallOpen = null;
    this.onStallEnd?.(done);
  }

  private allActiveVideosCold(): boolean {
    const sample = sampleTimeline(this.project, this.t);
    const states: VideoPlaybackState[] = [];
    for (const s of sample.main) {
      const rec = this.els.get(s.clip.mediaId);
      if (!rec || !(rec.el instanceof HTMLVideoElement)) continue;
      states.push({
        readyState: rec.el.readyState,
        seeking: !!rec.seeking,
        blocksWhileSeeking: rec.seekKind !== "drift",
        warm: !!rec.warm,
        videoBroken: !!rec.videoBroken,
      });
    }
    for (const layer of sample.overlays) {
      const track = this.project.tracks.find((tr) => tr.id === layer.trackId);
      if (track?.hidden || layer.clip.kind !== "video" || !layer.clip.mediaId) continue;
      const rec = this.els.get(layer.clip.mediaId);
      if (!rec || !(rec.el instanceof HTMLVideoElement)) continue;
      states.push({
        readyState: rec.el.readyState,
        seeking: !!rec.seeking,
        blocksWhileSeeking: rec.seekKind !== "drift",
        warm: !!rec.warm,
        videoBroken: !!rec.videoBroken,
      });
    }
    return shouldHardStop(states);
  }

  /**
   * Glue media elements to the timeline clock.
   * Reverse clips: the element is held paused and re-seeked to the mirrored
   * source position every frame. The PICTURE is frame-stepped because an
   * element cannot run backwards, but the SOUND is real: the offline mixers
   * read a reversed copy of the samples (see reverse-audio.ts), so a reversed
   * clip has audio on every target — phone included — rather than silence.
   */
  /**
   * Rewind every media element to the start of what it should be showing.
   *
   * Called when playback wraps around. Distinct from drift correction because
   * the intent is different: the element is at its end and must go back to the
   * beginning, which is a full decode either way — but doing it explicitly means
   * the play loop's "am I waiting for a frame" state is set correctly, instead of
   * the wrap being mistaken for a normal catch-up and leaving the transport to
   * stall-buffer on the first frame of the loop.
   */
  private rewindElements() {
    for (const [mediaId, rec] of this.els) {
      const el = rec.el as Partial<AudioEl> & { currentTime?: number };
      if (!el || typeof el.currentTime !== "number" || el.currentTime <= 0.01) continue;
      // Go through seekEl so the in-flight latch and the "browser never fires
      // seeked" timeout are set. Assigning currentTime directly here left the
      // play loop believing nothing was seeking, so it counted the wrap as a
      // dropped frame and buffered on the loop's first frame.
      try {
        this.seekEl(rec, mediaId, 0);
      } catch {
        /* not seekable yet */
      }
    }
  }

  private syncElements(hard: boolean) {
    // Back-fill WebAudio routing for any element created before the
    // AudioContext existed (see routeEl) — single-pass audio, always.
    if (this.audioCtx) {
      for (const [id, rec] of this.els) {
        if (rec.videoBroken && rec.audioFallback) this.routeEl(rec, id, rec.audioFallback);
        else this.routeEl(rec, id);
      }
    }
    const spans = mainSpans(this.project);
    const t = this.t;
    // Warm the sources around the next cuts, not just the next one, and tell
    // each of them WHICH frame to hold ready. Loading a file is not enough: a
    // browser buffers where it likes and then has to seek when the playhead
    // arrives, which is the stall this whole path exists to avoid.
    const activeNow = new Set<string>();
    for (const s of sampleTimeline(this.project, t).main) activeNow.add(s.clip.mediaId);
    this.warmSet = new Set(
      warmTargets({
        activeMediaIds: [...activeNow],
        spans: spans.map((s) => ({ mediaId: s.clip.mediaId, start: s.start })),
        now: t,
      }),
    );
    for (const id of this.warmSet) {
      if (activeNow.has(id)) continue;
      this.requestVideoLoad(id);
      // Ask for the frame just inside that clip, so the decoder is holding the
      // right picture before the playhead gets there.
      const span = spans.find((s) => s.clip.mediaId === id && s.start > t);
      if (span) this.prerollVideoLoad(id, span.clip.in + 1 / 30);
    }
    const activeIds = new Set<string>();
    const sample = sampleTimeline(this.project, t);
    for (const s of sample.main) {
      activeIds.add(s.clip.mediaId);
      const rec = this.els.get(s.clip.mediaId);
      const el = this.audioEl(s.clip.mediaId);
      if (!el) continue;
      if (el instanceof HTMLVideoElement || rec?.videoBroken) {
        if (el instanceof HTMLVideoElement) this.requestVideoLoad(s.clip.mediaId);
        if (s.clip.freeze) {
          // held frame: hold this exact frame, silent
          const at = s.clip.in + 1 / 60;
          if (Math.abs(el.currentTime - at) > 0.02)
            this.seekEl(rec ?? this.ensureMediaRec(s.clip.mediaId), s.clip.mediaId, at);
          el.volume = 0;
          if (!el.paused) el.pause();
          continue;
        }
        const local = s.sourceTime;
        // Drift correction. The threshold widens while playing because a seek
        // costs a decode: correcting a 0.1 s drift every frame keeps the decoder
        // permanently busy, which is what made playback stutter with a second
        // video on screen. A quarter second is invisible; a stutter is not.
        //
        // WHICH KIND of seek matters more than the threshold. On a long clip on
        // a phone the decoder cannot hold real time, so this branch fires
        // repeatedly — and while a seek was in flight the transport froze for
        // the whole seek. That is the reported symptom: "preparing video shows
        // throughout and the video itself barely plays". A correction now runs
        // underneath the playing picture; only a gross slip (wrong part of the
        // clip) is allowed to stop the clock.
        const tolerance = hard ? 0.08 : this.playing ? 0.3 : 0.2;
        const decision = driftCorrection({
          drift: el.currentTime - local,
          tolerance,
          playing: this.playing,
          seekInFlight: !!rec?.seeking,
          nsSinceLastCorrection: rec?.lastDriftSeekAt
            ? systemClock.nowNs() - rec.lastDriftSeekAt
            : Number.POSITIVE_INFINITY,
          cooldownNs: DRIFT_SEEK_COOLDOWN_NS,
        });
        if (decision.seek)
          this.seekEl(
            rec ?? this.ensureMediaRec(s.clip.mediaId),
            s.clip.mediaId,
            local,
            decision.kind,
          );
        // reverse clips advance the element forward, so use the clock rate.
        // Guarded: assigning NaN to playbackRate is a silent no-op in every
        // browser, which leaves the element at the previous clip's rate —
        // "speed says 1x but it plays at 2x".
        {
          const rate = s.playbackRate;
          const safe = Number.isFinite(rate) && rate > 0 ? Math.min(16, rate) : 1;
          if (el.playbackRate !== safe) el.playbackRate = safe;
        }
        el.volume = Math.max(
          0,
          Math.min(1, s.gain * (this.mainTrackAudible() ? this.duckFactor(t) : 0)),
        );
        if (s.clip.reverse) {
          if (!el.paused) el.pause();
        } else if (this.playing && el.paused) {
          void el.play().catch(() => undefined);
        }
      } else if (!this.playing && !el.paused) {
        el.pause();
      }
    }
    // overlay audio clips
    for (const layer of sample.overlays) {
      const c = layer.clip;
      if (c.kind === "audio") {
        if (!c.mediaId) continue;
        if (t >= c.start && t < c.start + c.duration) {
          activeIds.add(c.mediaId);
          const el = this.audioEl(c.mediaId);
          if (!el) continue;
          const local = layer.sourceTime;
          const pitch = c.fx?.pitch ?? 0;
          const media = this.media.get(c.mediaId);
          const md = media?.duration ?? 0;
          const canPitch =
            pitch !== 0 && this.playing && !!media && md > 0 && md <= 120 && !!this.audioCtx;
          if (canPitch) {
            // duration-preserving pitch via AudioBufferSourceNode.detune —
            // the element itself goes silent while this is running
            el.volume = 0;
            if (!el.paused) el.pause();
            void this.startBufferSource(c, local);
          } else {
            this.stopBufSource(c.mediaId);
            const tol = hard ? 0.08 : this.playing ? 0.3 : 0.2;
            const orec = this.ensureMediaRec(c.mediaId);
            const odec = driftCorrection({
              drift: el.currentTime - local,
              tolerance: tol,
              playing: this.playing,
              seekInFlight: !!orec.seeking,
              nsSinceLastCorrection: orec.lastDriftSeekAt
                ? systemClock.nowNs() - orec.lastDriftSeekAt
                : Number.POSITIVE_INFINITY,
              cooldownNs: DRIFT_SEEK_COOLDOWN_NS,
            });
            if (odec.seek) this.seekEl(orec, c.mediaId, local, odec.kind);
            if (el.playbackRate !== 1) el.playbackRate = 1;
            el.volume = this.overlayAudioVolume(c, t) * this.duckFactor(t);
            if (this.playing && el.paused) void el.play().catch(() => undefined);
          }
        }
      } else if (c.kind === "video" && c.mediaId) {
        // picture sticker from a video: frame-synced, always silent
        //
        // If the SAME video is also on the main track, the main track owns the
        // single decoder element and this overlay must not seek it. Two owners
        // seeking one element every frame is why "preparing video" appeared
        // almost every time an overlay was added: neither seek ever completed.
        // The overlay still draws — the main track's element is showing that
        // same source, just at the main track's time.
        if (
          overlaySharesMainVideo({
            overlayMediaId: c.mediaId,
            mainMediaIds: this.project.main.map((m) => m.mediaId),
            overlayKind: c.kind,
          })
        )
          continue;
        if (t >= c.start && t < c.start + c.duration) {
          activeIds.add(c.mediaId);
          const el = this.audioEl(c.mediaId);
          if (el instanceof HTMLVideoElement) {
            this.requestVideoLoad(c.mediaId);
            let local = layer.sourceTime;
            if (c.loop) {
              const md = this.media.get(c.mediaId)?.duration ?? 0;
              if (md > 0.05) local %= md;
            }
            // A reversed overlay is frame-stepped: the element cannot run
            // backwards, so it is held still and re-seeked to the mirrored
            // source position every frame — the same technique the main track
            // uses. `local` comes from overlaySourceTime(), which already
            // mirrors it, so nothing else here changes.
            const tol = hard ? 0.08 : this.playing ? 0.3 : 0.2;
            const vrec = this.ensureMediaRec(c.mediaId);
            if (c.reverse) {
              // Frame-stepping IS the mechanism here, so the cooldown must not
              // throttle it — but it still must not stop the transport, or a
              // reversing overlay would freeze the whole preview the way the
              // main track used to.
              if (Math.abs(el.currentTime - local) > tol)
                this.seekEl(vrec, c.mediaId, local, "drift");
            } else {
              const vdec = driftCorrection({
                drift: el.currentTime - local,
                tolerance: tol,
                playing: this.playing,
                seekInFlight: !!vrec.seeking,
                nsSinceLastCorrection: vrec.lastDriftSeekAt
                  ? systemClock.nowNs() - vrec.lastDriftSeekAt
                  : Number.POSITIVE_INFINITY,
                cooldownNs: DRIFT_SEEK_COOLDOWN_NS,
              });
              if (vdec.seek) this.seekEl(vrec, c.mediaId, local, vdec.kind);
            }
            el.playbackRate = Math.max(0.05, Math.min(16, c.speed ?? 1));
            el.volume = 0;
            if (c.reverse) {
              if (!el.paused) el.pause();
            } else if (this.playing && el.paused) {
              void el.play().catch(() => undefined);
            }
          }
        }
      }
    }
    this.syncFx();
    // Pause everything that is neither on screen nor being prepared.
    //
    // The warm guard is the bug fix: the incoming clip is outside the active set
    // for the whole warm window, so this loop used to pause it on every frame —
    // ~90 pause() calls on a 3 s window. That fights the loader, and on a phone
    // it can stop the clip arriving at all, which showed up as "Preparing
    // video…" with no sound at every cut.
    for (const [id, rec] of this.els) {
      if (activeIds.has(id)) continue;
      const e = rec.el as Partial<AudioEl>;
      const mayPause = mayPauseElement({
        mediaId: id,
        activeMediaIds: activeIds,
        warmMediaIds: this.warmSet,
        paused: !!e?.paused,
      });
      if (mayPause && e && !e.paused) e.pause?.();
      const fallbackMayPause = mayPauseElement({
        mediaId: id,
        activeMediaIds: activeIds,
        warmMediaIds: this.warmSet,
        paused: !!rec.audioFallback?.paused,
      });
      if (fallbackMayPause && rec.audioFallback && !rec.audioFallback.paused)
        rec.audioFallback.pause();
    }
  }

  private activeAudioEls(): { el: AudioEl; clipReverse: boolean }[] {
    const out: { el: AudioEl; clipReverse: boolean }[] = [];
    const sample = sampleTimeline(this.project, this.t);
    for (const s of sample.main) {
      if (s.clip.freeze) continue;
      const rec = this.els.get(s.clip.mediaId);
      if (rec?.videoBroken && rec.el instanceof HTMLVideoElement) {
        rec.el.muted = true;
        if (!rec.el.paused) rec.el.pause();
      }
      const el = this.audioEl(s.clip.mediaId);
      if (el) out.push({ el, clipReverse: !!s.clip.reverse });
    }
    for (const { clip } of sample.overlays) {
      if ((clip.kind !== "audio" && clip.kind !== "video") || !clip.mediaId) continue;
      const el = this.audioEl(clip.mediaId);
      if (el) out.push({ el, clipReverse: clip.kind === "video" });
    }
    return out;
  }

  private effectiveVolume(clip: MainClip, t: number, s: { start: number; end: number }): number {
    // The transition crossfade maths lives in types.ts so it can be asserted
    // without a DOM (see mainClipGain). Here we only add the runtime factors.
    const hasPrevious = this.project.main[0]?.id !== clip.id;
    let v = mainClipGain(clip, s, this.nextMainSpan(s), t, hasPrevious);
    // A volume curve is a multiplier on top of the clip's own gain, so it
    // composes with fades, ducking and normalisation instead of replacing them.
    // `propValueAt` returns the clip's plain volume when it holds no curve.
    if (Number.isFinite(clip.volume) && clip.volume > 0) {
      v *= propValueAt(clip, "volume", t - s.start, s.end - s.start) / clip.volume;
    }
    v *= this.mainTrackAudible() ? this.duckFactor(t) : 0;
    // Not clamped to 1: a normalised clip needs gain above unity, and the export
    // path applies it, so clamping only the preview made the two disagree.
    return Math.max(0, v);
  }

  /** The span immediately after `s`, or null when `s` is the last one. */
  private nextMainSpan(s: { start: number; end: number }) {
    const spans = mainSpans(this.project);
    const i = spans.findIndex((x) => Math.abs(x.start - s.start) < 1e-6);
    return i >= 0 && i + 1 < spans.length ? spans[i + 1] : null;
  }
  private overlayAudioVolume(c: OverlayClip, t: number): number {
    const fadeIn = c.fadeIn ?? 0.15;
    const fadeOut = c.fadeOut ?? 0.15;
    const inT = t - c.start;
    const outT = c.start + c.duration - t;
    let v = c.volume ?? 1;
    // the same multiplier the main track uses, so a curve on an audio overlay
    // behaves identically to one on the main track
    const baseVol = c.volume ?? 1;
    if (Number.isFinite(baseVol) && baseVol > 0) {
      // divide by the BASE, not by the running value: `v *= curve / v` would
      // collapse to just the curve and throw the fades away
      v *= propValueAt(c, "volume", inT, c.duration) / baseVol;
    }
    if (fadeIn > 0) v *= clamp01(inT / fadeIn);
    if (fadeOut > 0) v *= clamp01(outT / fadeOut);
    v *= this.trackGain(this.overlayTrackOf(c.id));
    return Math.max(0, v);
  }

  /**
   * Track-level audio gain from mute/solo. Solo anywhere = every non-solo
   * track goes silent (CapCut behaviour). Applies to main-track sound and all
   * audio overlays, in preview and export alike.
   */
  private trackGain(trackId: string | null): number {
    const tracks = this.project.tracks;
    const anySolo = tracks.some((t) => t.solo);
    if (anySolo) {
      const tr = trackId ? tracks.find((t) => t.id === trackId) : null;
      if (!tr?.solo) return 0;
      return tr.muted ? 0 : 1;
    }
    const tr = trackId ? tracks.find((t) => t.id === trackId) : null;
    return tr?.muted ? 0 : 1;
  }

  /** Solo/mute for the main track (main sound is muted when any solo is on). */
  private mainTrackAudible(): boolean {
    return !this.project.tracks.some((t) => t.solo && t.clips.length > 0);
  }

  /**
   * Ducking: how much to pull music down while a `duck` clip is playing.
   *
   * Pure with respect to the project — it reads no live audio state — so the
   * offline scheduler can call it directly and get the same curve the preview
   * uses. It is deliberately *not* duplicated in the export path: music that
   * dips under a voiceover during editing must dip in the file too.
   */
  duckFactor(t: number): number {
    const amount = this.project.duckAmount ?? 0.7;
    if (amount <= 0) return 1;
    // a solo'd clip is the main event: nothing is allowed to quiet it
    let k = 1;
    for (const tr of this.project.tracks) {
      for (const c of tr.clips) {
        if (!c.duck || c.kind === "text") continue;
        // ramp the duck in/out over 250ms so it never clicks
        const inK = clamp01((t - c.start) / 0.25);
        const outK = clamp01((c.start + c.duration - t) / 0.25);
        const amt = Math.min(0.98, c.duck) * amount * Math.min(inK, outK);
        // isolated (solo'd) tracks are exempt from ducking
        if (this.project.tracks.some((x) => x.solo) && this.trackGain(tr.id) === 1) continue;
        k = Math.min(k, 1 - amt);
      }
    }
    return Math.max(0, k);
  }

  // ------------------------------------------------------------- audio graph

  private async ensureAudio() {
    if (this.audioCtx) {
      if (this.audioCtx.state === "suspended") {
        try {
          await this.audioCtx.resume();
        } catch {
          /* ignore */
        }
      }
      return;
    }
    try {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new Ctor();
      this.master = this.audioCtx.createGain();
      this.master.gain.value = this.project.masterGain ?? 1;
      this.master.connect(this.audioCtx.destination);
      this.exportDest = this.audioCtx.createMediaStreamDestination();
      this.master.connect(this.exportDest);
      for (const [id, rec] of this.els) {
        if (rec.el instanceof HTMLImageElement) continue;
        if (rec.sourceNode) continue;
        try {
          rec.sourceNode = this.audioCtx.createMediaElementSource(rec.el as AudioEl);
          rec.sourceNode.connect(this.ensureFx(id)!.in);
        } catch {
          /* element already routed elsewhere — ignore */
        }
      }
    } catch {
      this.audioCtx = null;
    }
  }

  // ------------------------------------------------------------- compositing

  bind(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const a = ASPECTS[this.project.aspect];
    canvas.width = a.w;
    canvas.height = a.h;
    this.ctx = canvas.getContext("2d");
    this.draw();
  }

  setAspect(aspect: Project["aspect"]) {
    this.project.aspect = aspect;
    this.bump();
    if (this.canvas) {
      const a = ASPECTS[aspect];
      this.canvas.width = a.w;
      this.canvas.height = a.h;
      this.draw();
    }
  }

  /**
   * Rotate the whole project between landscape and portrait.
   *
   * CapCut's version of this asks which direction to turn and then *flips the
   * picture*, not just the canvas: every main clip and every positioned overlay
   * gets mirrored across the diagonal, so a clip that was framed top-left in
   * landscape is still top-left after the turn. Rotating the canvas alone would
   * silently re-frame everything the user had placed.
   */
  rotateOrientation(dir: "cw" | "ccw" = "cw") {
    const a = ASPECTS[this.project.aspect];
    const landscape = a.w > a.h;
    const target: Project["aspect"] = landscape ? "9:16" : "16:9";
    const s = dir === "cw" ? 1 : -1;
    // x' = -s·y, y' = s·x — a quarter turn, mirrored correctly per direction
    const turn = (o: OverlayClip) => {
      const x = o.x ?? 0;
      const y = o.y ?? 0;
      o.x = -s * y;
      o.y = s * x;
      if (o.rot !== undefined) o.rot = (o.rot + 90 * s) % 360;
    };
    for (const tr of this.project.tracks) for (const c of tr.clips) if (c.kind !== "text") turn(c);
    this.project.aspect = target;
    this.bump();
    if (this.canvas) {
      const b = ASPECTS[target];
      this.canvas.width = b.w;
      this.canvas.height = b.h;
      this.draw();
    }
    return target;
  }

  /** Base animation values for a clip (used when a param has no keyframes). */
  animBase(clip: MainClip | OverlayClip): AnimValues {
    if ("kind" in clip && (clip.kind === "image" || clip.kind === "video")) {
      return {
        x: clip.x ?? 0,
        y: clip.y ?? 0,
        scale: clip.scale ?? 0.5,
        rotation: clip.rot ?? 0,
        opacity: 1,
      };
    }
    if ("kind" in clip && clip.kind === "text") {
      // free positioning: base x/y (drag on the preview, or the sliders),
      // pos grid stays the anchor point they offset from
      return { x: clip.x ?? 0, y: clip.y ?? 0, scale: 1, rotation: 0, opacity: 1 };
    }
    return { ...DEFAULT_ANIM };
  }

  /** Which track holds a given overlay clip? */
  overlayTrackOf(clipId: string): string | null {
    for (const tr of this.project.tracks) {
      if (tr.clips.some((c) => c.id === clipId)) return tr.id;
    }
    return null;
  }

  /**
   * Free placement of a text/image/video overlay (canvas fractions of the
   * half-width/height from center, as painted). Clamped so nothing can be
   * dragged further than 50% of the canvas away from center.
   */
  setOverlayFreePos(clipId: string, x: number, y: number) {
    const tr = this.project.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    const c = tr?.clips.find((c) => c.id === clipId);
    if (!c || (c.kind !== "text" && c.kind !== "image" && c.kind !== "video")) return;
    const cl = (v: number) => Math.max(-1.5, Math.min(1.5, v));
    c.x = cl(x);
    c.y = cl(y);
    this.bump();
    this.draw();
  }

  /**
   * Hit-test the overlays painted in the last draw(). x/y are canvas-space
   * pixels (i.e. in [0, canvas.width] × [0, canvas.height]). Returns the
   * topmost clip id under the point, or null.
   */
  pickOverlayAt(x: number, y: number): string | null {
    for (let i = this.overlayRects.length - 1; i >= 0; i--) {
      const r = this.overlayRects[i];
      if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) return r.clipId;
    }
    return null;
  }

  /** Remove every clip (main + all overlay tracks) that references a media id. */
  dropMediaRefs(mediaId: string): number {
    let n = 0;
    const before = this.project.main.length;
    this.project.main = this.project.main.filter((c) => c.mediaId !== mediaId);
    n += before - this.project.main.length;
    for (const tr of this.project.tracks) {
      const b = tr.clips.length;
      tr.clips = tr.clips.filter((c) => c.mediaId !== mediaId);
      n += b - tr.clips.length;
    }
    if (n) this.bump();
    return n;
  }

  /** Interpolated animation values at the playhead for a clip. */
  animAtPlayhead(clip: MainClip | OverlayClip, clipStart: number): AnimValues {
    const local = Math.max(0, Math.min(this.duration(), this.t) - clipStart);
    return animAt(clip.keyframes, this.animBase(clip), local);
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx || !this.canvas) return;
    const base = ASPECTS[this.project.aspect];
    // exportScale is the export multiplier (1 or 2). previewMaxSide caps the
    // LIVE preview buffer on weak devices (0 = no cap; cleared while exporting
    // so exports always render at full quality).
    const maxSide = Math.max(base.w, base.h);
    const cap = this.previewMaxSide > 0 ? Math.min(1, this.previewMaxSide / maxSide) : 1;
    const k = this.exportScale * cap;
    const W = Math.max(2, Math.round(base.w * k));
    const H = Math.max(2, Math.round(base.h * k));
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    const t = this.t;
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.filter = "none";
    ctx.globalCompositeOperation = "source-over";
    // canvas background (lets users put letterboxed footage on a color)
    ctx.fillStyle = this.project.background || "#000";
    ctx.fillRect(0, 0, W, H);

    // --- main track (with transitions) ---
    //
    // The decision of WHICH clips are visible at `t` and at what progress now
    // comes from the shared timeline resolver, not from transition-window maths
    // duplicated here. Preview, export and the node tests therefore agree by
    // construction.
    this.mainPaintedThisFrame = false;
    const comp = resolveComposition(this.project, t);
    const spans = mainSpans(this.project);
    if (comp.transition) {
      const from = comp.transition.from;
      const to = comp.transition.to;
      this.composeTransition(
        ctx,
        spans[from.index],
        spans[to.index],
        comp.transition.kind,
        comp.transition.progress,
        W,
        H,
        t,
      );
    } else {
      for (const layer of comp.main) {
        this.drawMainItem(ctx, spans[layer.index], layer.alpha, W, H, t);
      }
    }

    // --- the frame that would otherwise be black ---
    //
    // "editing and adding videos together … shows a mini black screen instead
    // of seamless". At a cut the incoming clip's decoder has not produced a
    // frame yet, so drawMainItem painted nothing and the background shows
    // through. On a phone that gap is several frames long, at every cut.
    //
    // Carrying the previous good frame is what makes a cut look like a cut
    // instead of a blink. It is BOUNDED (see shouldHoldLastFrame): holding for
    // ever after a delete, or while a seek sits unfinished, would freeze the
    // preview and look like a hang.
    if (!this.exporting) {
      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (this.mainPaintedThisFrame) {
        if (!this.lastGoodFrame) this.lastGoodFrame = document.createElement("canvas");
        const keep = this.lastGoodFrame;
        if (keep.width !== W || keep.height !== H) {
          keep.width = W;
          keep.height = H;
        }
        const kctx = keep.getContext("2d");
        if (kctx) {
          kctx.clearRect(0, 0, W, H);
          kctx.drawImage(this.canvas, 0, 0);
        }
        this.missingSince = null;
      } else {
        if (this.missingSince === null) this.missingSince = now;
        const heldMs = now - this.missingSince;
        if (
          this.lastGoodFrame &&
          this.lastGoodFrame.width === W &&
          this.lastGoodFrame.height === H &&
          shouldHoldLastFrame({ mainMissing: true, heldMs, limitMs: MISSING_FRAME_LIMIT_MS })
        ) {
          ctx.globalAlpha = 1;
          ctx.filter = "none";
          ctx.drawImage(this.lastGoodFrame, 0, 0);
        }
      }
    }

    // --- adjustment layers ---
    // Applied to everything underneath, which by this point is the main track
    // (and any adjustment band already drawn). They are pulled out of the
    // overlay loop because a band is not an overlay: it has no picture, and
    // drawing it as one would put it on top of the text it is meant to grade.
    for (const layer of comp.overlays) {
      if (layer.clip.kind !== "adjustment") continue;
      const tr = this.project.tracks.find((track) => track.id === layer.trackId);
      if (tr?.hidden) continue;
      this.paintAdjustmentBand(ctx, layer.clip, W, H, t);
    }

    // --- overlay tracks ---
    this.overlayRects.length = 0;
    for (const layer of comp.overlays) {
      const tr = this.project.tracks.find((track) => track.id === layer.trackId);
      if (tr?.hidden) continue;
      const c = layer.clip;
      const localT = layer.local;
      const rampIn = Math.min(1, localT / 0.4);
      const rampOut = Math.min(1, (c.start + c.duration - t) / 0.3);
      const fadeAlpha = c.anim === "none" ? 1 : rampIn * rampOut;
      const anim = animAt(c.keyframes, this.animBase(c), localT);
      // Per-property curves override their axis on OVERLAYS too. They were only
      // wired into the main-track path, so a curve drawn on a text or sticker
      // clip was stored, plotted by the graph, and then never applied — the
      // worst possible outcome, because the editor showed a curve that did
      // nothing.
      const animCurved = applyOverlayCurves(c, anim, localT);
      // an adjustment band is not drawn here; it was applied above
      if (c.kind === "adjustment") continue;
      if (c.kind === "text")
        this.drawText(
          ctx,
          c,
          W,
          H,
          fadeAlpha * clamp01(animCurved.opacity),
          localT,
          c.duration,
          animCurved,
        );
      if ((c.kind === "image" || c.kind === "video") && c.mediaId) {
        const rec = this.els.get(c.mediaId);
        if (!rec || !rec.url) continue;
        // GIF stickers: step through decoded frames at their native fps
        let src = rec.el as CanvasImageSource;
        if (rec.gif && rec.gif.frames.length > 0) {
          src = rec.gif.frames[Math.floor(localT * rec.gif.fps) % rec.gif.frames.length];
        }
        const sw = srcW(src);
        const sh = srcH(src);
        if (!sw || !sh) continue;
        const size = Math.max(1, animCurved.scale * W);
        const ar = sw / sh;
        const cx = W / 2 + animCurved.x * (W / 2);
        const cy = H / 2 + animCurved.y * (H / 2);
        this.overlayRects.push({
          clipId: c.id,
          x: cx - size / 2,
          y: cy - size / (2 * ar),
          w: size,
          h: size / ar,
        });
        const rot = (animCurved.rotation * Math.PI) / 180;
        const alpha = clamp01(fadeAlpha * animCurved.opacity);
        const blend: GlobalCompositeOperation | null =
          c.blend && c.blend !== "normal" ? (c.blend as GlobalCompositeOperation) : null;
        if (c.chroma && sw * sh > 4) {
          this.drawChroma(
            ctx,
            rec.el as HTMLVideoElement | HTMLImageElement,
            c,
            size,
            ar,
            alpha,
            cx,
            cy,
            rot,
            blend,
          );
        } else {
          ctx.save();
          ctx.globalAlpha = alpha;
          if (blend) ctx.globalCompositeOperation = blend;
          if (c.filter && c.filter !== "none") {
            ctx.filter = presetCss(c.filter) || "none";
          }
          ctx.translate(cx, cy);
          ctx.rotate(rot);
          if (c.flipX || c.flipY) ctx.scale(c.flipX ? -1 : 1, c.flipY ? -1 : 1);
          if (c.mask && c.mask !== "none") this.applyMask(ctx, c.mask, size, ar);
          const dw = size;
          const dh = size / ar;
          if (c.fit === "contain" || c.fit === "blur") {
            // letterbox inside the sticker box, optional blurred backdrop
            const k2 = Math.min(dw / sw, dh / sh);
            const iw = sw * k2;
            const ih = sh * k2;
            if (c.fit === "blur") {
              const s2 = Math.max(dw / sw, dh / sh) * 1.1;
              const bx = ctx.filter;
              ctx.filter = `${bx ? bx + " " : ""}blur(${Math.max(2, dh * 0.06).toFixed(1)}px)`;
              ctx.drawImage(src, (dw - sw * s2) / 2, (dh - sh * s2) / 2, sw * s2, sh * s2);
              ctx.filter = bx || "none";
            }
            ctx.drawImage(src, -iw / 2, -ih / 2, iw, ih);
          } else {
            ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
          }
          ctx.restore();
        }
      }
    }

    ctx.restore();
  }

  // ------------------------------------------------------------ main render

  /**
   * Composite an A→B transition at progress k (0..1). Handles crossfade,
   * dip-to-black/white, directional slides, wipes, a zoom punch and a blur
   * dissolve. Both clips render through the exact same path as normal playback
   * (filters, keyframes, LUTs, effects), so preview and export stay identical.
   */
  private composeTransition(
    ctx: CanvasRenderingContext2D,
    a: { clip: MainClip; start: number; end: number },
    b: { clip: MainClip; start: number; end: number },
    kind: TransitionKind,
    k: number,
    W: number,
    H: number,
    t: number,
  ) {
    const dip = isDipTo(kind);
    if (dip) {
      // previous clip fades to the dip colour, the new one fades in from it
      if (k < 0.5) {
        this.drawMainItem(ctx, a, 1 - 2 * k, W, H, t);
        ctx.save();
        ctx.globalAlpha = k * 2;
        ctx.globalCompositeOperation = "source-over";
        ctx.fillStyle = dip === "white" ? "#fff" : "#000";
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
      } else {
        ctx.save();
        ctx.fillStyle = dip === "white" ? "#fff" : "#000";
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
        this.drawMainItem(ctx, b, 2 * k - 1, W, H, t);
      }
      return;
    }

    if (kind === "crossfade") {
      this.drawMainItem(ctx, a, 1, W, H, t);
      this.drawMainItem(ctx, b, k, W, H, t);
      return;
    }

    if (kind === "blur") {
      // crossfade with a blur that peaks mid-transition (4K-safe: capped px)
      const blurPx = Math.sin(Math.PI * k) * Math.max(3, H * 0.012);
      this.drawMainItem(ctx, a, 1, W, H, t, blurPx);
      this.drawMainItem(ctx, b, k, W, H, t, blurPx);
      return;
    }

    if (kind === "zoom") {
      // outgoing clip pushes in while the incoming one pops out to full frame
      this.drawMainItem(ctx, a, 1, W, H, t, 0, 1 + 0.22 * k);
      this.drawMainItem(ctx, b, clamp01(k * 1.15), W, H, t, 0, 1.18 - 0.18 * k);
      return;
    }

    // ---------------------------------------------------------- trending set
    // Each of these is a distinct look, not a variant of the wipe code below:
    // a flash is a light event, a spin is a rotation, a glitch is a tear. They
    // are implemented as their own branches because falling through to the
    // wipe path would silently give the user a rectangle reveal under a name
    // that promised something else.

    if (kind === "flash") {
      // Beat-drop cut: the outgoing frame is already gone by the halfway point,
      // which is why it reads as a hit rather than a fade. The white peak is
      // narrow on purpose — a wide one looks like a mistake.
      const peak = Math.pow(Math.sin(Math.PI * k), 2);
      if (k < 0.5) this.drawMainItem(ctx, a, 1, W, H, t);
      else this.drawMainItem(ctx, b, 1, W, H, t);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = Math.min(1, peak * 1.15);
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      return;
    }

    if (kind === "spin") {
      // Both frames rotate through the cut. A is fully opaque underneath, so
      // the corner gaps that a rotation leaves are never visible.
      const ease = k * k * (3 - 2 * k);
      this.drawMainItem(ctx, a, 1, W, H, t);
      const rot = (1 - ease) * Math.PI * 0.5;
      const sc = 0.7 + 0.3 * ease;
      ctx.save();
      ctx.globalAlpha = clamp01(ease * 1.6);
      ctx.translate(W / 2, H / 2);
      ctx.rotate(rot);
      ctx.scale(sc, sc);
      ctx.translate(-W / 2, -H / 2);
      this.drawMainItem(ctx, b, 1, W, H, t);
      ctx.restore();
      return;
    }

    if (kind === "glitch") {
      // Digital tear. Deterministic on k so the preview and the export agree:
      // a random judder would make the exported cut differ from what was
      // approved on screen.
      this.drawMainItem(ctx, b, Math.min(1, k * 1.4), W, H, t);
      ctx.save();
      const bands = 9;
      const seed = Math.sin(k * 61.7) * 1000;
      for (let i = 0; i < bands; i++) {
        const f = (i / bands + (seed % 1) * 0.05) % 1;
        const bh = H / bands;
        const jitter = (Math.sin(seed + i * 2.3) * 0.5 + 0.5) * 0.5;
        if (jitter < 0.55) continue;
        // a slice of the OUTGOING frame, displaced sideways
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, f * H, W, bh);
        ctx.clip();
        const dx = Math.sin(seed * (i + 1)) * W * 0.08 * Math.sin(Math.PI * k);
        ctx.translate(dx, 0);
        this.drawMainItem(ctx, a, 0.9, W, H, t);
        ctx.restore();
      }
      // chromatic fringe: two thin offset colour washes that pulse with k
      const fringe = Math.sin(Math.PI * k);
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = 0.14 * fringe;
      ctx.fillStyle = "#ff0044";
      ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "#00e5ff";
      ctx.globalAlpha = 0.1 * fringe;
      ctx.fillRect(W * 0.012, 0, W, H);
      ctx.restore();
      return;
    }

    if (kind === "lightleak") {
      // Organic film burn: a warm radial edge travels across, over a plain
      // crossfade. The leak is additive so it brightens rather than tints.
      this.drawMainItem(ctx, a, 1 - k * 0.6, W, H, t);
      this.drawMainItem(ctx, b, k, W, H, t);
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const cx = W * (-0.25 + 1.5 * k);
      const r = Math.hypot(W, H) * (0.55 + 0.15 * Math.sin(Math.PI * k));
      const grad = ctx.createRadialGradient(cx, H * 0.5, r * 0.05, cx, H * 0.5, r);
      const a0 = Math.sin(Math.PI * k);
      grad.addColorStop(0, `rgba(255,214,140,${(0.55 * a0).toFixed(3)})`);
      grad.addColorStop(0.45, `rgba(255,120,60,${(0.28 * a0).toFixed(3)})`);
      grad.addColorStop(1, "rgba(120,20,0,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      return;
    }

    if (kind === "luma") {
      // Luma-keyed dissolve: a soft luminance band sweeps across and B comes
      // through it. B is rendered into a half-res buffer and masked with a
      // gradient, the same way the feathered wipe works — a resampled edge is
      // invisible behind a soft falloff, and the buffer keeps it phone-friendly.
      this.drawMainItem(ctx, a, 1, W, H, t);
      const scale = Math.min(1, 720 / Math.max(W, H));
      const bw = Math.max(2, Math.round(W * scale));
      const bh = Math.max(2, Math.round(H * scale));
      const buf = document.createElement("canvas");
      buf.width = bw;
      buf.height = bh;
      const bctx = buf.getContext("2d");
      if (!bctx) {
        this.drawMainItem(ctx, b, clamp01(k * 1.2), W, H, t);
        return;
      }
      bctx.scale(bw / W, bh / H);
      this.drawMainItem(bctx, b, 1, W, H, t);
      bctx.setTransform(1, 0, 0, 1, 0, 0);

      // The band travels left to right with a generous soft shoulder, which is
      // what makes it read as an exposure change rather than a hard wipe.
      const edge = -0.3 + 1.6 * clamp01(k);
      const shoulder = 0.35;
      bctx.globalCompositeOperation = "destination-in";
      const g = bctx.createLinearGradient(0, 0, bw, 0);
      const A0 = (v: number) => `rgba(0,0,0,${v})`;
      g.addColorStop(0, A0(clamp01(edge) > 0 ? 1 : 0));
      g.addColorStop(clamp01(edge), A0(clamp01(edge) > 0 ? 1 : 0));
      g.addColorStop(clamp01(edge + shoulder), A0(clamp01(edge + shoulder) >= 1 ? 0 : 1));
      g.addColorStop(1, A0(clamp01(edge + shoulder) >= 1 ? 0 : 1));
      bctx.fillStyle = g;
      bctx.fillRect(0, 0, bw, bh);
      bctx.globalCompositeOperation = "source-over";
      ctx.drawImage(buf, 0, 0, W, H);
      return;
    }

    if (kind === "zoomblur") {
      // Push in with blur, release. The blur peaks where the scale changes
      // fastest, so the motion reads as acceleration rather than a wobble.
      const blurPx = Math.sin(Math.PI * k) * Math.max(4, H * 0.022);
      this.drawMainItem(ctx, a, 1, W, H, t, blurPx * 0.6, 1 + 0.3 * k);
      this.drawMainItem(ctx, b, clamp01(k * 1.2), W, H, t, blurPx, 1.3 - 0.3 * k);
      return;
    }

    if (kind === "whipl" || kind === "whipr") {
      // Heavy lateral blur with a short travel: the fast cut between two shots
      // that feels like a camera whip. A is thrown out, B arrives, both smeared.
      const dir = kind === "whipl" ? -1 : 1;
      const blurPx = Math.sin(Math.PI * k) * Math.max(5, W * 0.03);
      const travel = W * 0.35 * k * dir;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.translate(travel, 0);
      this.drawMainItem(ctx, a, 1, W, H, t, blurPx);
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.translate(travel - W * 0.35 * dir, 0);
      this.drawMainItem(ctx, b, 1, W, H, t, blurPx);
      ctx.restore();
      return;
    }

    // --- geometric transitions: draw A, then mask B in ---
    const e = k; // linear is what an edit feels like; keep it frame-accurate
    const soft = wipeDir(kind);

    if (soft?.soft) {
      // Feathered wipe: B is masked by a linear gradient whose soft edge travels
      // across the frame. One extra offscreen buffer (at preview scale), so the
      // cost is comparable to the blur transition and stays phone-friendly.
      this.drawMainItem(ctx, a, 1, W, H, t);
      this.drawFeatheredWipe(ctx, b, W, H, t, soft.dir, e);
      return;
    }

    this.drawMainItem(ctx, a, 1, W, H, t);
    ctx.save();
    if (
      kind === "slideleft" ||
      kind === "slideright" ||
      kind === "slideup" ||
      kind === "slidedown"
    ) {
      let dx = 0;
      let dy = 0;
      if (kind === "slideleft") dx = W - W * e; // B comes from the right
      if (kind === "slideright") dx = -(W - W * e);
      if (kind === "slideup") dy = H - H * e;
      if (kind === "slidedown") dy = -(H - H * e);
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.translate(dx, dy);
      this.drawMainItem(ctx, b, 1, W, H, t);
    } else if (kind === "slide") {
      // Diagonal push: both frames travel along the ↘ axis, so the motion reads
      // as a single camera move rather than two panels sliding independently.
      const span = Math.hypot(W, H);
      const ux = W / span;
      const uy = H / span;
      const d = span * e;
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      ctx.translate(d * ux, d * uy);
      this.drawMainItem(ctx, a, 1, W, H, t);
      ctx.translate(-span * ux, -span * uy);
      this.drawMainItem(ctx, b, 1, W, H, t);
    } else if (soft) {
      // hard-edged wipes: rectangular reveal growing from the side
      const w = W * e;
      const h = H * e;
      ctx.beginPath();
      if (soft.dir === "left") ctx.rect(W - w, 0, w, H);
      else if (soft.dir === "right") ctx.rect(0, 0, w, H);
      else if (soft.dir === "up") ctx.rect(0, H - h, W, h);
      else ctx.rect(0, 0, W, h);
      ctx.clip();
      this.drawMainItem(ctx, b, 1, W, H, t);
      // a soft edge line sells the wipe
      ctx.restore();
      ctx.save();
      ctx.globalAlpha = 0.5 * Math.sin(Math.PI * k);
      ctx.fillStyle = "#fff";
      if (soft.dir === "left") ctx.fillRect(W - w - 1, 0, 2, H);
      else if (soft.dir === "right") ctx.fillRect(w - 1, 0, 2, H);
      else if (soft.dir === "up") ctx.fillRect(0, H - h - 1, W, 2);
      else ctx.fillRect(0, h - 1, W, 2);
    }
    ctx.restore();
  }

  /**
   * Feathered (gradient-masked) wipe.
   *
   * The incoming frame renders into an offscreen buffer at preview scale and is
   * composited back through a `destination-in` linear gradient, so the reveal
   * edge is soft instead of a hard line — CapCut's "soft wipe". The edge
   * travels from fully outside the near side to fully outside the far side, so
   * k = 0 shows none of B and k = 1 shows all of it (no half-faded sliver).
   */
  private drawFeatheredWipe(
    ctx: CanvasRenderingContext2D,
    b: { clip: MainClip; start: number; end: number },
    W: number,
    H: number,
    t: number,
    dir: "left" | "right" | "up" | "down",
    e: number,
  ) {
    // half-res buffer: a feathered edge hides the resampling completely
    const scale = Math.min(1, 720 / Math.max(W, H));
    const bw = Math.max(2, Math.round(W * scale));
    const bh = Math.max(2, Math.round(H * scale));
    const buf = document.createElement("canvas");
    buf.width = bw;
    buf.height = bh;
    const bctx = buf.getContext("2d");
    if (!bctx) return;
    bctx.scale(bw / W, bh / H);
    this.drawMainItem(bctx, b, 1, W, H, t);
    bctx.setTransform(1, 0, 0, 1, 0, 0);

    const vertical = dir === "up" || dir === "down";
    const span = vertical ? bh : bw;
    const feather = Math.max(1, span * 0.12);
    const k = clamp01(e);
    // "right"/"down" reveal from the low edge of the axis, "left"/"up" from the
    // high edge — so the travelling edge runs in the opposite direction there.
    const lowSide = dir === "right" || dir === "down";
    const edge = lowSide
      ? -feather + k * (span + feather * 2)
      : span + feather - k * (span + feather * 2);
    const t0 = clamp01((edge - feather) / span);
    const t1 = clamp01((edge + feather) / span);

    const g = vertical
      ? bctx.createLinearGradient(0, 0, 0, bh)
      : bctx.createLinearGradient(0, 0, bw, 0);
    const A = (v: number) => `rgba(0,0,0,${v})`;
    g.addColorStop(0, A(lowSide ? 1 : 0));
    g.addColorStop(t0, A(lowSide ? 1 : 0));
    g.addColorStop(t1, A(lowSide ? 0 : 1));
    g.addColorStop(1, A(lowSide ? 0 : 1));

    bctx.globalCompositeOperation = "destination-in";
    bctx.fillStyle = g;
    bctx.fillRect(0, 0, bw, bh);
    bctx.globalCompositeOperation = "source-over";

    ctx.save();
    ctx.drawImage(buf, 0, 0, W, H);
    ctx.restore();
  }

  private drawMainItem(
    ctx: CanvasRenderingContext2D,
    s: { clip: MainClip; start: number; end: number },
    alpha: number,
    W: number,
    H: number,
    t: number,
    blurPx = 0,
    scaleMul = 1,
  ) {
    const c = s.clip;
    const rec = this.els.get(c.mediaId);
    const localT = t - s.start;
    const anim = animAt(c.keyframes, DEFAULT_ANIM, localT);
    const a = clamp01(alpha * anim.opacity);
    if (!rec || !rec.url) {
      this.drawPlaceholder(ctx, W, H, c.mediaId, a);
      return;
    }
    const el = rec.el;
    if (el instanceof HTMLImageElement || el instanceof HTMLVideoElement) {
      const ready = el instanceof HTMLImageElement || (el.readyState >= 2 && el.videoWidth > 0);
      if (!ready) {
        // Never paint the filename card over live playback: a seek or a
        // dropped frame would flash text across the preview. Show it only
        // when we genuinely have nothing (no dimensions yet) or the clip is
        // known-broken, which is the case the card exists to explain.
        const hasFrame = el instanceof HTMLVideoElement && el.videoWidth > 0;
        if (rec.videoBroken || (!hasFrame && !this.playing)) {
          this.drawPlaceholder(ctx, W, H, c.mediaId, a, rec.videoBroken);
        }
        return;
      }
    } else {
      this.drawPlaceholder(ctx, W, H, c.mediaId, a, rec.videoBroken);
      return;
    }
    // From here on there is real picture for this clip; tell draw() so it does
    // not treat the frame as a gap and hold the previous one.
    this.mainPaintedThisFrame = true;
    const eff: EffectId = c.effect ?? "none";
    // a frozen frame has no motion: hold it still regardless of effect
    const ef = c.freeze
      ? { tx: 0, ty: 0, scale: 1, rot: 0 }
      : this.effectTransform(c, localT, W, H, mainClipDuration(c));

    ctx.save();
    // A property curve overrides its axis and nothing else — this is the point
    // of splitting them out of the keyframe snapshot, where one graph moved all
    // five values together.
    let propAlpha = a;
    if (c.propCurves?.opacity) {
      const v = propValueAt(c, "opacity", localT, mainClipDuration(c));
      propAlpha = a * clamp01(v);
    }
    ctx.globalAlpha = propAlpha;
    // Grade curves: buildFilterCss reads the clip's static adjust values, so a
    // curved brightness/contrast/saturation is passed through a shallow copy
    // rather than mutating the project (which must stay the source of truth for
    // undo and autosave).
    let filterSource = c;
    if (c.propCurves) {
      const dur = mainClipDuration(c);
      const graded = { ...c.adjust };
      let changed = false;
      for (const key of ["brightness", "contrast", "saturation"] as const) {
        if (c.propCurves[key]) {
          graded[key] = propValueAt(c, key, localT, dur);
          changed = true;
        }
      }
      if (changed) filterSource = { ...c, adjust: graded };
    }
    let filterCss = buildFilterCss(filterSource);
    if (eff === "blur-in") {
      const ramp = clamp01(localT / 0.45);
      const px = Math.round((1 - ramp) * H * 0.018 * 10) / 10;
      if (px > 0.05) filterCss = (filterCss + ` blur(${px}px)`).trim();
    }
    if (eff === "glow-up") {
      // OURS: the frame RESOLVES. It starts soft, flat and slightly desaturated
      // and settles into sharp and punchy over the first 0.9 s, with a light
      // streak crossing it (the streak itself is in the pixel pass below, so it
      // lands on the resolved picture rather than being blurred with it).
      // NOTHING is added to `ctx.filter` for this effect.
      //
      // Both halves of the reveal used to be CSS filters on the project-sized
      // frame, and a `ctx.filter` costs 24-29 ms at 1920 no matter what it does
      // (.diag/blur-cost.mjs) — so the effect measured 39 ms even past its
      // reveal, when all it was doing was `saturate(1.4)`. A permanent 24 ms tax
      // for a colour adjustment is absurd when the effect already runs its own
      // per-pixel pass.
      //
      // Both are now done where they are cheap: the saturation INSIDE the pixel
      // pass that runs anyway, and the soft focus as a downsampled reveal. Same
      // maths, same picture, no full-frame filter.
      void clamp01;
    }
    if (blurPx > 0.05) filterCss = (filterCss + ` blur(${blurPx.toFixed(2)}px)`).trim();
    ctx.filter = filterCss || "none";
    if (scaleMul !== 1) {
      ctx.translate(W / 2, H / 2);
      ctx.scale(scaleMul, scaleMul);
      ctx.translate(-W / 2, -H / 2);
    }
    let ax = anim.x;
    let ay = anim.y;
    let aScale = anim.scale;
    let aRot = anim.rotation;
    if (tracksActive(c.propCurves)) {
      const dur = mainClipDuration(c);
      if (c.propCurves?.x) ax = propValueAt(c, "x", localT, dur);
      if (c.propCurves?.y) ay = propValueAt(c, "y", localT, dur);
      if (c.propCurves?.scale) aScale = anim.scale * propValueAt(c, "scale", localT, dur);
      if (c.propCurves?.rotation) aRot = propValueAt(c, "rotation", localT, dur);
    }
    if (ax !== 0 || ay !== 0 || aScale !== 1 || aRot !== 0) {
      ctx.translate(W / 2 + ax * (W / 2), H / 2 + ay * (H / 2));
      ctx.rotate((aRot * Math.PI) / 180);
      ctx.scale(aScale, aScale);
      ctx.translate(-W / 2, -H / 2);
    }
    if (c.flipX || c.flipY) {
      ctx.translate(W / 2, H / 2);
      ctx.scale(c.flipX ? -1 : 1, c.flipY ? -1 : 1);
      ctx.translate(-W / 2, -H / 2);
    }
    if (ef.scale !== 1 || ef.rot !== 0 || ef.tx !== 0 || ef.ty !== 0) {
      ctx.translate(W / 2 + ef.tx, H / 2 + ef.ty);
      ctx.rotate(ef.rot);
      ctx.scale(ef.scale, ef.scale);
      ctx.translate(-W / 2, -H / 2);
    }

    const lut = c.lut ? this.lutCache.get(c.lut) : null;
    const glitching = eff === "glitch" && this.glitchWindow(localT);
    // Pixel-space grade (temperature / tint / vignette / sharpen / split-tone)
    // and LUTs need readback, so they render through the reduced offscreen pass.
    //
    // Brightness, contrast and saturation are NOT handled here — `gradePixels`
    // only reads temperature, tint, split-tone, sharpen and vignette. Those three
    // are applied by `ctx.filter` above, which is set *before* this branch and so
    // covers the graded path too. Verified with a real rasteriser
    // (scripts/pixel-render.mjs): a brightness curve reaches the pixels
    // identically whether or not a pixel grade is present.
    const needsGrade = this.gradeActive(c.adjust) || curvesActive(c.curves) || hslActive(c.hsl);
    if (lut || needsGrade) {
      this.drawMainGrade(ctx, el, W, H, c, lut ?? null);
    } else if (glitching || eff === "vhs") {
      // Dither has to reach here too: the desaturation in drawMainSliced is what
      // turns the frame into luminance before the 1-bit pass runs, and without
      // this branch a VIDEO clip skipped straight to drawImageFit and dithered
      // the full colour range — i.e. the effect did almost nothing on real
      // footage while working perfectly on a still. Found by pixel-render.
      this.drawMainSliced(ctx, el, W, H, glitching, localT);
    } else {
      this.drawImageFit(ctx, el, W, H, c.fit, c.frame);
    }

    if (eff === "pulse-color") {
      const pulse = 0.5 + 0.5 * Math.sin((localT / 0.7) * Math.PI * 2);
      ctx.save();
      ctx.globalCompositeOperation = "overlay";
      ctx.globalAlpha = a * 0.22 * pulse;
      ctx.fillStyle = "#ff5ea8";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }

    if (eff === "flash-in") {
      const k = 1 - clamp01(localT / 0.18);
      if (k > 0.01) {
        ctx.globalAlpha = a * k * 0.85;
        ctx.fillStyle = "#fff";
        ctx.fillRect(-W, -H, W * 3, H * 3);
        ctx.globalAlpha = a;
      }
    }
    // --- third wave: paint part of the effect ------------------------------
    // Motion blur is drawn as a stack of offset copies of the frame so far:
    // a smear along the direction of travel. It is done with drawImage of the
    // already-painted canvas rather than a filter because ctx.filter blur is
    // uniform in all directions and reads as "soft focus", not movement.
    if (eff === "glow") {
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = a * (0.28 + 0.06 * Math.sin(localT * 2.2));
      ctx.filter = `blur(${Math.max(3, H * 0.02).toFixed(1)}px) brightness(1.15)`;
      ctx.drawImage(el, 0, 0, W, H);
      ctx.restore();
    }
    if (eff === "chroma") {
      // RGB pulled apart at the edges, strongest at the frame border
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      const off = Math.max(1, W * 0.004);
      ctx.globalAlpha = a * 0.35;
      ctx.filter = "sepia(1) saturate(6) hue-rotate(-40deg)";
      ctx.drawImage(el, -off, 0, W, H);
      ctx.filter = "sepia(1) saturate(6) hue-rotate(160deg)";
      ctx.drawImage(el, off, 0, W, H);
      ctx.restore();
    }
    if (eff === "light-rays") {
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const flicker = 0.55 + 0.12 * Math.sin(localT * 1.3) + 0.06 * Math.sin(localT * 3.1);
      const gx = W * (0.15 + 0.1 * Math.sin(localT * 0.4));
      const grad = ctx.createLinearGradient(gx, 0, gx + W * 0.5, H);
      grad.addColorStop(0, `rgba(255,240,200,${(0.16 * flicker * a).toFixed(3)})`);
      grad.addColorStop(0.5, `rgba(255,220,160,${(0.07 * flicker * a).toFixed(3)})`);
      grad.addColorStop(1, "rgba(255,200,120,0)");
      ctx.fillStyle = grad;
      for (let i = 0; i < 4; i++) {
        const x = gx + i * W * 0.09;
        ctx.save();
        ctx.translate(x, 0);
        ctx.rotate(0.18 + i * 0.02);
        ctx.fillRect(0, -H, W * (0.05 + i * 0.012), H * 3);
        ctx.restore();
      }
      ctx.restore();
    }
    if (eff === "aura-pulse") {
      // OURS: a bloom that swells and collapses on a fixed tempo, with a colour
      // wash that moves with it. The bloom is built from the frame itself
      // (blurred and screened back on top) so it lights up wherever the picture
      // is already bright, instead of laying a flat tint over everything — that
      // flat-tint version already exists as Color pulse and reads as a filter.
      const beat = 1.15;
      const phase = localT / beat;
      const swell = Math.pow(0.5 + 0.5 * Math.sin(phase * Math.PI * 2), 1.6);
      const bank = this.neonColour(localT * 0.5);
      ctx.save();
      ctx.globalCompositeOperation = "screen";
      ctx.globalAlpha = a * (0.16 + swell * 0.78);
      ctx.filter = `blur(${Math.max(4, H * 0.035).toFixed(1)}px) saturate(1.5) brightness(1.12)`;
      ctx.drawImage(el, 0, 0, W, H);
      ctx.filter = "none";
      // The wash is radial so it reads as light coming off the subject.
      const g = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.62);
      g.addColorStop(
        0,
        `rgba(${bank[0]},${bank[1]},${bank[2]},${(0.16 + swell * 0.55).toFixed(3)})`,
      );
      g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.globalCompositeOperation = "overlay";
      ctx.globalAlpha = a;
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      ctx.globalAlpha = a;
    }
    if (eff === "motion-blur") {
      // smear the current frame along x. Trail length is fixed in pixels so the
      // look does not change with the export resolution.
      const trail = Math.max(2, Math.round(W * 0.02));
      ctx.save();
      ctx.globalAlpha = a * 0.22;
      for (let i = 1; i <= 3; i++) {
        ctx.globalAlpha = a * (0.2 / i);
        ctx.drawImage(el, -i * trail, 0, W, H);
        ctx.drawImage(el, i * trail, 0, W, H);
      }
      ctx.restore();
      ctx.globalAlpha = a;
    }

    // --- fourth wave: the picture itself, not its position ------------------
    //
    // Everything above this line moves pixels around. These rewrite them, which
    // is what makes them read as different effects instead of the same effect
    // at a different speed. Rendered on a reduced grid (see pixelPass) so a
    // phone can afford them during playback.
    if (eff === "dither") {
      // 1-bit output must be built from LUMINANCE. Without this the two ink
      // levels only ever appear at the extremes of the colour range, so on real
      // footage the effect looked like almost nothing happened while working
      // fine on a test still. Found by scripts/pixel-render.mjs.
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "saturation";
      ctx.fillStyle = "#808080";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      ctx.globalAlpha = a;
    }
    if (Engine.PIXEL_EFFECTS.has(eff)) {
      switch (eff) {
        case "neon-edge": {
          // Real edges only: the frame goes nearly black and every genuine
          // luminance edge lights up in the neon colour, twice at a small offset
          // so it reads as a tube rather than a hairline.
          const bank = this.neonColour(localT);
          this.pixelPass(W, H, a, 480, (p) => {
            // ONE gradient evaluation. This was `Math.max(p.edge(), p.edge())` —
            // the same call twice, which always returns the same value and
            // therefore did nothing except double the cost of the most expensive
            // operation in the pass. A real Sobel is 6 neighbour reads; doing it
            // twice per pixel was 12.
            const e = p.edge();
            const glow = e > 0.1 ? Math.min(1, (e - 0.1) * 3.2) : 0;
            const base = p.lum * 18;
            return [
              Math.min(255, base + bank[0] * glow),
              Math.min(255, base + bank[1] * glow),
              Math.min(255, base + bank[2] * glow),
              255,
            ];
          });
          break;
        }
        case "heat-haze": {
          // Rising shimmer: each row samples the frame slightly to the side, by
          // an amount that varies with height and time. Real resampling, so the
          // picture actually warps instead of merely brightening.
          const rows = 270;
          this.pixelPass(W, H, a, 560, (p) => {
            const shift = Math.sin(p.ny * rows * 0.32 + localT * 5.4) * 0.02 * (1 - p.ny * 0.5);
            const c = p.sample(Math.min(1, Math.max(0, p.nx + shift)), p.ny);
            // A little warm lift so it reads as hot air, not a glitch.
            return [
              Math.min(255, c[0] * 1.04 + 6),
              Math.min(255, c[1] * 1.01 + 3),
              Math.min(255, c[2] * 0.97),
              255,
            ];
          });
          break;
        }
        case "shockwave": {
          // A ring expanding from the centre: pixels INSIDE the ring are pulled
          // toward the centre and pixels outside are pushed away, so the frame
          // bulges. Brightened along the ring itself.
          const life = Math.min(1, localT / 0.9);
          const radius = 0.1 + life * 0.75;
          this.pixelPass(W, H, a, 640, (p) => {
            const dx = p.nx - 0.5;
            const dy = p.ny - 0.5;
            const d = Math.sqrt(dx * dx + dy * dy) * 2;
            const band = Math.exp(-Math.pow((d - radius) * 12, 2));
            const pull = (1 - Math.min(1, d / radius)) * 0.09 * (1 - life);
            const su = p.nx - dx * pull;
            const sv = p.ny - dy * pull;
            const c = p.sample(su, sv);
            const lift = band * 120;
            return [
              Math.min(255, c[0] + lift),
              Math.min(255, c[1] + lift * 0.9),
              Math.min(255, c[2] + lift * 0.8),
              255,
            ];
          });
          break;
        }
        case "ripple": {
          // Concentric ripples: the sample position is displaced radially by a
          // travelling sine, so colour actually flows outward.
          this.pixelPass(W, H, a, 560, (p) => {
            const dx = p.nx - 0.5;
            const dy = p.ny - 0.5;
            const d = Math.sqrt(dx * dx + dy * dy) * 2;
            // Displacement alone is invisible on flat footage and subtle on busy
            // footage, and a 2% radial shift measured as a no-op. Ripples also
            // have to be SEEN, so the crest of each wave lifts the light.
            const wave = Math.sin(d * 22 - localT * 7);
            const c = p.sample(
              Math.min(1, Math.max(0, p.nx + dx * wave * 0.05)),
              Math.min(1, Math.max(0, p.ny + dy * wave * 0.05)),
            );
            const crest = 1 + wave * 0.16;
            return [
              Math.min(255, c[0] * crest),
              Math.min(255, c[1] * crest),
              Math.min(255, c[2] * crest),
              255,
            ];
          });
          break;
        }
        case "glass": {
          // Shards out of alignment: each cell samples from its own displaced
          // origin, and the seams between cells catch a bright highlight.
          //
          // The displace/seam maths depends only on the CELL (a 5x4 grid), not on
          // the pixel, but it used to be evaluated for all ~150 000 pixels of the
          // pass — a Math.sin per pixel, which cost 37 ms a frame on its own. It
          // is now computed once for the 20 cells and looked up. Same picture,
          // measured 37 ms -> see .diag/fx-cost.mjs.
          const CELLS_X = 5;
          const CELLS_Y = 4;
          const cellOffX = new Float32Array(CELLS_X * CELLS_Y);
          const cellOffY = new Float32Array(CELLS_X * CELLS_Y);
          for (let cy = 0; cy < CELLS_Y; cy++) {
            for (let cx = 0; cx < CELLS_X; cx++) {
              const i = cy * CELLS_X + cx;
              const seed = ((cx * 73 + cy * 191) % 17) / 17;
              cellOffX[i] = (seed - 0.5) * 0.03 * (0.5 + 0.5 * Math.sin(localT * 1.4 + seed * 6));
              cellOffY[i] = (seed - 0.5) * 0.02;
            }
          }
          this.pixelPass(W, H, a, 520, (p) => {
            const cellX = Math.min(CELLS_X - 1, Math.floor(p.nx * CELLS_X));
            const cellY = Math.min(CELLS_Y - 1, Math.floor(p.ny * CELLS_Y));
            const cell = cellY * CELLS_X + cellX;
            const offX = cellOffX[cell];
            const offY = cellOffY[cell];
            const c = p.sample(
              Math.min(1, Math.max(0, p.nx + offX)),
              Math.min(1, Math.max(0, p.ny + offY)),
            );
            const seamX = Math.abs(((p.nx * CELLS_X) % 1) - 0.5);
            const seamY = Math.abs(((p.ny * CELLS_Y) % 1) - 0.5);
            const seam = Math.max(seamX, seamY) > 0.465 ? 1 : 0;
            return [
              Math.min(255, c[0] + seam * 42),
              Math.min(255, c[1] + seam * 48),
              Math.min(255, c[2] + seam * 62),
              255,
            ];
          });
          break;
        }
        case "dither": {
          // Ordered 4x4 Bayer dithering of the REAL luminance to 1-bit ink.
          this.pixelPass(W, H, a, 240, (p) => {
            const bx = p.x & 3;
            const by = p.y & 3;
            const threshold = (DITHER_BAYER[by * 4 + bx] + 0.5) / 16;
            return p.lum > threshold ? [236, 244, 255, 255] : [16, 20, 34, 255];
          });
          break;
        }
        case "halftone": {
          // Newspaper dots on a rotated grid; dot size follows real brightness.
          this.pixelPass(W, H, a, 420, (p) => {
            const px = (p.nx + p.ny * 0.42) * 62 + localT * 0.5;
            const py = (p.ny - p.nx * 0.18) * 62;
            const fx = px - Math.floor(px) - 0.5;
            const fy = py - Math.floor(py) - 0.5;
            const dist = Math.sqrt(fx * fx + fy * fy);
            const dot = dist < 0.14 + p.lum * 0.34;
            return dot ? [26, 24, 30, 255] : [246, 240, 226, 255];
          });
          break;
        }
        case "xray": {
          // Inverted luminance plus glowing real edges — a scanner plate.
          this.pixelPass(W, H, a, 560, (p) => {
            // Inversion dominates; the edge lift is a soft rim, not the subject.
            // The first version was edge-heavy, which made it read as another
            // line effect (and measured as one).
            const e = p.edge();
            const inv = 1 - p.lum;
            const edge = e > 0.22 ? (e - 0.22) * 150 : 0;
            return [
              Math.min(255, inv * 205 + edge * 0.5),
              Math.min(255, inv * 226 + edge * 0.8),
              Math.min(255, inv * 255 + edge),
              255,
            ];
          });
          break;
        }
        case "strobe": {
          // Hard on/off cut to a tempo — a square wave, not a sine. That is the
          // difference between this and Color pulse.
          const beat = 0.28;
          const on = localT % (beat * 2) < beat * 0.28;
          const k = on ? 0.12 : 1.06;
          this.pixelPass(W, H, a, 320, (p) => [
            Math.min(255, p.r * k),
            Math.min(255, p.g * k),
            Math.min(255, p.b * k),
            255,
          ]);
          break;
        }
        case "displace": {
          // Rows pushed sideways by a moving noise field: each horizontal band
          // samples its own offset, with a little colour fringe at the edge.
          this.pixelPass(W, H, a, 520, (p) => {
            const band = Math.floor(p.ny * 26);
            const n = Math.sin(band * 12.9898 + localT * 3.7) * 0.5 + 0.5;
            const shift = (n - 0.5) * 0.08;
            // One clamped read, not three: `sample` resolves the position once.
            const c = p.sample(Math.min(1, Math.max(0, p.nx + shift)), p.ny);
            const fringe = Math.abs(shift) * 220;
            return [Math.min(255, c[0] + fringe), c[1], Math.max(0, c[2] - fringe * 0.5), 255];
          });
          break;
        }
        case "mirror-world": {
          // The halves drift apart and the gap fills with a mirrored ghost of
          // the frame, sampled from the real picture.
          const sep = 0.015 + 0.035 * Math.abs(Math.sin(localT * 1.1));
          this.pixelPass(W, H, a, 520, (p) => {
            const gap = Math.abs(p.nx - 0.5);
            if (gap < sep) {
              const mirrorU = p.nx < 0.5 ? 0.5 - gap : 0.5 + gap;
              const c = p.sample(mirrorU, p.ny);
              const dim = 0.45 + (gap / Math.max(1e-3, sep)) * 0.3;
              return [c[0] * dim, c[1] * dim, c[2] * dim + 22, 255];
            }
            return [p.r, p.g, p.b, 255];
          });
          break;
        }
        case "color-freeze": {
          // The picture drains to one flat colour, then colour floods back. The
          // drain is total — this is not a tint, it removes the image.
          const drain = localT < 0.45 ? localT / 0.45 : Math.max(0, 1 - (localT - 0.45) / 0.7);
          const k = Math.min(1, Math.max(0, drain));
          const bank = this.neonColour(localT * 0.25);
          this.pixelPass(W, H, a, 400, (p) => {
            const flat = 0.3 + 0.3 * p.lum;
            return [
              Math.min(255, p.r * (1 - k) + bank[0] * flat * k),
              Math.min(255, p.g * (1 - k) + bank[1] * flat * k),
              Math.min(255, p.b * (1 - k) + bank[2] * flat * k),
              255,
            ];
          });
          break;
        }
        case "glow-up": {
          // OUR REVEAL: a light streak sweeps the frame and saturation climbs as
          // the soft-focus clears (the blur/saturation resolve is in ctx.filter,
          // above, so the streak lands on the resolved picture).
          const prog = Math.min(1, localT / 0.9);
          const streakX = -0.3 + prog * 1.6;
          // The frame starts flat and desaturated and settles punchy.
          //
          // The old code applied saturation TWICE: a CSS `saturate(0.55 + p*0.85)`
          // on the drawn frame, and then this pass's own `(1 + (1-p)*0.9)` on top.
          // The visible result was the product of the two, so the pass must now
          // carry the product itself — 0.55 flat at the start of the reveal,
          // 1.40*1.90 = 2.66 by the end. Measured against the old build
          // (.diag/glow-equiv.mjs): mean frame saturation 0.208 -> 1.000.
          // NOTE the clamp: the product reaches 2.66, whereas the old CSS
          // saturate() saturated at 1.0 — a filter cannot boost past full chroma.
          // Without `Math.min(1, ...)` the reveal ended up MORE saturated than the
          // old build (0.975 vs 1.000 against the same source), i.e. a different
          // look. Caught by comparing mean frame saturation, not by eye.
          const baseSat = Math.min(1.4, (0.55 + prog * 0.85) * (1 + (1 - prog) * 0.9));
          this.pixelPass(W, H, a, 560, (p) => {
            const d = Math.abs(p.nx - streakX);
            const streak = d < 0.12 ? (1 - d / 0.12) * (1 - prog) * 1.5 : 0;
            const sat = baseSat;
            const grey = p.lum * 255;
            return [
              Math.min(255, (p.r - grey) * sat + grey + streak * 210),
              Math.min(255, (p.g - grey) * sat + grey + streak * 235),
              Math.min(255, (p.b - grey) * sat + grey + streak * 255),
              255,
            ];
          });
          // The soft-focus half of the reveal, done where it is cheap.
          //
          // A `ctx.filter` blur is a full-frame filter pass at the project grid;
          // sampling a small downscale and scaling it back gives the same soft
          // picture for a fraction of the work, because the expensive part scales
          // with the number of pixels touched rather than with the blur radius.
          // This is exactly the trick `pixelPass` already uses, so it is the
          // established technique in this file rather than a new one.
          const soft = (1 - prog) * H * 0.02;
          if (soft > 0.05) this.softFocus(ctx, W, H, a, 192);
          break;
        }
        default:
          break;
      }
    }

    // The look's finish layer: tint, grain, vignette and any burnt-in caption.
    // Drawn after the picture and before the effect overlays, so the caption a
    // look carries sits under a flash rather than being erased by it.
    const finish = finishFor(c.filter);
    if (finish) paintFinish(ctx, finish, W, H, a);

    if (eff === "vhs") {
      ctx.globalAlpha = a * 0.5;
      const pat = this.vhsPatternLazy;
      if (pat) {
        try {
          ctx.globalCompositeOperation = "source-over";
          const p = ctx.createPattern(pat, "repeat");
          if (p) {
            ctx.globalAlpha = a * 0.35;
            ctx.fillStyle = p;
            ctx.fillRect(0, 0, W, H);
          }
        } catch {
          /* pattern failed */
        }
      }
      ctx.globalAlpha = a * (0.05 + 0.02 * Math.sin(localT * 30));
      ctx.fillStyle = "rgba(80,200,255,0.25)";
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = a;
    }
    ctx.restore();
  }

  /** Deterministic per-clip motion-effect transform (seeded by clip id). */
  private effectTransform(
    c: MainClip,
    localT: number,
    W: number,
    H: number,
    dur: number,
  ): { tx: number; ty: number; scale: number; rot: number } {
    const r = { tx: 0, ty: 0, scale: 1, rot: 0 };
    switch (c.effect ?? "none") {
      case "zoom-pulse":
        r.scale = 1.04 + 0.05 * Math.sin((localT / 0.6) * Math.PI * 2);
        break;
      case "heartbeat": {
        const t0 = localT % 0.95;
        const bump =
          Math.pow(Math.max(0, Math.sin((t0 / 0.32) * Math.PI)), 3) +
          0.55 * Math.pow(Math.max(0, Math.sin(((t0 - 0.18) / 0.3) * Math.PI)), 3);
        r.scale = 1 + 0.045 * bump;
        break;
      }
      case "shake": {
        const seed = hashId(c.id);
        const m = H * 0.006;
        r.tx = Math.sin(localT * 31 + seed) * m;
        r.ty = Math.cos(localT * 27 + seed * 2) * m;
        r.rot = Math.sin(localT * 19 + seed) * 0.008;
        break;
      }
      case "spin":
        r.rot = (localT / Math.max(0.001, dur)) * Math.PI * 2;
        break;
      case "zoom-out":
        r.scale = 1.16 - 0.16 * clamp01(localT / Math.max(0.6, dur * 0.6));
        break;
      case "pan-left":
        r.tx = -(W * 0.05) * clamp01(localT / Math.max(0.6, dur));
        r.scale = 1.08;
        break;
      case "pan-right":
        r.tx = W * 0.05 * clamp01(localT / Math.max(0.6, dur));
        r.scale = 1.08;
        break;
      case "tilt-up":
        r.ty = H * 0.045 * (1 - clamp01(localT / Math.max(0.6, dur)));
        r.scale = 1.06;
        break;
      case "kenburns": {
        const k = clamp01(localT / Math.max(0.001, dur));
        r.scale = 1.04 + 0.07 * k;
        r.tx = (k - 0.5) * W * 0.035;
        r.ty = (k - 0.5) * H * -0.02;
        break;
      }
      case "sway": {
        const seed = hashId(c.id);
        r.rot = Math.sin(localT * 1.6 + seed) * 0.012;
        r.tx = Math.sin(localT * 1.1 + seed) * W * 0.008;
        break;
      }
      case "float": {
        // gentle vertical hover, ~3 s period, deterministic per clip
        const seed = hashId(c.id);
        r.ty = Math.sin(localT * 2.1 + seed) * H * 0.012;
        r.tx = Math.cos(localT * 1.4 + seed) * W * 0.004;
        r.scale = 1.04;
        break;
      }
      case "jitter": {
        // high-frequency noise, no smooth sine: feels handheld/impactful
        const seed = hashId(c.id);
        const n = (a: number) =>
          Math.sin(localT * a + seed) * Math.sin(localT * (a * 0.37) + seed * 3);
        r.tx = n(47) * W * 0.007;
        r.ty = n(53) * H * 0.007;
        r.rot = n(41) * 0.004;
        break;
      }
      case "whip-left":
      case "whip-right": {
        // ease-in-out whip: fast through the middle, settled at both ends
        const k = clamp01(localT / Math.max(0.001, dur));
        const e2 = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        const dirSign = (c.effect ?? "") === "whip-left" ? -1 : 1;
        r.tx = dirSign * (1 - e2) * W * 0.5;
        r.scale = 1.18;
        break;
      }
      case "earthquake": {
        // low-frequency rumble with a burst-and-decay envelope
        const seed = hashId(c.id);
        const env = Math.exp(-((localT % 1.6) / 0.9));
        r.tx = Math.sin(localT * 63 + seed) * W * 0.012 * env;
        r.ty = Math.cos(localT * 57 + seed * 2) * H * 0.012 * env;
        r.rot = Math.sin(localT * 39 + seed) * 0.006 * env;
        break;
      }
      case "orbit": {
        // the frame circles the centre while staying upright
        const a2 = (localT / Math.max(0.001, dur)) * Math.PI * 2;
        r.tx = Math.sin(a2) * W * 0.035;
        r.ty = (1 - Math.cos(a2)) * H * 0.035;
        r.scale = 1.12;
        break;
      }
      // --- third wave: transform part of the effect --------------------
      // Each of these also has a paint step in drawMainItem; this half only
      // decides where the frame sits. Splitting them keeps the transform
      // function free of canvas work, which is what lets the audit test it.
      case "chroma":
        // a slow breathing zoom under the RGB split so the frame is not static
        r.scale = 1.01 + 0.01 * Math.sin(localT * 1.7);
        break;
      default:
        break;
    }
    return r;
  }

  /** Glitch bursts: ~70 ms window every ~500 ms, deterministic per clip. */
  /**
   * Which effects are built by rewriting pixels rather than moving them.
   *
   * The distinction is the whole point of the fourth wave. 30 of the original
   * 36 effects were scale/rotate/translate with different numbers, which is why
   * the catalogue read as "they all look similar". These rewrite the frame.
   */
  private static readonly PIXEL_EFFECTS = new Set<string>([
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
  ]);

  /**
   * Per-pixel effect pass.
   *
   * Works on a REDUCED copy of the frame, not the full grid. Two reasons: the
   * per-pixel loops are the most expensive thing in draw(), and on a phone a
   * full 1080p readback per frame during playback is a frame-rate disaster.
   * Downscaling to a long edge of `passSide` and scaling back up also gives the
   * dither/halftone family their characteristic chunky grain for free.
   *
   * The callback gets a REAL view of the frame, not a formula that stands in for
   * one: `sample(u,v)` reads an actual neighbour pixel and `edge(u,v)` is a real
   * luminance gradient over the actual buffer. The first version of this helper
   * synthesised both from sine waves, which produced a uniform noise field no
   * matter what the footage was — an effect that is wired up but does not look at
   * the picture is worse than no effect at all, and the screenshot showed it
   * immediately.
   */
  private pixelPass(
    W: number,
    H: number,
    alpha: number,
    passSide: number,
    fn: (px: PixelView) => [number, number, number, number],
  ): boolean {
    const src = this.canvas;
    if (!src) return false;
    const k = Math.min(1, passSide / Math.max(W, H));
    const pw = Math.max(8, Math.round(W * k));
    const ph = Math.max(8, Math.round(H * k));
    if (!this.fxCanvas) this.fxCanvas = document.createElement("canvas");
    const work = this.fxCanvas;
    work.width = pw;
    work.height = ph;
    const wctx = work.getContext("2d");
    const ctx = this.ctx;
    if (!wctx || !ctx) return false;
    wctx.clearRect(0, 0, pw, ph);
    wctx.drawImage(src, 0, 0, pw, ph);
    const img = wctx.getImageData(0, 0, pw, ph);
    const d = img.data;
    const at = (x: number, y: number) => {
      const cx = Math.min(pw - 1, Math.max(0, x | 0));
      const cy = Math.min(ph - 1, Math.max(0, y | 0));
      const i = (cy * pw + cx) * 4;
      return [d[i], d[i + 1], d[i + 2]] as [number, number, number];
    };
    // ---- luma, computed ONCE per pixel --------------------------------
    //
    // This pass used to recompute luminance on every neighbour read: `edge()`
    // called it six times, and `at()` allocated a fresh [r,g,b] array for each
    // call. On the 1920-wide preview grid that was hundreds of thousands of
    // small allocations per frame, and measurement (see .diag/fx-cost.mjs) put
    // the effect pass at 31-53 ms per frame on a 2.6 GHz CPU — i.e. OVER the
    // 33 ms budget for 30 fps on its own, before any video decoding.
    //
    // That is the reported symptom exactly: add an effect, and the preview can
    // no longer hold its own frame rate, so the clock outruns the decoder and
    // the stall badge comes back. It is our cost, not the device's. Grading is
    // applied to the frame after the fact; no amount of decoder work fixes it.
    //
    // A luma plane with a one-pixel border means each neighbour read is an
    // array index, and the border replicates the edge, so clamping behaves
    // exactly as it did when reads went through `at()`.
    //
    // The plane is also a correctness fix, not only a speed one. The old
    // accessor read pixel VALUES out of the buffer the loop writes into, so by
    // the time `edge()` ran, the neighbours to the left and above had already
    // been overwritten with output. Neon edge and xray were therefore rendering
    // their gradients from a half-processed frame — which is why their output
    // differs now, and why nothing else's does: they are the only two effects
    // that call `edge()`. Verified frame-for-frame against the old build with
    // .diag/fx-hash.mjs (45 of 47 frames identical, the 2 that differ being
    // exactly these).
    const bw = pw + 2;
    const bh = ph + 2;
    // Float64, not Float32: the previous code did this maths in doubles, and
    // a narrower array changes the last bits of the gradient — which the
    // pixel-comparison tests see as a one-level shift. Same speed, exact output.
    if (!this.fxLuma || this.fxLuma.length < bw * bh) this.fxLuma = new Float64Array(bw * bh);
    const luma = this.fxLuma;
    for (let y = 0; y < bh; y++) {
      const sy = Math.min(ph - 1, Math.max(0, y - 1));
      const row = sy * pw;
      const out = y * bw;
      for (let x = 0; x < bw; x++) {
        const sx = Math.min(pw - 1, Math.max(0, x - 1));
        const i = (row + sx) * 4;
        luma[out + x] = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
      }
    }
    const lumaAt = (x: number, y: number) => luma[(y + 1) * bw + (x + 1)];
    // ONE view object for the whole pass, and ONE closure per method.
    //
    // This used to build a `PixelView` — ten properties including four closures —
    // for every pixel, so a 480x270 pass allocated ~130 000 objects and ~650 000
    // functions per frame, and `edge()`'s closure captured the loop's `x`/`y`.
    // Isolated measurement (.diag/px-pass-cost.mjs) put the Sobel maths at 9.5 ms
    // for this grid while the effect measured 25 ms, i.e. more than half the cost
    // was the allocation, not the arithmetic.
    //
    // The fields are mutated per pixel instead. `edge()` reads `vx`/`vy` rather
    // than captured loop variables, because a closure created once cannot capture
    // a value that changes — that is precisely what made this hoistable.
    let vx = 0;
    let vy = 0;
    const view: PixelView = {
      r: 0,
      g: 0,
      b: 0,
      x: 0,
      y: 0,
      nx: 0,
      ny: 0,
      lum: 0,
      sample: (u, v) => at(u * (pw - 1), v * (ph - 1)),
      // Real Sobel-lite: horizontal + vertical luminance gradient.
      edge: () => {
        const gx =
          Math.abs(lumaAt(vx + 1, vy - 1) + 2 * lumaAt(vx + 1, vy) + lumaAt(vx + 1, vy + 1)) -
          Math.abs(lumaAt(vx - 1, vy - 1) + 2 * lumaAt(vx - 1, vy) + lumaAt(vx - 1, vy + 1));
        const gy =
          Math.abs(lumaAt(vx - 1, vy + 1) + 2 * lumaAt(vx, vy + 1) + lumaAt(vx + 1, vy + 1)) -
          Math.abs(lumaAt(vx - 1, vy - 1) + 2 * lumaAt(vx, vy - 1) + lumaAt(vx + 1, vy - 1));
        return Math.min(1, (Math.abs(gx) + Math.abs(gy)) * 0.5);
      },
    };
    // Divide, do not multiply by a reciprocal. `x * (1/n)` and `x / n` differ in
    // the last bits, and a sampling effect truncates the result when it picks a
    // pixel — so the reciprocal form moved actual output by one level in
    // heat-haze, shockwave and displace. Caught by .diag/fx-hash.mjs.
    const nxDiv = pw > 1 ? pw - 1 : 1;
    const nyDiv = ph > 1 ? ph - 1 : 1;
    const nxFlip = pw > 1;
    const nyFlip = ph > 1;
    for (let y = 0; y < ph; y++) {
      for (let x = 0; x < pw; x++) {
        const i = (y * pw + x) * 4;
        view.r = d[i];
        view.g = d[i + 1];
        view.b = d[i + 2];
        view.x = x;
        view.y = y;
        view.nx = nxFlip ? x / nxDiv : 0;
        view.ny = nyFlip ? y / nyDiv : 0;
        view.lum = luma[(y + 1) * bw + (x + 1)];
        vx = x;
        vy = y;
        const out = fn(view);
        d[i] = out[0];
        d[i + 1] = out[1];
        d[i + 2] = out[2];
        d[i + 3] = out[3];
      }
    }
    wctx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = alpha;
    // Nearest-neighbour on the way back up. Smoothing looks harmless and is not:
    // a 240-pixel dither blown to 1920 with interpolation averages the ink and
    // paper together until the effect is a flat grey wash — i.e. it renders,
    // animates and does nothing. The hard edges are also the look.
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(work, 0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
    ctx.restore();
    return true;
  }

  /**
   * A cheap soft-focus: blur by sampling a small copy and scaling it back up.
   *
   * Linear interpolation on the way up is the blur. The work scales with
   * `side` squared rather than with the project resolution, so this is the
   * difference between a 24-29 ms full-frame filter and a few milliseconds — and
   * for a soft-focus look the result is indistinguishable, because the picture is
   * meant to be soft.
   */
  private softFocus(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    alpha: number,
    side: number,
  ): boolean {
    const src = this.canvas;
    if (!src || side < 8) return false;
    const k = Math.min(1, side / Math.max(W, H));
    const sw = Math.max(8, Math.round(W * k));
    const sh = Math.max(8, Math.round(H * k));
    if (!this.fxCanvas) this.fxCanvas = document.createElement("canvas");
    const work = this.fxCanvas;
    work.width = sw;
    work.height = sh;
    const wctx = work.getContext("2d");
    if (!wctx) return false;
    wctx.imageSmoothingEnabled = true;
    wctx.clearRect(0, 0, sw, sh);
    wctx.drawImage(src, 0, 0, sw, sh);
    ctx.save();
    ctx.globalAlpha = alpha;
    // Smoothing ON here, unlike the pixel effects: interpolation IS the blur.
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(work, 0, 0, W, H);
    ctx.restore();
    return true;
  }

  /** Which colour the neon/colour-freeze effects are currently using. */
  private neonColour(t: number): [number, number, number] {
    const i = Math.floor(Math.abs(t) / 1.6) % NEON_BANK.length;
    return NEON_BANK[i];
  }

  private glitchWindow(localT: number): boolean {
    const seed = (hashId("g") + localT * 10) | 0;
    void seed;
    const p = localT % 0.5;
    return p < 0.07 || (p > 0.31 && p < 0.36);
  }

  /** Horizontal-slice draw (glitch bursts / VHS wobble) with cover geometry. */
  private drawMainSliced(
    ctx: CanvasRenderingContext2D,
    el: HTMLVideoElement | HTMLImageElement,
    W: number,
    H: number,
    hard: boolean,
    localT: number,
  ) {
    const sw = el instanceof HTMLVideoElement ? el.videoWidth : el.naturalWidth;
    const sh = el instanceof HTMLVideoElement ? el.videoHeight : el.naturalHeight;
    if (!sw || !sh) return;
    const seed = hashId(el instanceof HTMLVideoElement ? "v" : "i");
    const scale = Math.max(W / sw, H / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;
    const slices = hard ? 7 : 4;
    const amp = hard ? W * 0.03 : W * 0.004;
    for (let i = 0; i < slices; i++) {
      const sy = (dh / slices) * i;
      const shh = dh / slices + 1;
      const jitter = Math.sin(localT * (60 + i * 7) + seed * (i + 1)) * amp * (hard ? 1 : 0.4);
      ctx.drawImage(el, 0, (sy / dh) * sh, sw, (shh / dh) * sh, dx + jitter, dy + sy, dw, shh);
    }
  }

  /** LUT pass: render the clip to a reduced offscreen canvas, map, upscale. */
  private drawMainLut(
    ctx: CanvasRenderingContext2D,
    el: HTMLVideoElement | HTMLImageElement,
    W: number,
    H: number,
    lut: LutTable,
  ) {
    const s = Math.min(1, 1280 / Math.max(W, H));
    const W2 = Math.max(4, Math.round(W * s));
    const H2 = Math.max(4, Math.round(H * s));
    if (!this.lutOff) this.lutOff = document.createElement("canvas");
    if (this.lutOff.width !== W2 || this.lutOff.height !== H2) {
      this.lutOff.width = W2;
      this.lutOff.height = H2;
    }
    const octx = this.lutOff.getContext("2d", { willReadFrequently: true });
    if (!octx) {
      this.drawImageCover(ctx, el, W, H);
      return;
    }
    octx.filter = "none";
    octx.globalAlpha = 1;
    octx.drawImage(el, 0, 0, W2, H2);
    const img = octx.getImageData(0, 0, W2, H2);
    applyLut(lut, img.data);
    octx.putImageData(img, 0, 0);
    ctx.drawImage(this.lutOff, 0, 0, W, H);
  }

  /** Shape mask in the overlay's local (rotated/scaled) frame. */
  private applyMask(ctx: CanvasRenderingContext2D, mask: string, size: number, ar: number) {
    const w = size;
    const h = size / ar;
    ctx.beginPath();
    if (mask === "spotlight") {
      ctx.arc(0, 0, Math.min(w, h) * 0.5, 0, Math.PI * 2);
    } else if (mask === "bar") {
      ctx.rect(-w / 2, -h * 0.3, w, h * 0.6);
    } else if (mask === "line") {
      // half-plane: bottom half (rotate the overlay to aim it)
      ctx.rect(-w, 0, w * 2, h);
    } else {
      return;
    }
    ctx.clip();
  }

  private get vhsPatternLazy(): HTMLCanvasElement {
    if (!this.vhsPattern) {
      const c = document.createElement("canvas");
      c.width = 4;
      c.height = 4;
      const x = c.getContext("2d");
      if (x) {
        x.fillStyle = "rgba(0,0,0,0.28)";
        x.fillRect(0, 0, 4, 1);
      }
      this.vhsPattern = c;
    }
    return this.vhsPattern;
  }

  /**
   * Green-screen keying: the source is drawn to a reduced offscreen canvas and
   * pixels close to the sampled key color (corners of the source) get their
   * alpha cut, with a soft feather. Rendered small then upscaled to stay fast.
   */
  private drawChroma(
    ctx: CanvasRenderingContext2D,
    src: HTMLVideoElement | HTMLImageElement,
    c: OverlayClip,
    size: number,
    ar: number,
    alpha: number,
    cx: number,
    cy: number,
    rot: number,
    blend: GlobalCompositeOperation | null = null,
  ) {
    const maxW = 480;
    const s = Math.min(1, maxW / ar);
    const cw = Math.max(8, Math.round(size * s));
    const ch = Math.max(8, Math.round((size / ar) * s));
    let off = this.chromaCache.get(c.id);
    if (!off || off.width !== cw || off.height !== ch) {
      off = document.createElement("canvas");
      off.width = cw;
      off.height = ch;
      this.chromaCache.set(c.id, off);
    }
    const octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) return;
    octx.clearRect(0, 0, cw, ch);
    octx.drawImage(src, 0, 0, cw, ch);
    const img = octx.getImageData(0, 0, cw, ch);
    const d = img.data;
    let key = this.keyColorCache.get(c.id);
    if (!key) {
      // sample the corners + mid-edges as the key color
      const pts: [number, number][] = [
        [0, 0],
        [cw - 1, 0],
        [0, ch - 1],
        [cw - 1, ch - 1],
        [(cw / 2) | 0, 0],
        [(cw / 2) | 0, ch - 1],
      ];
      let r = 0;
      let g = 0;
      let b = 0;
      for (const [px, py] of pts) {
        const i = (py * cw + px) * 4;
        r += d[i];
        g += d[i + 1];
        b += d[i + 2];
      }
      key = [r / pts.length, g / pts.length, b / pts.length];
      this.keyColorCache.set(c.id, key);
    }
    const tol = Math.max(8, Math.min(255, c.chromaTol ?? 90));
    const tol2 = tol * tol * 3;
    const fea2 = tol * tol * 3 * 2.9;
    for (let i = 0; i < d.length; i += 4) {
      const dr = d[i] - key[0];
      const dg = d[i + 1] - key[1];
      const db = d[i + 2] - key[2];
      const dist2 = dr * dr + dg * dg + db * db;
      if (dist2 < tol2) d[i + 3] = 0;
      else if (dist2 < fea2) d[i + 3] = Math.round((d[i + 3] * (dist2 - tol2)) / (fea2 - tol2));
    }
    octx.putImageData(img, 0, 0);
    ctx.save();
    ctx.globalAlpha = alpha;
    if (blend) ctx.globalCompositeOperation = blend;
    ctx.translate(cx, cy);
    ctx.rotate(rot);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, -size / 2, -size / (2 * ar), size, size / ar);
    ctx.restore();
  }

  /** Does this adjust need a pixel pass (anything CSS filters can't do)? */
  private gradeActive(a: FilterAdjust): boolean {
    return (
      (a.temperature ?? 0) !== 0 ||
      (a.tint ?? 0) !== 0 ||
      (a.vignette ?? 0) > 0 ||
      (a.sharpen ?? 0) > 0 ||
      (a.splitTone ?? 0) > 0
    );
  }

  /**
   * Main-clip render with pixel grading and/or a LUT applied.
   *
   * The source is drawn (cover/contain/blur fit) to a reduced offscreen canvas
   * (≤1280px long side), graded with one pass over the pixels, then upscaled in
   * a single drawImage. That keeps 4K exports and phone previews affordable
   * while filters, motion and transitions stay exact.
   */
  private drawMainGrade(
    ctx: CanvasRenderingContext2D,
    el: HTMLVideoElement | HTMLImageElement,
    W: number,
    H: number,
    c: MainClip,
    lut: LutTable | null,
  ) {
    // The grade buffer is the single most expensive thing in the preview: a
    // readback plus a per-pixel pass, measured at ~10 ms for a temperature grade
    // and ~27 ms with vignette+sharpen on a fast laptop. On a phone that is
    // several times the whole frame budget, which is why playback stalled as
    // soon as a FILTER was applied.
    //
    // It used to hard-code 1280 regardless of the device, so a low-tier phone
    // (previewMaxSide 960) graded 78% more pixels than it ever displayed. It now
    // follows the same cap the rest of the preview uses — and exports, where
    // previewMaxSide is 0, still render at full quality.
    // Vignette and sharpen are the expensive half of the pass; a grade with
    // either of them previews at a reduced size on a capped device so the
    // transport keeps its frame budget. Exports are never reduced.
    const heavyGrade = !!c.adjust && ((c.adjust.vignette ?? 0) > 0 || (c.adjust.sharpen ?? 0) > 0);
    const scale = gradeScale(this.previewMaxSide, W, H, heavyGrade);
    const W2 = Math.max(4, Math.round(W * scale));
    const H2 = Math.max(4, Math.round(H * scale));
    if (!this.lutOff) this.lutOff = document.createElement("canvas");
    const off = this.lutOff;
    if (off.width !== W2 || off.height !== H2) {
      off.width = W2;
      off.height = H2;
    }
    const octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) {
      this.drawImageFit(ctx, el, W, H, c.fit, c.frame);
      return;
    }
    octx.filter = "none";
    octx.globalAlpha = 1;
    octx.clearRect(0, 0, W2, H2);
    this.paintFit(octx, el, W2, H2, c.fit, c.frame);
    const img = octx.getImageData(0, 0, W2, H2);
    this.gradePixels(img.data, W2, H2, c.adjust);
    if (lut) applyLut(lut, img.data);
    // Tone / RGB curves run last, in the same pass — after the LUT so a curve
    // shapes the *look* rather than being flattened by it.
    const curveLuts = buildCurveLuts(c.curves);
    if (curveLuts) applyCurveLuts(img.data, curveLuts);
    // HSL targets specific colours, so it runs last — after the overall grade
    // has moved the pixels to where the user actually sees them.
    if (hslActive(c.hsl)) applyHsl(img.data, c.hsl!);
    octx.putImageData(img, 0, 0);
    ctx.drawImage(off, 0, 0, W, H);
  }

  /**
   * Paint an adjustment band over everything drawn so far.
   *
   * Reads back the frame, applies the same `gradePixels` the per-clip path uses
   * (so a band and a hand-graded clip cannot drift apart), and puts it back.
   *
   * The readback is the cost, so it is skipped when the band has no effect —
   * an empty adjustment layer must not halve the frame rate just by existing.
   * It also runs at preview resolution while previewing, because a grade is
   * smooth: nobody can see that the multiply happened at 960px instead of 1920.
   */
  private paintAdjustmentBand(
    ctx: CanvasRenderingContext2D,
    band: OverlayClip,
    W: number,
    H: number,
    t: number,
  ) {
    const a = band.adjust;
    const look = band.filter ? LOOK_BY_ID.get(resolveLookId(band.filter)) : undefined;
    const hasGrade = a ? this.gradeActive(a) : false;
    const hasLook = !!(look && look.css);
    const hasFinish = !!(look && (look.tint || look.grain || look.vignette));
    if (!hasGrade && !hasLook && !hasFinish) return;

    // a band fades in and out so it can be eased across a scene change
    const rampIn = Math.min(1, (t - band.start) / 0.25);
    const rampOut = Math.min(1, (band.start + band.duration - t) / 0.25);
    const alpha = Math.max(0, Math.min(1, rampIn * rampOut));
    if (alpha <= 0.001) return;

    if (!this.adjustBuf) this.adjustBuf = document.createElement("canvas");
    const off = this.adjustBuf;
    // A band grades the whole frame, so it pays a full-frame readback plus a
    // per-pixel pass — the same cost as grading one clip, but it can stack on
    // top of a graded clip. Preview it no larger than 1280 on the long side,
    // and render it at whatever size is asked for when exporting: capping an
    // export here would ship a visibly soft band in a 1080p or 4K render.
    const scale = adjustmentScale(this.previewMaxSide, W, H);
    const W2 = Math.max(4, Math.round(W * scale));
    const H2 = Math.max(4, Math.round(H * scale));
    if (off.width !== W2 || off.height !== H2) {
      off.width = W2;
      off.height = H2;
    }
    const octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) return;

    octx.filter = "none";
    octx.globalAlpha = 1;
    octx.clearRect(0, 0, W2, H2);
    octx.drawImage(this.canvas!, 0, 0, W2, H2);
    if (hasGrade) {
      const img = octx.getImageData(0, 0, W2, H2);
      this.gradePixels(img.data, W2, H2, a!);
      octx.putImageData(img, 0, 0);
    }
    if (hasLook || hasFinish) {
      octx.save();
      if (look?.css) octx.filter = look.css;
      octx.globalAlpha = alpha;
      octx.drawImage(off, 0, 0);
      octx.restore();
      if (hasFinish) {
        const finish = finishFor(band.filter!);
        if (finish) paintFinish(octx, finish, W2, H2, alpha);
      }
      ctx.globalAlpha = alpha;
      ctx.drawImage(off, 0, 0, W, H);
      ctx.globalAlpha = 1;
      return;
    }
    // grade-only: blend the graded copy back over the original by `alpha`
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.drawImage(off, 0, 0, W, H);
    ctx.restore();
  }

  /**
   * One-pass colour grade over RGBA pixels:
   *  • temperature — warm/cool channel push
   *  • tint        — green↔magenta balance
   *  • splitTone   — teal shadows, orange highlights
   *  • sharpen     — 3×1 luma unsharp mask (cheap but effective)
   *  • vignette    — radial darkening that follows the canvas aspect
   */
  private gradePixels(d: Uint8ClampedArray, W: number, H: number, a: FilterAdjust) {
    const temp = (a.temperature ?? 0) / 100; // -1..1
    const tint = (a.tint ?? 0) / 100;
    const split = (a.splitTone ?? 0) / 100;
    const sharp = (a.sharpen ?? 0) / 100;
    const vig = (a.vignette ?? 0) / 100;

    if (temp !== 0 || tint !== 0 || split > 0) {
      const tr = temp * 26;
      const tb = -temp * 26;
      const tg = tint * 20;
      const split2 = split * 2;
      if (split > 0) {
        for (let i = 0; i < d.length; i += 4) {
          let r = d[i] + tr;
          let g = d[i + 1] + tg;
          let b = d[i + 2] + tb;
          // highlight lift (orange) / shadow push (teal), weighted by luma.
          // At most one of the two weights is ever non-zero, so only one branch
          // runs per pixel — Math.max here costs more than it is worth.
          const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
          const kHigh = l > 0.5 ? (l - 0.5) * split2 : 0;
          const kLow = l < 0.5 ? (0.5 - l) * split2 : 0;
          r += 26 * kHigh - 10 * kLow;
          g += 8 * kHigh + 12 * kLow;
          b += -18 * kHigh + 30 * kLow;
          d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
          d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
      } else {
        // temperature + tint only (a slight green lift is what "tint" does in
        // CapCut). No luma, so this loop stays branch-free.
        for (let i = 0; i < d.length; i += 4) {
          const r = d[i] + tr;
          const g = d[i + 1] + tg;
          const b = d[i + 2] + tb;
          d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
          d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
          d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
        }
      }
    }

    if (sharp > 0) {
      // Unsharp mask: out = src + amount * (src - blur3).
      //
      // The obvious version allocated a full copy of the buffer every frame and
      // looped the three channels separately, re-reading the four neighbours
      // per channel. Keeping the copy in a reusable scratch buffer and unrolling
      // the channels roughly halves this pass on a 720p buffer. The maths is
      // untouched, and the audit pins the result against the reference.
      const stride = W * 4;
      if (!this.sharpenBuf || this.sharpenBuf.length !== d.length) {
        this.sharpenBuf = new Uint8ClampedArray(d.length);
      }
      const centre = this.sharpenBuf;
      centre.set(d);
      const amt = 0.85 * sharp;
      for (let y = 1; y < H - 1; y++) {
        let i = y * stride + 4;
        for (let x = 1; x < W - 1; x++, i += 4) {
          const up = i - stride;
          const dn = i + stride;
          const vR = centre[i];
          const vG = centre[i + 1];
          const vB = centre[i + 2];
          const bR = (centre[i - 4] + centre[i + 4] + centre[up] + centre[dn]) * 0.25;
          const bG = (centre[i - 3] + centre[i + 5] + centre[up + 1] + centre[dn + 1]) * 0.25;
          const bB = (centre[i - 2] + centre[i + 6] + centre[up + 2] + centre[dn + 2]) * 0.25;
          d[i] = vR + (vR - bR) * amt;
          d[i + 1] = vG + (vG - bG) * amt;
          d[i + 2] = vB + (vB - bB) * amt;
        }
      }
    }

    if (vig > 0) {
      const cx = W / 2;
      const cy = H / 2;
      const maxD = Math.hypot(cx, cy);
      // The falloff depends only on the distance from the centre, and that
      // distance separates: dx² is constant along a row and dy² constant down a
      // column. Computing it that way removes two `Math.hypot` calls *per pixel*
      // (each involves a sqrt) and keeps the ramp in a small lookup table, which
      // took this pass from ~70 ms to single digits on a 720p buffer. The lookup
      // is the same formula sampled at 1/8 px, far finer than a visible step.
      //
      // The ramp is cached against `vig`, so it is built once per strength
      // instead of once per frame. `dx` is a linear function of x, so the inner
      // loop walks it with an addition.
      if (!this.vigRamp || this.vigRamp.amount !== vig) {
        const ramp = new Float32Array(1025);
        for (let k = 0; k <= 1024; k++) {
          const r = (k / 1024) * 1.6; // max possible normalised distance is < 1.42
          ramp[k] = r < 0.55 ? 1 : 1 - vig * 0.85 * Math.min(1, (r - 0.55) / 0.45) ** 1.4;
        }
        this.vigRamp = { amount: vig, ramp };
      }
      const RAMP = this.vigRamp.ramp;
      const scale = 1024 / 1.6;
      // dx² is constant per column and dy² constant per row, so r² is a single
      // addition and the only sqrt left is the ramp lookup. The clear centre is
      // r < 0.55, i.e. r² < 0.3025, and it covers a rectangle, so whole rows and
      // columns are dismissed with a comparison instead of a square root.
      let col2 = this.vigCols;
      if (!col2 || col2.length !== W) col2 = this.vigCols = new Float64Array(W);
      for (let x = 0; x < W; x++) {
        const dx = (x - cx) / maxD;
        col2[x] = dx * dx;
      }
      const CLEAR2 = 0.55 * 0.55;
      for (let y = 0; y < H; y++) {
        const dy = (y - cy) / maxD;
        const dy2 = dy * dy;
        const row = y * W;
        if (dy2 >= CLEAR2) {
          // nothing in this row can fall inside the clear centre
          let i = row * 4;
          for (let x = 0; x < W; x++, i += 4) {
            const k = RAMP[Math.min(1024, (Math.sqrt(col2[x] + dy2) * scale) | 0)];
            d[i] *= k;
            d[i + 1] *= k;
            d[i + 2] *= k;
          }
        } else {
          for (let x = 0; x < W; x++) {
            const r2 = col2[x] + dy2;
            if (r2 < CLEAR2) continue;
            const k = RAMP[Math.min(1024, (Math.sqrt(r2) * scale) | 0)];
            const i = (row + x) * 4;
            d[i] *= k;
            d[i + 1] *= k;
            d[i + 2] *= k;
          }
        }
      }
    }
  }

  /** Frame-fit modes: cover (crop) · contain (letterbox) · blur (blurred fill). */
  private drawImageFit(
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    W: number,
    H: number,
    fit: MainClip["fit"],
    frame?: FrameGeometry,
  ) {
    this.paintFit(ctx, src, W, H, fit, frame);
  }

  private paintFit(
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    W: number,
    H: number,
    fit: MainClip["fit"],
    frame?: FrameGeometry,
  ) {
    const sw = srcW(src);
    const sh = srcH(src);
    if (!sw || !sh) return;
    const mode = fit ?? "cover";
    const geo = frame && !isDefaultGeometry(frame) ? clampGeometry(frame) : null;

    if (geo && geo.rot !== 0) {
      // Rotation happens inside the clip's own save/restore so it cannot leak
      // into the next clip. The frame is over-covered slightly while rotated,
      // because a rotated rectangle does not fill its bounding box and the
      // corners would otherwise show black wedges.
      ctx.save();
      ctx.translate(W / 2, H / 2);
      ctx.rotate((geo.rot * Math.PI) / 180);
      const rad = Math.abs((geo.rot * Math.PI) / 180);
      const grow = Math.abs(Math.cos(rad)) + Math.abs(Math.sin(rad));
      ctx.scale(grow, grow);
      ctx.translate(-W / 2, -H / 2);
      this.paintFit(ctx, src, W, H, mode, { ...geo, rot: 0 });
      ctx.restore();
      return;
    }

    if (mode === "cover") {
      if (geo) {
        // crop: read a sub-rectangle of the source and stretch it to the frame.
        // The zoom that makes the crop FILL the frame is folded in here so a
        // 1:1 crop never letterboxes.
        const rect = coverSourceRect(sw, sh, W, H, geo);
        ctx.drawImage(src, rect.sx, rect.sy, rect.swp, rect.shp, 0, 0, W, H);
        return;
      }
      const scale = Math.max(W / sw, H / sh);
      const dw = sw * scale;
      const dh = sh * scale;
      ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
      return;
    }
    if (geo) {
      // contain / blur-fill honour the crop by masking to the cropped window
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, W, H);
      ctx.clip();
      const rect = coverSourceRect(sw, sh, W, H, geo);
      ctx.drawImage(src, rect.sx, rect.sy, rect.swp, rect.shp, 0, 0, W, H);
      ctx.restore();
      return;
    }
    const scale = Math.min(W / sw, H / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;
    if (mode === "blur") {
      // fill the frame with a heavily blurred cover copy, then the sharp fit
      ctx.save();
      ctx.filter = `blur(${Math.max(6, Math.round(Math.min(W, H) * 0.035))}px)`;
      const s2 = Math.max(W / sw, H / sh) * 1.12;
      ctx.drawImage(src, (W - sw * s2) / 2, (H - sh * s2) / 2, sw * s2, sh * s2);
      ctx.restore();
    }
    ctx.drawImage(src, dx, dy, dw, dh);
  }

  private drawImageCover(
    ctx: CanvasRenderingContext2D,
    src: CanvasImageSource,
    W: number,
    H: number,
  ) {
    let sw = 0;
    let sh = 0;
    if (src instanceof HTMLVideoElement) {
      sw = src.videoWidth;
      sh = src.videoHeight;
    } else if (src instanceof HTMLImageElement) {
      sw = src.naturalWidth;
      sh = src.naturalHeight;
    }
    if (!sw || !sh) return;
    const scale = Math.max(W / sw, H / sh);
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(src, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }

  private drawPlaceholder(
    ctx: CanvasRenderingContext2D,
    W: number,
    H: number,
    mediaId: string,
    alpha: number,
    broken?: boolean,
  ) {
    const m = this.media.get(mediaId);
    ctx.save();
    ctx.globalAlpha = alpha;
    // Exports must not bake placeholder text into the video — plain black.
    if (this.exporting) {
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      return;
    }
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, "#101625");
    g.addColorStop(1, "#1b1030");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.textAlign = "center";
    if (broken) {
      ctx.fillStyle = "rgba(255,196,88,0.95)";
      ctx.font = `600 ${Math.round(H * 0.024)}px system-ui, sans-serif`;
      ctx.fillText("⚠  video can't play on this device", W / 2, H / 2 - H * 0.05);
      ctx.fillStyle = "rgba(255,255,255,0.55)";
      ctx.font = `500 ${Math.round(H * 0.019)}px system-ui, sans-serif`;
      ctx.fillText("(codec not supported — often HEVC camera clips)", W / 2, H / 2 + H * 0.005);
      ctx.fillStyle = "rgba(125,255,210,0.85)";
      ctx.fillText("audio + captions still work", W / 2, H / 2 + H * 0.045);
      ctx.fillStyle = "rgba(255,255,255,0.4)";
      ctx.font = `500 ${Math.round(H * 0.016)}px system-ui, sans-serif`;
      ctx.fillText(m?.name ?? "", W / 2, H / 2 + H * 0.085);
    }
    ctx.restore();
  }

  /** Text is drawn centered on the anchor point after the anim transform. */
  private drawText(
    ctx: CanvasRenderingContext2D,
    c: OverlayClip,
    W: number,
    H: number,
    alpha: number,
    localT: number,
    dur: number,
    anim: AnimValues,
  ) {
    const rawText = c.text ?? "";
    if (!rawText) return;
    const text = c.upper ? rawText.toUpperCase() : rawText;
    const px = Math.max(4, (c.size ?? 64) * (H / 1080) * anim.scale);
    const weight = c.bold ? 700 : 500;
    const italic = c.italic ? "italic " : "";
    const anim2 = c.anim ?? "none";
    ctx.save();
    ctx.globalAlpha = alpha * clamp01(c.opacity ?? 1);

    // Ken Burns: slow zoom + pan across the clip
    let kbScale = 1;
    let kbX = 0;
    if (anim2 === "kenburns" && dur > 0.01) {
      const k = clamp01(localT / dur);
      kbScale = 1 + 0.09 * k;
      kbX = (k - 0.5) * W * 0.03;
    }
    // entrance offsets
    let yOff = 0;
    let xOff = 0;
    let popScale = 1;
    let riseAlpha = 1;
    let swingAngle = 0;
    let blurPx2 = 0;
    let flipScale = 1;
    let skewX = 0;
    let trackMul = 1;
    let wavePhase = 0;
    if (anim2 === "bounce") yOff = -px * 0.9 * (1 - easeOutBounce(clamp01(localT / 0.55)));
    if (anim2 === "slideup") yOff = (1 - clamp01(localT / 0.4)) * H * 0.03;
    if (anim2 === "slideleft") xOff = (1 - clamp01(localT / 0.4)) * W * 0.06;
    if (anim2 === "zoom-in") popScale = 0.72 + 0.28 * easeOutBounce(clamp01(localT / 0.5));
    if (anim2 === "rise") {
      const k = clamp01(localT / 0.55);
      yOff = (1 - k) * H * 0.06;
      riseAlpha = k;
    }
    if (anim2 === "wipe-in") riseAlpha = 1; // handled by the clip mask below
    // --- second wave entrances ---
    if (anim2 === "pop") popScale = 0.4 + 0.6 * easeOutBack(clamp01(localT / 0.42));
    if (anim2 === "drop-in") yOff = -H * 0.28 * (1 - easeOutBounce(clamp01(localT / 0.7)));
    if (anim2 === "swing") swingAngle = (1 - easeOutBack(clamp01(localT / 0.75))) * -0.9;
    if (anim2 === "blur-in") blurPx2 = (1 - clamp01(localT / 0.5)) * px * 0.55;
    if (anim2 === "flip") {
      // 3D-ish card flip faked by squashing the horizontal axis through zero:
      // 0 → edge-on, 0.5 → back to full width, as if the card turned over.
      const k = clamp01(localT / 0.5);
      flipScale = Math.max(0.02, Math.abs(Math.cos(k * Math.PI)));
    }
    if (anim2 === "skew-in") skewX = (1 - clamp01(localT / 0.5)) * 0.55;
    if (anim2 === "tracking-in") {
      // letter-spacing collapses into place — the classic "wide to tight" title
      const k = easeOutCubic(clamp01(localT / 0.8));
      trackMul = 6 + (1 - 6) * k;
      riseAlpha = clamp01(localT / 0.25);
    }
    if (anim2 === "wave") wavePhase = localT * 3.4;

    // Resolve through the project so an IMPORTED font actually renders. Before
    // this, `fontCss` only knew the built-in stacks and an imported family
    // silently fell back to the default — the label said one thing, the pixels
    // said another.
    ctx.font = `${italic}${weight} ${Math.round(px)}px ${fontCss(c.font, this.project.fonts)}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const tracking = ((c.tracking ?? 0) * trackMul * px) / 100;

    ctx.globalAlpha = alpha * clamp01(c.opacity ?? 1) * riseAlpha;

    if (anim2 === "karaoke" && (c.words?.length ?? 0) > 0) {
      this.drawTextKaraoke(ctx, c, W, H, px, localT);
      ctx.restore();
      return;
    }

    // typewriter reveal (across newlines)
    let reveal = Infinity;
    if (anim2 === "typewriter") reveal = Math.floor(Math.max(0, localT - 0.05) / 0.05) + 1;
    const rawLines = text.split("\n");
    let prefix = 0;
    const lines = rawLines.map((l) => {
      const n = Math.max(0, Math.min(l.length, reveal - prefix));
      prefix += l.length + 1;
      return l.slice(0, n);
    });
    const totalChars = text.length;
    const doneTyping = reveal >= totalChars;
    const lineH = px * (c.leading ?? 1.18);
    // letter tracking widens every line by (chars-1)*tracking
    const measure = (l: string) => ctx.measureText(l).width + Math.max(0, l.length - 1) * tracking;
    const maxW = Math.max(...lines.map((l) => measure(l)), 0);
    const rawMaxW = Math.max(...rawLines.map((l) => measure(l)), 0);
    const totalH = lines.length * lineH;
    const pos: TextPos = c.pos ?? "mc";
    const mx = W * 0.08;
    const my = H * 0.08;
    let x = W / 2;
    let y = H / 2;
    const col = pos[1] as "l" | "c" | "r";
    const widest = Math.max(maxW, rawMaxW);
    if (col === "l") x = mx + widest / 2 + px * 0.4;
    if (col === "r") x = W - mx - widest / 2 - px * 0.4;
    const row = pos[0] as "t" | "m" | "b";
    if (row === "t") y = my + totalH / 2;
    if (row === "b") y = H - my - totalH / 2;
    const xC = x + anim.x * (W / 2) + kbX + xOff;
    const yC = y + anim.y * (H / 2) + yOff;
    this.overlayRects.push({
      clipId: c.id,
      x: xC - widest / 2 - px * 0.4,
      y: yC - totalH / 2 - px * 0.28,
      w: widest + px * 0.8,
      h: totalH + px * 0.56,
    });
    ctx.translate(xC, yC);
    const rot = anim.rotation + (swingAngle * 180) / Math.PI;
    if (rot !== 0) ctx.rotate((rot * Math.PI) / 180);
    if (skewX !== 0) ctx.transform(1, 0, skewX, 1, 0, 0);
    const sc = kbScale * popScale;
    if (sc !== 1) ctx.scale(sc, sc);
    if (flipScale !== 1) ctx.scale(flipScale, 1);
    if (blurPx2 > 0.05) ctx.filter = `blur(${blurPx2.toFixed(2)}px)`;
    if (c.bg && (anim2 !== "typewriter" || doneTyping)) {
      ctx.fillStyle = c.bg;
      const padX = px * 0.5;
      const padY = px * 0.28;
      const bw = widest + padX * 2;
      const bh = totalH + padY * 2;
      const radius = c.radius != null ? (c.radius * px) / 100 : Math.min(bh / 2, px * 0.4);
      roundRectPath(ctx, -bw / 2, -bh / 2, bw, bh, Math.max(0, Math.min(bh / 2, radius)));
      ctx.fill();
    }
    const color = c.color ?? "#ffffff";
    // Draw one line with optional letter-tracking, outline and underline.
    // Horizontal alignment. Left/right align every line to a common edge of the
    // block, which is the whole point: centred lines are what "center" means,
    // and until now it was the ONLY thing any setting did — the align buttons
    // stored a value the renderer never read.
    const align = c.align ?? "center";
    const alignOffset = (l: string) => {
      const w = measure(l);
      if (align === "left") return -widest / 2;
      if (align === "right") return widest / 2 - w;
      return -w / 2;
    };
    const drawLine = (l: string, yy: number) => {
      const startX = alignOffset(l);
      if (tracking > 0.01 || anim2 === "wave") {
        // manual glyph advance keeps tracking exact on every device, and gives
        // "wave" a per-letter origin to bob around.
        let cx = startX;
        let gi = 0;
        for (const ch of l) {
          const gw = ctx.measureText(ch).width;
          const bob = anim2 === "wave" ? Math.sin(wavePhase + gi * 0.55) * px * 0.16 : 0;
          const tilt = anim2 === "wave" ? Math.sin(wavePhase + gi * 0.55) * 0.09 : 0;
          if (bob !== 0 || tilt !== 0) {
            ctx.save();
            ctx.translate(cx + gw / 2, yy + bob);
            ctx.rotate(tilt);
            ctx.fillText(ch, 0, 0);
            if (c.stroke && c.stroke > 0) ctx.strokeText(ch, 0, 0);
            ctx.restore();
          } else {
            ctx.fillText(ch, cx + gw / 2, yy);
            if (c.stroke && c.stroke > 0) ctx.strokeText(ch, cx + gw / 2, yy);
          }
          cx += gw + tracking;
          gi++;
        }
      } else {
        // NOTE: the canvas is in "center" text mode for the rest of this
        // function, so a line has to be drawn at the CENTRE of where it belongs,
        // not at its left edge. Drawing at 0 was why every align setting looked
        // identical: fillText centred the string on the origin either way.
        const cxLine = alignOffset(l) + measure(l) / 2;
        ctx.fillText(l, cxLine, yy);
        if (c.stroke && c.stroke > 0) ctx.strokeText(l, cxLine, yy);
      }
      if (c.underline) {
        const w = measure(l);
        const uy = yy + px * 0.58;
        ctx.save();
        ctx.shadowBlur = 0;
        ctx.globalAlpha = ctx.globalAlpha * 0.95;
        // the underline sits under the LINE, so it follows the line's edge
        ctx.fillRect(alignOffset(l), uy, w, Math.max(1.5, px * 0.06));
        ctx.restore();
      }
    };
    const strokeW = c.stroke && c.stroke > 0 ? (c.stroke * px) / 100 : 0;
    if (strokeW > 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.strokeStyle = c.strokeColor || "rgba(0,0,0,0.85)";
      ctx.lineWidth = strokeW;
    }
    const shadowStrength = c.shadow ?? 0.55;
    if (anim2 === "neon") {
      ctx.shadowColor = color;
      ctx.shadowBlur = px * (0.3 + 0.14 * Math.sin(localT * 5));
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = color;
      lines.forEach((l, i) => {
        const yy = -totalH / 2 + lineH / 2 + i * lineH;
        drawLine(l, yy);
        drawLine(l, yy); // second pass for glow intensity
      });
    } else {
      ctx.fillStyle = color;
      if (shadowStrength > 0.02) {
        ctx.shadowColor = `rgba(0,0,0,${Math.min(1, 0.75 * shadowStrength)})`;
        ctx.shadowBlur = px * 0.12 * shadowStrength * (1 / 0.55);
        ctx.shadowOffsetY = px * 0.04 * (shadowStrength / 0.55);
      } else {
        ctx.shadowColor = "transparent";
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;
      }
      lines.forEach((l, i) => {
        drawLine(l, -totalH / 2 + lineH / 2 + i * lineH);
      });
      // typewriter caret
      if (anim2 === "typewriter" && !doneTyping && localT < dur - 0.1) {
        let count = 0;
        let caretLine = 0;
        let caretX = 0;
        for (let i = 0; i < lines.length; i++) {
          if (reveal <= count) break;
          caretLine = i;
          caretX = ctx.measureText(lines[i]).width / 2;
          count += lines[i].length + 1;
        }
        const blink = Math.floor(localT * 3) % 2 === 0;
        if (blink) {
          ctx.fillStyle = color;
          ctx.shadowBlur = 0;
          ctx.fillRect(
            caretX + 2,
            -totalH / 2 + lineH / 2 + caretLine * lineH - px * 0.4,
            px * 0.12,
            px * 0.8,
          );
        }
      }
    }
    ctx.restore();
  }

  /** Karaoke: per-word highlight using c.words timing (clip-local seconds). */
  private drawTextKaraoke(
    ctx: CanvasRenderingContext2D,
    c: OverlayClip,
    W: number,
    H: number,
    px: number,
    localT: number,
  ) {
    const words = (c.words ?? []).map((w) => ({
      t: w.t,
      w: w.text,
      ws: ctx.measureText(w.text).width,
    }));
    const gap = px * 0.32;
    const maxLineW = W * 0.84;
    type Line = { items: { t: number; w: string; ws: number }[]; width: number };
    const lines: Line[] = [];
    let cur: Line = { items: [], width: 0 };
    for (const it of words) {
      const add = it.ws + (cur.items.length ? gap : 0);
      if (cur.items.length && cur.width + add > maxLineW) {
        lines.push(cur);
        cur = { items: [], width: 0 };
      }
      cur.items.push(it);
      cur.width += add;
    }
    if (cur.items.length) lines.push(cur);
    const lineH = px * 1.4;
    const totalW = Math.max(...lines.map((l) => l.width), 0);
    const totalH = lines.length * lineH;
    const pos: TextPos = c.pos ?? "bc";
    let x = W / 2;
    let y = H / 2;
    const mx = W * 0.08;
    const my = H * 0.08;
    const col = pos[1] as "l" | "c" | "r";
    if (col === "l") x = mx + totalW / 2 + px * 0.3;
    if (col === "r") x = W - mx - totalW / 2 - px * 0.3;
    const row = pos[0] as "t" | "m" | "b";
    if (row === "t") y = my + totalH / 2;
    if (row === "b") y = H - my - totalH / 2;
    // free placement (drag on the preview / X-Y sliders) offsets the pos anchor
    x += (c.x ?? 0) * (W / 2);
    y += (c.y ?? 0) * (H / 2);
    this.overlayRects.push({
      clipId: c.id,
      x: x - totalW / 2 - px * 0.4,
      y: y - totalH / 2 - px * 0.18,
      w: totalW + px * 0.8,
      h: totalH + px * 0.36,
    });
    ctx.translate(x, y);
    // background plate
    ctx.fillStyle = c.bg || "rgba(0,0,0,0.35)";
    roundRectPath(
      ctx,
      -totalW / 2 - px * 0.4,
      -totalH / 2 - px * 0.18,
      totalW + px * 0.8,
      totalH + px * 0.36,
      px * 0.3,
    );
    ctx.fill();
    // words
    let activeIndex = -1;
    for (let li = 0; li < lines.length; li++) {
      const line = lines[li];
      let cx = -line.width / 2;
      for (let wi = 0; wi < line.items.length; wi++) {
        const it = line.items[wi];
        const on = localT >= it.t;
        if (on) activeIndex = li * 1000 + wi;
        ctx.fillStyle = on ? (c.color ?? "#ffffff") : "rgba(255,255,255,0.38)";
        ctx.shadowColor = on ? "rgba(0,0,0,0.6)" : "transparent";
        ctx.shadowBlur = on ? px * 0.1 : 0;
        ctx.fillText(it.w, cx + it.ws / 2, -totalH / 2 + lineH / 2 + li * lineH);
        cx += it.ws + gap;
      }
    }
    // underline the active word
    if (activeIndex >= 0) {
      const li = Math.floor(activeIndex / 1000);
      const wi = activeIndex % 1000;
      const line = lines[li];
      if (line) {
        let cx = -line.width / 2;
        for (let i = 0; i < wi; i++) cx += line.items[i].ws + gap;
        const it = line.items[wi];
        ctx.fillStyle = c.color ?? "#ffffff";
        ctx.fillRect(
          cx,
          -totalH / 2 + lineH / 2 + li * lineH + px * 0.62,
          it.ws,
          Math.max(2, px * 0.07),
        );
      }
    }
  }

  // ------------------------------------------------------------- mutations

  /** Notify the editor after a direct model edit and update playback immediately. */
  /**
   * Commit an edit and show it.
   *
   * The draw is COALESCED, not synchronous. It used to be `this.draw()`, which
   * meant every single edit blocked the input handler for a whole frame: a
   * filter preset costs ~1.5 ms on a desktop but a graded frame with a preset
   * filter measured 7.6-14.9 ms at a 1280x720 preview, against 1.4 ms undecorated
   * — and on a phone the same relative cost lands on a much slower CPU. Picking
   * a look means several commits in quick succession, so the UI went unresponsive
   * exactly while the user was choosing, which is the reported "it doesn't stay
   * smooth while I'm changing effects".
   *
   * Now the first commit schedules one animation frame and later commits in the
   * same frame only mark the picture dirty, so N edits cost one draw instead of
   * N. The picture still updates before the next paint — nothing is deferred to a
   * later frame than it used to be, it simply stops being redrawn more than once.
   *
   * Direct calls to `draw()` (seek, resize, export, the play loop) are unchanged;
   * this only removes redundant work on the edit path.
   */
  commitChange() {
    this.bump();
    this.syncElements(false);
    this.requestDraw();
  }

  /** Coalesced repaint: at most one draw per animation frame. */
  requestDraw() {
    if (this.drawPending) return;
    // No rAF (headless tests, export workers): draw straight away, as before.
    if (typeof requestAnimationFrame !== "function") {
      this.draw();
      return;
    }
    this.drawPending = true;
    this.pendingDrawRaf = requestAnimationFrame(() => {
      this.drawPending = false;
      this.pendingDrawRaf = null;
      if (this.destroyed) return;
      this.draw();
    });
  }

  private bump() {
    this.version++;
    this.onVersion?.();
  }

  addMainClip(media: MediaItem, atEnd = true) {
    const dur =
      media.kind === "video"
        ? (media.duration ?? 5)
        : media.kind === "audio"
          ? (media.duration ?? 3)
          : 3;
    const clip: MainClip = {
      id: uid("mc"),
      mediaId: media.id,
      in: 0,
      out: media.kind === "image" ? 3 : Math.max(0.5, dur),
      speed: 1,
      reverse: false,
      filter: "none",
      adjust: { ...DEFAULT_ADJUST },
      volume: 1,
      muted: false,
      transitionIn: "none",
      transitionDur: 0,
    };
    if (!atEnd) this.project.main.unshift(clip);
    else this.project.main.push(clip);
    this.bump();
    return clip;
  }

  /**
   * Split the main clip under the playhead. Keyframes are carried over to the
   * two halves at their clip-local offsets. Returns true on success.
   */
  splitAt(t: number): boolean {
    const spans = mainSpans(this.project);
    for (let i = 0; i < spans.length; i++) {
      const s = spans[i];
      if (t <= s.start || t >= s.end) continue;
      const c = s.clip;
      // Splitting a variable-speed curve requires reparameterizing its curve.
      // Refuse rather than silently change the duration and sync of the edit.
      if (c.freeze || c.rampTo != null || (c.curve?.length ?? 0) >= 2) return false;
      const srcAt = mainSrcAt(c, t - s.start);
      if (srcAt - c.in < 0.08 || c.out - srcAt < 0.08) return false;
      const local = t - s.start;
      const kfsA = c.keyframes?.filter((k) => k.at < local);
      const kfsB = c.keyframes
        ?.filter((k) => k.at >= local)
        .map((k) => cloneKeyframe(k, k.at - local));
      const a: MainClip = {
        ...c,
        id: uid("mc"),
        in: c.reverse ? srcAt : c.in,
        out: c.reverse ? c.out : srcAt,
        keyframes: kfsA && kfsA.length ? kfsA : undefined,
        propCurves: clonePropCurves(c.propCurves),
      };
      const b: MainClip = {
        ...c,
        id: uid("mc"),
        in: c.reverse ? c.in : srcAt,
        out: c.reverse ? srcAt : c.out,
        transitionIn: "none",
        transitionDur: 0,
        keyframes: kfsB && kfsB.length ? kfsB : undefined,
        propCurves: clonePropCurves(c.propCurves),
      };
      this.project.main.splice(i, 1, a, b);
      this.bump();
      return true;
    }
    return false;
  }

  /**
   * Remove a main clip, keeping the rest of the timeline attached to it.
   *
   * The main track is a spine, so splicing a clip out slides every later clip
   * left — while overlays sit at absolute times and do not move. Before this,
   * deleting one clip near the start silently desynced every caption, sticker
   * and music cue after it. `removeMainClip` shifts them together; "lift" keeps
   * the hole instead and trims what was in it.
   */
  deleteMainClip(id: string, mode: RippleMode = "ripple"): RemoveMainResult | null {
    const spans = mainSpans(this.project);
    const result = removeMainClip(
      this.project,
      id,
      mode,
      (i) => spans[i]?.start ?? 0,
      (i) => (spans[i] ? spans[i].end - spans[i].start : 0),
    );
    if (!result) return null;
    this.project.main = result.main;
    this.project.tracks = result.tracks;
    this.bump();
    return result;
  }

  duplicateMainClip(id: string) {
    const i = this.project.main.findIndex((c) => c.id === id);
    if (i === -1) return;
    const src = this.project.main[i];
    this.project.main.splice(i + 1, 0, {
      ...src,
      id: uid("mc"),
      adjust: { ...src.adjust },
      keyframes: src.keyframes?.map(cloneKeyframe),
      propCurves: clonePropCurves(src.propCurves),
      transitionIn: "none",
      transitionDur: 0,
    });
    this.bump();
  }

  replaceMainClipMedia(id: string, media: MediaItem) {
    const c = this.project.main.find((x) => x.id === id);
    if (!c) return;
    const maxOut =
      media.kind === "image" ? (media.duration ?? 3) : (media.duration ?? c.out - c.in);
    const keepDur = c.out - c.in;
    c.mediaId = media.id;
    c.in = 0;
    c.out =
      media.kind === "image" ? Math.min(3, keepDur || 3) : Math.min(maxOut, Math.max(0.5, keepDur));
    c.reverse = false;
    this.bump();
  }

  moveMainClip(id: string, dir: -1 | 1) {
    const i = this.project.main.findIndex((c) => c.id === id);
    if (i === -1) return;
    const j = i + dir;
    if (j < 0 || j >= this.project.main.length) return;
    const arr = this.project.main;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    this.bump();
  }

  addTextClip(trackId: string, start: number, overrides?: Partial<OverlayClip>): OverlayClip {
    const track = this.project.tracks.find((t) => t.id === trackId) ?? this.project.tracks[0];
    const clip: OverlayClip = {
      id: uid("tc"),
      kind: "text",
      start: Math.max(0, start),
      duration: Math.max(1, Math.min(3, this.duration() - start || 3)),
      text: "Your text",
      size: 72,
      color: "#ffffff",
      bg: "",
      bold: true,
      pos: "bc",
      anim: "fade",
      ...overrides,
    };
    clip.id = uid("tc");
    clip.kind = "text";
    track.clips.push(clip);
    this.bump();
    return clip;
  }

  /**
   * Add an adjustment band: a grade that applies to everything under it.
   *
   * Deliberately not a variant of addTextClip — a band has no text, no colour
   * and no picture, and giving it text defaults would put "Your text" on screen
   * the moment it was created.
   */
  addAdjustmentClip(trackId: string, start: number, duration: number): OverlayClip {
    const track =
      this.project.tracks.find((t) => t.id === trackId) ??
      this.project.tracks.find((t) => t.id === "t_adjust") ??
      this.project.tracks[this.project.tracks.length - 1];
    const clip: OverlayClip = {
      id: uid("adj"),
      kind: "adjustment",
      start: Math.max(0, start),
      duration: Math.max(0.2, duration),
      adjust: { brightness: 100, contrast: 106, saturation: 106, hue: 0 },
    };
    track.clips.push(clip);
    this.bump();
    return clip;
  }

  addImageOverlay(trackId: string, media: MediaItem, start: number): OverlayClip {
    const track = this.project.tracks.find((t) => t.id === trackId) ?? this.project.tracks[1];
    // A generated sticker (light leak, dust, bokeh) is meant to cover the
    // frame; a normal overlay image is a picture-in-picture. Sizing both the
    // same meant a light leak arrived as a small postage stamp you had to
    // pinch to full screen.
    const isStickerVideo = media.kind === "video" && (media.duration ?? 0) <= 6;
    const clip: OverlayClip = {
      id: uid("ic"),
      kind: media.kind === "video" ? "video" : "image",
      mediaId: media.id,
      start: Math.max(0, start),
      // full source length: silently cutting to 6s truncated real footage
      duration: media.kind === "video" ? Math.max(0.5, media.duration ?? 6) : 3,
      scale: isStickerVideo ? 1 : 0.5,
      x: 0,
      y: isStickerVideo ? 0 : -0.4,
      rot: 0,
      chroma: false,
      ...(isStickerVideo ? { blend: "screen" as const, loop: true } : {}),
    };
    track.clips.push(clip);
    this.bump();
    return clip;
  }

  addAudioClip(trackId: string, media: MediaItem, start: number): OverlayClip {
    const track = this.project.tracks.find((t) => t.id === trackId) ?? this.project.tracks[2];
    const clip: OverlayClip = {
      id: uid("ac"),
      kind: "audio",
      mediaId: media.id,
      start: Math.max(0, start),
      duration: Math.max(1, media.duration ?? 10),
      volume: 1,
      fadeIn: 0.15,
      fadeOut: 0.15,
    };
    track.clips.push(clip);
    this.bump();
    return clip;
  }

  updateOverlay(clipId: string, patch: Partial<OverlayClip>) {
    for (const tr of this.project.tracks) {
      const c = tr.clips.find((x) => x.id === clipId);
      if (c) {
        Object.assign(c, patch);
        this.bump();
        return;
      }
    }
  }

  deleteOverlay(clipId: string) {
    for (const tr of this.project.tracks) {
      const i = tr.clips.findIndex((x) => x.id === clipId);
      if (i !== -1) {
        tr.clips.splice(i, 1);
        this.bump();
        return;
      }
    }
  }

  /** Public lookup used by the Assist tools. */
  getClip(clipId: string): MainClip | OverlayClip | null {
    return this.findClipAny(clipId);
  }

  /**
   * Beat-cut: replace the main timeline with one hard-cut clip per beat
   * segment of the given media, keeping that media's filter/volume if it was
   * already on the timeline.
   */
  applyBeatCuts(media: MediaItem, segments: { in: number; out: number }[]) {
    const src = this.project.main.find((c) => c.mediaId === media.id);
    this.project.main = segments.map((sg, i) => ({
      id: uid("mc"),
      mediaId: media.id,
      in: sg.in,
      out: sg.out,
      speed: 1,
      reverse: false,
      filter: src?.filter ?? "none",
      adjust: src ? { ...src.adjust } : { ...DEFAULT_ADJUST },
      volume: src?.volume ?? 1,
      muted: src?.muted ?? false,
      transitionIn: (i === 0 ? "none" : "none") as "none",
      transitionDur: 0,
    }));
    this.bump();
  }

  /**
   * Freeze the frame under the playhead: splits the main clip at the playhead
   * and inserts a held-frame clip (CapCut's Freeze). Returns the new clip.
   */
  freezeAt(t: number, hold = 3): MainClip | false {
    const spans = mainSpans(this.project);
    const idx = spans.findIndex((s) => t >= s.start && t < s.end);
    if (idx === -1) return false;
    const s = spans[idx];
    const c = s.clip;
    const srcAt = mainSrcAt(c, t - s.start);
    const atEnd = t - s.start > s.end - s.start - 0.2;
    if (atEnd) {
      const f = freezeClipFrom(c, srcAt, hold);
      this.project.main.splice(idx + 1, 0, f);
      this.bump();
      return f;
    }
    if (!this.splitAt(t)) return false;
    const spans2 = mainSpans(this.project);
    const idx2 = spans2.findIndex((sp) => t >= sp.start - 0.001 && t < sp.start + 0.02);
    const f = freezeClipFrom(c, srcAt, hold);
    const insertAt = idx2 === -1 ? idx + 1 : idx2;
    this.project.main.splice(insertAt, 0, f);
    this.bump();
    return f;
  }

  /** Apply a transition to a clip (also used by the batch "apply to all"). */
  setTransition(clipId: string, kind: TransitionKind, dur: number) {
    const c = this.project.main.find((x) => x.id === clipId);
    if (!c) return;
    c.transitionIn = kind;
    c.transitionDur = kind === "none" ? 0 : Math.max(0.1, dur);
    this.bump();
  }

  /** Apply one transition to every clip after the first (CapCut "apply to all"). */
  setTransitionAll(kind: TransitionKind, dur: number) {
    this.project.main.forEach((c, i) => {
      if (i === 0) {
        c.transitionIn = "none";
        c.transitionDur = 0;
        return;
      }
      c.transitionIn = kind;
      c.transitionDur = kind === "none" ? 0 : Math.max(0.1, dur);
    });
    this.bump();
  }

  /** Duplicate every overlay clip on a track (CapCut "duplicate track"). */
  duplicateTrack(trackId: string): number {
    const tr = this.project.tracks.find((t) => t.id === trackId);
    if (!tr || tr.clips.length === 0) return 0;
    const copies = tr.clips.map((c) => ({
      ...c,
      id: uid("ov"),
      start: c.start + 0.05,
      keyframes: c.keyframes?.map(cloneKeyframe),
    }));
    tr.clips.push(...copies);
    this.bump();
    return copies.length;
  }

  /** Move an overlay clip to another track (CapCut drag between lanes). */
  moveOverlayToTrack(clipId: string, trackId: string): boolean {
    let found: OverlayClip | null = null;
    let from: OverlayTrack | null = null;
    for (const tr of this.project.tracks) {
      const i = tr.clips.findIndex((c) => c.id === clipId);
      if (i !== -1) {
        found = tr.clips[i];
        from = tr;
        break;
      }
    }
    const to = this.project.tracks.find((t) => t.id === trackId);
    if (!found || !from || !to || from.id === to.id) return false;
    // audio can't live on a visual track and text can't live on the audio lane
    const wantsAudio = found.kind === "audio";
    if (wantsAudio && to.id !== "t_audio") return false;
    if (!wantsAudio && to.id === "t_audio") return false;
    from.clips = from.clips.filter((c) => c.id !== clipId);
    to.clips.push(found);
    this.bump();
    return true;
  }

  /**
   * Drag-reorder on the main track: move a clip to a new index. Keeps
   * transitions sane (a clip moved to the head can't fade in from nothing).
   */
  reorderMainClip(id: string, toIndex: number): boolean {
    const from = this.project.main.findIndex((c) => c.id === id);
    if (from === -1) return false;
    const to = Math.max(0, Math.min(this.project.main.length - 1, toIndex));
    if (to === from) return false;
    const [c] = this.project.main.splice(from, 1);
    this.project.main.splice(to, 0, c);
    if (to === 0) {
      c.transitionIn = "none";
      c.transitionDur = 0;
    }
    this.bump();
    return true;
  }

  /** Split the main track at every beat marker (whole-project beat sync). */
  splitAtAllBeats(): number {
    const beats = (this.project.beats ?? []).slice().sort((a, b) => a - b);
    if (beats.length === 0) return 0;
    let n = 0;
    // walk backwards so earlier splits don't shift the beat times
    for (let i = beats.length - 1; i >= 0; i--) {
      if (this.splitAt(beats[i])) n++;
    }
    return n;
  }

  setBeats(beats: number[]) {
    this.project.beats = beats.slice(0, 400).sort((a, b) => a - b);
    this.bump();
  }

  /** Track mute/solo/hidden (visual tracks use hidden, audio ones mute/solo). */
  setTrackFlag(trackId: string, patch: Partial<Pick<OverlayTrack, "muted" | "solo" | "hidden">>) {
    const tr = this.project.tracks.find((t) => t.id === trackId);
    if (!tr) return;
    Object.assign(tr, patch);
    this.bump();
    this.draw();
  }

  /** Patch a clip wherever it lives (main or overlay). */
  patchClip(clipId: string, patch: Partial<MainClip> & Partial<OverlayClip>): boolean {
    const c = this.findClipAny(clipId);
    if (!c) return false;
    Object.assign(c, patch);
    this.bump();
    return true;
  }

  // ------------------------------------------------------------- keyframes

  private findClipAny(clipId: string): MainClip | OverlayClip | null {
    const m = this.project.main.find((c) => c.id === clipId);
    if (m) return m;
    for (const tr of this.project.tracks) {
      const c = tr.clips.find((x) => x.id === clipId);
      if (c) return c;
    }
    return null;
  }

  /** Add (or update, if one sits within 50 ms) a keyframe at clip-local time. */
  addKeyframe(clipId: string, at: number): Keyframe | null {
    const c = this.findClipAny(clipId);
    if (!c) return null;
    const clamped = Math.max(0, at);
    const cur = animAt(c.keyframes, this.animBase(c), clamped);
    const existing = c.keyframes?.find((k) => Math.abs(k.at - clamped) < 0.05);
    if (existing) {
      existing.v = { ...cur };
      this.bump();
      return existing;
    }
    c.keyframes ??= [];
    const kf: Keyframe = { at: clamped, v: { ...cur } };
    c.keyframes.push(kf);
    c.keyframes.sort((a, b) => a.at - b.at);
    this.bump();
    return kf;
  }

  /** The keyframe nearest `at` within eps seconds, if any. */
  keyframeNear(clipId: string, at: number, eps = 0.12): Keyframe | null {
    const c = this.findClipAny(clipId);
    if (!c?.keyframes?.length) return null;
    let best: Keyframe | null = null;
    let bestD = eps;
    for (const k of c.keyframes) {
      const d = Math.abs(k.at - at);
      if (d <= bestD) {
        bestD = d;
        best = k;
      }
    }
    return best;
  }

  /** Patch the values of the keyframe within eps of `at` (CapCut-style edit). */
  /**
   * Set the easing that governs the segment after the keyframe at `at`.
   *
   * Matches the keyframe by nearest-in-time within a small window, the same way
   * `updateKeyframeAt` does, so the UI can pass the value it drew rather than
   * reconstructing it. `custom` carries explicit control points; every other id
   * clears them so a stale curve cannot survive a preset change.
   */
  /**
   * Write a per-property curve (or clear it with null).
   *
   * Stored on the clip rather than in a side table so undo, autosave and export
   * all carry it for free — the same reason every other clip setting lives there.
   */
  setPropCurve(clipId: string, prop: string, points: CurvePoint[] | null): boolean {
    const c = this.findClipAny(clipId);
    if (!c) return false;
    if (!points || points.length < 2) {
      if (c.propCurves) {
        delete c.propCurves[prop];
        if (Object.keys(c.propCurves).length === 0) delete c.propCurves;
      }
    } else {
      c.propCurves ??= {};
      c.propCurves[prop] = points.map((p) => ({ x: p.x, y: p.y }));
    }
    this.bump();
    return true;
  }

  /** The curve for one property, or null when the clip holds its own value. */
  propCurve(clipId: string, prop: string): CurvePoint[] | null {
    const c = this.findClipAny(clipId);
    return c?.propCurves?.[prop] ?? null;
  }

  /**
   * Real-unit value of a property for a main or overlay clip at clip-local time.
   * Returns null when no curve governs the property, so callers can keep their
   * existing (cheaper) path untouched.
   */
  propAt(clipId: string, prop: string, local: number): number | null {
    const c = this.findClipAny(clipId);
    if (!c || !c.propCurves?.[prop]) return null;
    const spanDur = "kind" in c ? c.duration : mainClipDuration(c as MainClip);
    return propValueAt(c, prop, local, spanDur);
  }

  setKeyframeEase(clipId: string, at: number, ease: EaseId, bez?: Bezier4): boolean {
    const kf = this.keyframeNear(clipId, at);
    if (!kf) return false;
    kf.ease = ease;
    if (ease === "custom") {
      if (bez) kf.bez = { x1: bez.x1, y1: bez.y1, x2: bez.x2, y2: bez.y2 };
    } else {
      delete kf.bez;
    }
    this.bump();
    return true;
  }

  /** The ease on the segment after the keyframe at `at`, if there is one. */
  keyframeEase(clipId: string, at: number): { ease: EaseId; bez?: Bezier4 } | null {
    const kf = this.keyframeNear(clipId, at);
    if (!kf) return null;
    return { ease: kf.ease ?? "linear", bez: kf.bez };
  }

  updateKeyframeAt(clipId: string, at: number, patch: Partial<AnimValues>): boolean {
    const kf = this.keyframeNear(clipId, at);
    if (!kf) return false;
    Object.assign(kf.v, patch);
    this.bump();
    return true;
  }

  deleteKeyframe(clipId: string, at: number, eps = 0.05): boolean {
    const c = this.findClipAny(clipId);
    if (!c?.keyframes) return false;
    const i = c.keyframes.findIndex((k) => Math.abs(k.at - at) < eps);
    if (i === -1) return false;
    c.keyframes.splice(i, 1);
    if (c.keyframes.length === 0) c.keyframes = undefined;
    this.bump();
    return true;
  }

  // ------------------------------------------------------------- undo/redo

  snapshot(): string {
    return JSON.stringify(this.project);
  }

  /**
   * Read the current preview frame and compute the three scopes.
   *
   * Sampled, not exhaustive: a 1080p readback is 8 MB and the scopes are a UI
   * panel that updates while you drag a slider. Step 3 on each axis is 9x less
   * work and indistinguishable at these bin counts. Returns null when there is
   * no canvas yet, so the panel can show "nothing to measure" instead of lying.
   */
  scopes(step = 3): { histogram: Histogram; waveform: Waveform; vectorscope: Vectorscope } | null {
    if (!this.canvas || !this.ctx) return null;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (w < 2 || h < 2) return null;
    try {
      const img = this.ctx.getImageData(0, 0, w, h);
      return buildScopes(img.data, { step, width: w, height: h });
    } catch {
      // a tainted canvas (cross-origin media) throws on readback; the scopes are
      // a convenience, so failing quietly beats breaking the editor
      return null;
    }
  }

  restore(snap: string) {
    this.project = JSON.parse(snap);
    this.t = Math.min(this.t, this.duration());
    this.bump();
    this.draw();
  }

  // ------------------------------------------------------------- export (WebM)

  async exportMedia(opts: ExportOptions, onProgress: (p: number) => void): Promise<Blob> {
    if (!this.canvas)
      throw new Error("Canvas not ready — wait for the preview to appear, then retry.");
    const blocked = exportBlocker();
    if (blocked) throw new Error(blocked);
    const picked = pickMime();
    if (!picked)
      throw new Error(
        "This browser does not support video recording, so a video file cannot be written here. Export a PNG frame or the WAV audio instead.",
      );
    await this.ensureAudio();
    if (!this.audioCtx || !this.exportDest) {
      throw new Error(
        "Could not start the audio engine. Tap anywhere in the editor first (browsers block audio until you interact), then retry.",
      );
    }
    if (this.duration() <= 0.05) {
      throw new Error("Nothing to export — add a clip to the timeline first.");
    }
    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    this.exportScale = opts.scale ?? 1;
    this.exporting = true;
    this.previewMaxSide = 0; // exports always render at full quality

    const wasLoop = this.loop;
    let canvasStream: MediaStream | undefined;
    let recorder: MediaRecorder | undefined;
    this.loop = false;
    try {
      this.useOriginalSources(); // exports always use original media
      for (const [id, rec] of this.els) {
        if (rec.el instanceof HTMLImageElement) continue;
        const target = (rec.videoBroken ? rec.audioFallback : rec.el) as AudioEl | undefined;
        if (!target) continue;
        if (!rec.sourceNode) {
          rec.sourceNode = this.audioCtx.createMediaElementSource(target);
          rec.sourceNode.connect(this.ensureFx(id)!.in);
        }
      }
      if (this.playing) this.pause();
      this.seek(0);
      await this.prepareExportFrame();
      canvasStream = this.canvas.captureStream(opts.fps);
      const mixed = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...this.exportDest.stream.getAudioTracks(),
      ]);
      recorder = new MediaRecorder(mixed, {
        mimeType: picked.mime,
        videoBitsPerSecond: opts.videoBitsPerSecond,
        audioBitsPerSecond: opts.audioBitsPerSecond,
      });
      const rec = recorder;
      const chunks: BlobPart[] = [];
      let recorderError: Error | undefined;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };
      const stopped = new Promise<void>((resolve) => {
        rec.onstop = () => resolve();
        rec.onerror = (event) => {
          recorderError =
            (event as Event & { error?: DOMException }).error ??
            new Error("Video recording failed");
          resolve();
        };
      });
      const dur = this.duration();
      rec.start(500);
      await this.play();
      const deadlineNs = systemClock.nowNs() + (dur + 15) * 1_000_000_000;
      while (rec.state === "recording" && !recorderError) {
        onProgress(Math.min(1, this.t / Math.max(0.001, dur)));
        if (!this.playing) break;
        if (reached(systemClock.nowNs(), deadlineNs))
          throw new Error("Export timed out before playback finished");
        await new Promise((r) => setTimeout(r, MIN_TIMER_MS));
      }
      const endedEarly = this.t < dur - 0.03;
      if (rec.state !== "inactive") rec.stop();
      await stopped;
      if (recorderError) throw recorderError;
      if (endedEarly) throw new Error("Recording stopped before the timeline finished");
      const blob = new Blob(chunks, { type: picked.mime });
      if (blob.size < 1000) throw new Error("Export produced no data — try again");
      onProgress(1);
      return blob;
    } finally {
      this.pause();
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          /* already stopping */
        }
      }
      // Only the canvas tracks are owned by this export. Audio tracks belong
      // to the shared audio graph and must remain available for later exports.
      canvasStream?.getTracks().forEach((track) => track.stop());
      this.loop = wasLoop;
      this.exportScale = prevScale;
      this.exporting = false;
      this.previewMaxSide = prevCap;
      this.usePreviewSources();
    }
  }

  // ------------------------------------------- export (MP4, frame-stepped)
  //
  // The reliable path. Instead of playing the timeline in real time and hoping
  // the recorder samples each frame, this walks the timeline one output frame at
  // a time:
  //
  //   for each frame index f:
  //     t = f / fps
  //     seek every visible element and WAIT for its decoded frame
  //     draw
  //     hand the canvas to the encoder with an explicit timestamp
  //
  // Wall-clock no longer matters. A slow phone produces the same file as a fast
  // laptop, just later — no dropped frames, no black frames from a half-seeked
  // element, no audio drifting out of sync. Audio is rendered offline from the
  // same resolver gains the preview uses, so what you hear while editing is what
  // lands in the file.

  /** Can this device export frame-stepped MP4? */
  async canExportStepped(): Promise<boolean> {
    if (!mp4Supported()) return false;
    const { w, h } = ASPECTS[this.project.aspect];
    return !!(await pickAvcCodec(w, h, 30, 4_000_000));
  }

  /**
   * Can this device export frame-stepped WebM?
   *
   * This matters on Safari and Firefox, which have no H.264 *encoder*: until
   * now those users got the real-time recorder and all of its dropped frames.
   * `VideoEncoder` + VP9 closes that gap without adding a codec of our own.
   */
  async canExportSteppedWebm(): Promise<boolean> {
    const Ctor = (window as unknown as { VideoEncoder?: unknown }).VideoEncoder;
    if (!Ctor) return false;
    const { w, h } = ASPECTS[this.project.aspect];
    return !!(await pickVpCodec(w, h, 30, 4_000_000));
  }

  /**
   * Render the project's audio to PCM, offline.
   *
   * Used by the frame-stepped exporter. Returns null when there is no audio at
   * all (a timeline of stills), so the caller can produce a valid video-only
   * file instead of failing.
   */
  async renderOfflineAudioTrack(): Promise<{
    channels: Float32Array[];
    sampleRate: number;
    frames: number;
  } | null> {
    const dur = this.duration();
    if (dur <= 0.05) return null;
    const OCtor: typeof OfflineAudioContext | undefined =
      window.OfflineAudioContext ??
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;
    if (!OCtor) return null;
    const sampleRate = 48000;
    const frames = Math.ceil(dur * sampleRate);
    const off = new OCtor(2, frames, sampleRate);
    const ids = new Set<string>();
    for (const c of this.project.main) ids.add(c.mediaId);
    for (const tr of this.project.tracks)
      for (const c of tr.clips) if (c.mediaId) ids.add(c.mediaId);
    const bufs = await this.decodeAllAudio(off, ids);
    await this.scheduleOfflineAudio(off, off.destination, bufs);
    const rendered = await off.startRendering();
    const channels: Float32Array[] = [];
    for (let i = 0; i < rendered.numberOfChannels; i++) {
      channels.push(rendered.getChannelData(i).slice(0));
    }
    if (channels.length === 0) return null;
    if (channels.length === 1) channels.push(channels[0].slice(0));
    return { channels, sampleRate, frames: rendered.length };
  }

  /**
   * Measure how fast THIS device can render frames.
   *
   * Frame-stepped export is slower than real time, and how much slower varies by
   * an order of magnitude across devices. Rather than guess, we time a small
   * number of real frames through the same path the exporter uses (seek, wait,
   * draw, hand to the encoder) and keep the result.
   *
   * The sample is intentionally small — 12 frames — so calling this before an
   * export costs well under a second on any device.
   */
  async measureThroughput(sampleFrames = 12): Promise<ExportPlan | null> {
    if (!this.canvas || !mp4Supported()) return null;
    const dur = this.duration();
    if (dur <= 0.05) return null;
    const { w, h } = ASPECTS[this.project.aspect];
    const fps = 30;
    const codec = await pickAvcCodec(w, h, fps, 2_000_000);
    if (!codec) return null;

    const W_ = window as unknown as {
      VideoEncoder: typeof VideoEncoder;
      VideoFrame: typeof VideoFrame;
    };
    let counted = 0;
    let encError: unknown = null;
    const probe = new W_.VideoEncoder({
      output: () => {
        counted++;
      },
      error: (e) => {
        encError = encError ?? e;
      },
    });
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    try {
      await probe.configure({ codec, width: w, height: h, framerate: fps, bitrate: 2_000_000 });
      const n = Math.max(4, Math.min(24, sampleFrames));
      const startedNs = systemClock.nowNs();
      for (let f = 0; f < n; f++) {
        if (encError) break;
        const t = (f / n) * dur;
        await this.frameReadyAt(t, 1500);
        const vf = new W_.VideoFrame(this.canvas, { timestamp: f * 33333 });
        probe.encode(vf, { keyFrame: f === 0 });
        vf.close();
      }
      await probe.flush();
      const elapsed = toMs(systemClock.nowNs() - startedNs);
      if (encError || counted === 0) return null;
      const throughput = recordThroughput(counted, elapsed, { width: w, height: h });
      this.throughput = throughput;
      return planSteppedExport({ durationSec: dur, fps, width: w, height: h }, throughput);
    } catch {
      return null;
    } finally {
      try {
        probe.close();
      } catch {
        /* already closed */
      }
      this.exportScale = prevScale;
      this.previewMaxSide = prevCap;
      this.seek(this.t);
      if (wasPlaying) void this.play();
    }
  }

  /** Plan an export from the last measurement, if any. */
  planExport(opts: { fps: number; scale?: number }): ExportPlan {
    const { w, h } = ASPECTS[this.project.aspect];
    const scale = opts.scale ?? 1;
    return planSteppedExport(
      {
        durationSec: this.duration(),
        fps: opts.fps,
        width: Math.round(w * scale),
        height: Math.round(h * scale),
      },
      this.throughput,
    );
  }

  async exportMP4Stepped(opts: ExportOptions, onProgress: (p: number) => void): Promise<Blob> {
    if (!this.canvas) throw new Error("Canvas not ready — wait for the preview, then retry.");
    if (!mp4Supported()) {
      throw new Error(
        "This browser cannot encode H.264, so frame-accurate MP4 is unavailable here. The frame-accurate WebM path produces the same result.",
      );
    }
    const dur0 = this.duration();
    if (dur0 <= 0.05) throw new Error("Nothing to export — add a clip to the timeline first.");
    const { w: W, h: H } = ASPECTS[this.project.aspect];
    const fps = Math.max(1, Math.round(opts.fps));
    const codec = await pickAvcCodec(W, H, fps, opts.videoBitsPerSecond);
    if (!codec) {
      throw new Error(`H.264 encoding is not available at ${W}×${H} here — try WebM.`);
    }

    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.exportScale = opts.scale ?? 1;
    this.exporting = true;
    this.previewMaxSide = 0;
    this.loop = false;
    // Exports always read the ORIGINAL files, never a preview proxy.
    this.useOriginalSources();

    const W_ = window as unknown as {
      VideoEncoder: typeof VideoEncoder;
      VideoFrame: typeof VideoFrame;
    };
    const W2Audio = window as unknown as {
      AudioEncoder: typeof AudioEncoder;
      AudioData: typeof AudioData;
    };
    // Render the audio ONCE, offline, from the same resolver gains the preview
    // uses. Doing it up front means the file can never end up video-only by
    // accident, and it is not tied to rendering speed.
    const audio = await this.renderOfflineAudioTrack();
    const sampleRate = audio?.sampleRate ?? 48000;

    const { Mp4: _mp4 } = await loadMuxers();
    const target = new _mp4.ArrayBufferTarget();
    const muxer = new _mp4.Muxer({
      target,
      video: { codec: "avc", width: W, height: H, frameRate: fps },
      ...(audio ? { audio: { codec: "aac" as const, numberOfChannels: 2, sampleRate } } : {}),
      fastStart: "in-memory",
    });
    let encError: unknown = null;
    const videoEncoder = new W_.VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer.addVideoChunk(chunk, meta);
        } catch (e) {
          encError = encError ?? e;
        }
      },
      error: (e) => {
        encError = encError ?? e;
      },
    });

    try {
      // Round to whole frames so the last one is never a sliver.
      const totalFrames = Math.max(1, Math.round(dur0 * fps));
      await videoEncoder.configure({
        codec,
        width: W,
        height: H,
        framerate: fps,
        bitrate: opts.videoBitsPerSecond,
        latencyMode: "quality",
      });
      const keyEvery = Math.max(1, fps * 2);
      const frameDurUs = Math.round(1_000_000 / fps);

      for (let f = 0; f < totalFrames; f++) {
        if (encError) break;
        const t = Math.min(dur0, f / fps);
        // waits for the decoder, then draws — never captures a blank frame
        await this.frameReadyAt(t, 3000);
        const vf = new W_.VideoFrame(this.canvas, { timestamp: f * frameDurUs });
        videoEncoder.encode(vf, { keyFrame: f % keyEvery === 0 });
        vf.close();
        onProgress(Math.min(0.99, (f + 1) / totalFrames));
        // yield so the UI stays responsive and the decoder can progress
        if (f % 4 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      await videoEncoder.flush();

      // Audio: one AAC pass over the pre-rendered PCM.
      if (audio && !encError) {
        const audioEncoder = new W2Audio.AudioEncoder({
          output: (chunk, meta) => {
            try {
              muxer.addAudioChunk(chunk, meta);
            } catch (e) {
              encError = encError ?? e;
            }
          },
          error: (e) => {
            encError = encError ?? e;
          },
        });
        await audioEncoder.configure({
          codec: "mp4a.40.2",
          sampleRate,
          numberOfChannels: 2,
          bitrate: opts.audioBitsPerSecond,
        });
        // feed in ~1 s chunks so memory stays flat on long timelines
        const chunkFrames = sampleRate;
        const data = audio.channels;
        for (let off = 0; off < audio.frames; off += chunkFrames) {
          const n = Math.min(chunkFrames, audio.frames - off);
          const l = data[0].slice(off, off + n);
          const r = data[1].slice(off, off + n);
          const ad = new W2Audio.AudioData({
            format: "f32-planar",
            sampleRate,
            numberOfFrames: n,
            numberOfChannels: 2,
            timestamp: Math.round((off / sampleRate) * 1_000_000),
            data: [l, r] as unknown as BufferSource,
          });
          audioEncoder.encode(ad);
          ad.close();
          if (off % (chunkFrames * 20) === 0) await new Promise((r) => setTimeout(r, 0));
        }
        await audioEncoder.flush();
        try {
          audioEncoder.close();
        } catch {
          /* already closed */
        }
      }

      if (encError) {
        throw encError instanceof Error ? encError : new Error(String(encError));
      }
      muxer.finalize();
      const blob = new Blob([target.buffer], { type: "video/mp4" });
      if (blob.size < 1000) throw new Error("Export produced no data — try again.");
      onProgress(1);
      return blob;
    } finally {
      try {
        videoEncoder.close();
      } catch {
        /* already closed */
      }
      this.exportScale = prevScale;
      this.exporting = false;
      this.previewMaxSide = prevCap;
      this.usePreviewSources();
      this.seek(0);
      if (wasPlaying) void this.play();
    }
  }

  // ------------------------------------------ export (WebM, frame-stepped)
  //
  // The same frame-by-frame guarantee as the MP4 path, for the browsers that
  // cannot encode H.264 (Safari, Firefox). WebCodecs + VP8/VP9 + webm-muxer,
  // so this is still the platform's encoder — not a codec of our own.
  //
  // Audio is Opus, fed from the same offline PCM render the MP4 path uses, so
  // muting, crossfades and extracted-and-muted sources sound identical in
  // both formats.

  async exportWebmStepped(opts: ExportOptions, onProgress: (p: number) => void): Promise<Blob> {
    if (!this.canvas) throw new Error("Canvas not ready — wait for the preview, then retry.");
    const dur0 = this.duration();
    if (dur0 <= 0.05) throw new Error("Nothing to export — add a clip to the timeline first.");
    const { w: W, h: H } = ASPECTS[this.project.aspect];
    const fps = Math.max(1, Math.round(opts.fps));
    const vp = await pickVpCodec(W, H, fps, opts.videoBitsPerSecond);
    if (!vp) {
      throw new Error("Frame-accurate WebM needs WebCodecs VP8/VP9 — this browser can't do it.");
    }

    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    const wasPlaying = this.playing;
    if (wasPlaying) this.pause();
    this.exportScale = opts.scale ?? 1;
    this.exporting = true;
    this.previewMaxSide = 0;
    this.loop = false;
    // Exports always read the ORIGINAL files, never a preview proxy.
    this.useOriginalSources();

    const W_ = window as unknown as {
      VideoEncoder: typeof VideoEncoder;
      VideoFrame: typeof VideoFrame;
    };
    const W2Audio = window as unknown as {
      AudioEncoder: typeof AudioEncoder;
      AudioData: typeof AudioData;
    };

    const audio = await this.renderOfflineAudioTrack();
    const sampleRate = audio?.sampleRate ?? 48000;
    // Opus is defined at 48 kHz. If the offline render ever came back at a
    // different rate, resample here rather than declaring a rate the encoder
    // will not honour (that plays back at the wrong speed).
    const opusRate = 48000;
    if (audio && audio.sampleRate !== opusRate) {
      const ratio = opusRate / audio.sampleRate;
      const n = Math.max(1, Math.round(audio.frames * ratio));
      const resampled: Float32Array[] = [];
      for (let ch = 0; ch < 2; ch++) {
        const src = audio.channels[ch] ?? audio.channels[0];
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const x = i / ratio;
          const i0 = Math.floor(x);
          const i1 = Math.min(src.length - 1, i0 + 1);
          const frac = x - i0;
          out[i] = (src[i0] ?? 0) * (1 - frac) + (src[i1] ?? 0) * frac;
        }
        resampled.push(out);
      }
      audio.channels = resampled;
      audio.frames = n;
      audio.sampleRate = opusRate;
    }

    const { Webm: _webm } = await loadMuxers();
    const target = new _webm.ArrayBufferTarget();
    const muxer = new _webm.Muxer({
      target,
      video: { codec: vp.mkv, width: W, height: H, frameRate: fps },
      ...(audio
        ? { audio: { codec: "A_OPUS" as const, numberOfChannels: 2, sampleRate: opusRate } }
        : {}),
    });
    let encError: unknown = null;
    const videoEncoder = new W_.VideoEncoder({
      output: (chunk, meta) => {
        try {
          muxer.addVideoChunk(chunk, meta);
        } catch (e) {
          encError = encError ?? e;
        }
      },
      error: (e) => {
        encError = encError ?? e;
      },
    });

    try {
      const totalFrames = Math.max(1, Math.round(dur0 * fps));
      await videoEncoder.configure({
        codec: vp.config,
        width: W,
        height: H,
        framerate: fps,
        bitrate: opts.videoBitsPerSecond,
        latencyMode: "quality",
      });
      const keyEvery = Math.max(1, fps * 2);
      const frameDurUs = Math.round(1_000_000 / fps);

      for (let f = 0; f < totalFrames; f++) {
        if (encError) break;
        const t = Math.min(dur0, f / fps);
        await this.frameReadyAt(t, 3000);
        const vf = new W_.VideoFrame(this.canvas, { timestamp: f * frameDurUs });
        videoEncoder.encode(vf, { keyFrame: f % keyEvery === 0 });
        vf.close();
        onProgress(Math.min(0.99, (f + 1) / totalFrames));
        if (f % 4 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      await videoEncoder.flush();

      if (audio && !encError) {
        const audioEncoder = new W2Audio.AudioEncoder({
          output: (chunk, meta) => {
            try {
              muxer.addAudioChunk(chunk, meta);
            } catch (e) {
              encError = encError ?? e;
            }
          },
          error: (e) => {
            encError = encError ?? e;
          },
        });
        await audioEncoder.configure({
          codec: "opus",
          sampleRate: opusRate,
          numberOfChannels: 2,
          bitrate: opts.audioBitsPerSecond,
        });
        // Resample on the fly only if the offline render used another rate.
        const data = audio.channels;
        const chunkFrames = sampleRate;
        for (let off = 0; off < audio.frames; off += chunkFrames) {
          if (encError) break;
          const n = Math.min(chunkFrames, audio.frames - off);
          const l = data[0].slice(off, off + n);
          const r = data[1].slice(off, off + n);
          const ad = new W2Audio.AudioData({
            format: "f32-planar",
            sampleRate,
            numberOfFrames: n,
            numberOfChannels: 2,
            timestamp: Math.round((off / sampleRate) * 1_000_000),
            data: [l, r] as unknown as BufferSource,
          });
          audioEncoder.encode(ad);
          ad.close();
          if (off % (chunkFrames * 20) === 0) await new Promise((r) => setTimeout(r, 0));
        }
        await audioEncoder.flush();
        try {
          audioEncoder.close();
        } catch {
          /* already closed */
        }
      }

      if (encError) {
        throw encError instanceof Error ? encError : new Error(String(encError));
      }
      muxer.finalize();
      const blob = new Blob([target.buffer], { type: "video/webm" });
      if (blob.size < 1000) throw new Error("Export produced no data — try again.");
      onProgress(1);
      return blob;
    } finally {
      try {
        videoEncoder.close();
      } catch {
        /* already closed */
      }
      this.exportScale = prevScale;
      this.exporting = false;
      this.previewMaxSide = prevCap;
      this.usePreviewSources();
      this.seek(0);
      if (wasPlaying) void this.play();
    }
  }

  // ------------------------------------------------------------- export (MP4)
  // WebCodecs: H.264 video + AAC audio, muxed by mp4-muxer. Real-time render
  // (the timeline plays once while frames are captured), same as the WebM path.

  async exportMP4(opts: ExportOptions, onProgress: (p: number) => void): Promise<Blob> {
    if (!this.canvas) throw new Error("Canvas not ready");
    if (!mp4Supported())
      throw new Error(
        "This browser cannot encode H.264 through WebCodecs, so MP4 is unavailable here. WebM works and can be exported frame-accurately.",
      );
    const baseSize = ASPECTS[this.project.aspect];
    const W = baseSize.w * (opts.scale ?? 1);
    const H = baseSize.h * (opts.scale ?? 1);
    const codec = await pickAvcCodec(W, H, opts.fps, opts.videoBitsPerSecond);
    if (!codec)
      throw new Error("H.264 encoding is not supported at this resolution here — use WebM.");
    await this.ensureAudio();
    if (!this.audioCtx || !this.exportDest) throw new Error("Audio engine unavailable");
    const aacConfig: AudioEncoderConfig = {
      codec: "mp4a.40.2",
      sampleRate: this.audioCtx.sampleRate,
      numberOfChannels: 2,
      bitrate: opts.audioBitsPerSecond,
    };
    if (
      !(await supportsAacEncoder(
        aacConfig.sampleRate!,
        aacConfig.numberOfChannels!,
        aacConfig.bitrate!,
      ))
    ) {
      throw new Error(
        "This device cannot encode AAC audio for a standard MP4 file. Choose WebM or use a device with AAC WebCodecs encoding support.",
      );
    }
    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    this.exportScale = opts.scale ?? 1;
    this.exporting = true;
    this.previewMaxSide = 0; // exports always render at full quality
    const wasLoop = this.loop;
    const wasPlaying = this.playing;
    this.loop = false;
    let videoEncoder: VideoEncoder | undefined;
    let audioEncoder: AudioEncoder | undefined;
    let streamSource: MediaStreamAudioSourceNode | undefined;
    let sp: ScriptProcessorNode | undefined;
    let silence: GainNode | undefined;
    let audioArmed = false;
    try {
      this.useOriginalSources(); // exports always use original media
      for (const [id, rec] of this.els) {
        if (rec.el instanceof HTMLImageElement) continue;
        const target = (rec.videoBroken ? rec.audioFallback : rec.el) as AudioEl | undefined;
        if (!target) continue;
        if (!rec.sourceNode) {
          rec.sourceNode = this.audioCtx.createMediaElementSource(target);
          rec.sourceNode.connect(this.ensureFx(id)!.in);
        }
      }

      if (wasPlaying) this.pause();
      this.seek(0);
      await this.prepareExportFrame();

      const { Mp4: _mp4r } = await loadMuxers();
      const target = new _mp4r.ArrayBufferTarget();
      const muxer = new _mp4r.Muxer({
        target,
        video: { codec: "avc", width: W, height: H, frameRate: opts.fps },
        audio: { codec: "aac", numberOfChannels: 2, sampleRate: this.audioCtx.sampleRate },
        fastStart: "in-memory",
      });

      let encError: unknown = null;
      const W_ = window as unknown as {
        VideoEncoder: typeof VideoEncoder;
        AudioEncoder: typeof AudioEncoder;
        VideoFrame: typeof VideoFrame;
      };
      videoEncoder = new W_.VideoEncoder({
        output: (chunk, meta) => {
          try {
            muxer.addVideoChunk(chunk, meta);
          } catch (e) {
            encError = e;
          }
        },
        error: (e) => {
          encError = e;
        },
      });
      await videoEncoder.configure({
        codec,
        width: W,
        height: H,
        framerate: opts.fps,
        bitrate: opts.videoBitsPerSecond,
      });
      audioEncoder = new W_.AudioEncoder({
        output: (chunk, meta) => {
          try {
            muxer.addAudioChunk(chunk, meta);
          } catch (e) {
            encError = e;
          }
        },
        error: (e) => {
          encError = e;
        },
      });
      await audioEncoder.configure(aacConfig);
      // Bridge: exportDest's MediaStream → ScriptProcessor → AudioData → AudioEncoder.
      // (WebAudio nodes cannot be connected directly to a WebCodecs encoder.)
      streamSource = this.audioCtx.createMediaStreamSource(this.exportDest.stream);
      sp = this.audioCtx.createScriptProcessor(4096, 2, 2);
      silence = this.audioCtx.createGain();
      silence.gain.value = 0;
      streamSource.connect(sp);
      sp.connect(silence);
      silence.connect(this.audioCtx.destination);
      let audioT0: number | null = null;
      sp.onaudioprocess = (e: AudioProcessingEvent) => {
        if (!audioArmed || encError) return;
        const ab = e.inputBuffer;
        const rawTs = (this.audioCtx!.currentTime - ab.length / ab.sampleRate) * 1_000_000;
        if (audioT0 == null) audioT0 = rawTs;
        try {
          const ch0 = ab.getChannelData(0);
          const ch1 = ab.numberOfChannels > 1 ? ab.getChannelData(1) : ch0;
          const samples = new Float32Array(ab.length * 2);
          samples.set(ch0, 0);
          samples.set(ch1, ab.length);
          const ad = new AudioData({
            format: "f32-planar",
            sampleRate: ab.sampleRate,
            numberOfFrames: ab.length,
            numberOfChannels: 2,
            timestamp: Math.max(0, Math.round(rawTs - audioT0)),
            data: samples,
          });
          try {
            audioEncoder!.encode(ad);
          } finally {
            ad.close();
          }
        } catch (er) {
          encError = encError ?? er;
        }
      };

      const dur = this.duration();
      const frameDurUs = 1_000_000 / opts.fps;
      const keyEvery = opts.fps * 2; // IDR roughly every 2s
      let frame = 0;
      let lastKeyFrame = -keyEvery; // force frame 0 to be a keyframe
      await this.play();
      audioArmed = true; // audio timestamps start now (no pre-roll silence)

      const deadlineNs = systemClock.nowNs() + (dur + 15) * 1_000_000_000;
      while (this.playing || this.t < dur - 0.03) {
        const targetT = frame / opts.fps;
        if (this.t >= targetT - 0.002) {
          try {
            // Keep timestamps tied to the timeline even if a slow device
            // misses a frame, rather than compressing time and desyncing audio.
            frame = Math.max(frame, Math.floor(this.t * opts.fps));
            const wantKey = frame - lastKeyFrame >= keyEvery;
            const vf = new W_.VideoFrame(this.canvas, {
              timestamp: Math.round(frame * frameDurUs),
            });
            try {
              videoEncoder.encode(vf, { keyFrame: wantKey });
            } finally {
              vf.close();
            }
            if (wantKey) lastKeyFrame = frame;
            frame++;
          } catch (e) {
            encError = encError ?? e;
          }
        }
        onProgress(Math.min(1, this.t / Math.max(0.001, dur)));
        if (encError) break;
        if (reached(systemClock.nowNs(), deadlineNs)) {
          encError = new Error("MP4 export timed out before the timeline finished");
          break;
        }
        await new Promise((r) => setTimeout(r, MIN_TIMER_MS));
      }
      // The playhead at exactly duration lies beyond every clip. Encoding
      // the canvas there would append a black frame to the finished video.

      audioArmed = false;
      await videoEncoder.flush();
      await audioEncoder.flush();
      if (encError)
        throw encError instanceof Error
          ? encError
          : new Error("Encoder failed: " + String(encError));
      muxer.finalize();
      const blob = new Blob([target.buffer], { type: "video/mp4" });
      if (blob.size < 1000) throw new Error("Export produced no data — try again");
      onProgress(1);
      return blob;
    } finally {
      audioArmed = false;
      if (sp) sp.onaudioprocess = null;
      for (const node of [sp, silence, streamSource]) {
        try {
          node?.disconnect();
        } catch {
          /* partially constructed graph */
        }
      }
      for (const encoder of [audioEncoder, videoEncoder]) {
        try {
          if (encoder && encoder.state !== "closed") encoder.close();
        } catch {
          /* already closed */
        }
      }
      this.pause();
      this.loop = wasLoop;
      this.exportScale = prevScale;
      this.exporting = false;
      this.previewMaxSide = prevCap;
      this.usePreviewSources();
    }
  }

  // ------------------------------------------------------------- export (GIF)

  /**
   * Animated GIF export (CapCut ships one; ours works fully offline).
   * Renders the timeline at a reduced grid with a per-frame web-safe palette.
   * Sizes are capped so a phone can actually finish the encode.
   */
  async exportGIF(
    opts: { fps?: number; maxSide?: number; maxSeconds?: number; dither?: boolean },
    onProgress: (p: number) => void,
  ): Promise<Blob> {
    if (!this.canvas) throw new Error("Canvas not ready");
    const fps = Math.min(20, Math.max(6, opts.fps ?? 12));
    const maxSide = Math.min(720, Math.max(160, opts.maxSide ?? 480));
    // Whole timeline by default. This defaulted to 20 s, so a longer project
    // exported a 20-second GIF and said nothing — the "part of it just cut off"
    // report. The documented ceiling is GIF_MAX_SECONDS and the caller is told
    // when it bites (see gifSpanMs).
    const span = gifSpanMs(opts.maxSeconds, this.duration());
    const maxSeconds = span.seconds;
    const base = ASPECTS[this.project.aspect];
    const k = maxSide / Math.max(base.w, base.h);
    const W = Math.max(16, Math.round((base.w * k) / 2) * 2);
    const H = Math.max(16, Math.round((base.h * k) / 2) * 2);
    const dur = Math.min(maxSeconds, this.duration());
    if (dur <= 0.05) throw new Error("Nothing to export — add media first");

    const prevScale = this.exportScale;
    const prevCap = this.previewMaxSide;
    const wasLoop = this.loop;
    const wasPlaying = this.playing;
    this.exporting = true;
    this.loop = false;
    this.previewMaxSide = 0;
    // Force the compositor to the GIF grid via exportScale (cap is disabled).
    this.exportScale = W / base.w;
    try {
      if (wasPlaying) this.pause();
      this.seek(0);
      await this.ensureAudio();
      // 256-colour web-safe-ish palette (6·6·6 cube = 216 + greys)
      const palette: number[] = [];
      for (let r = 0; r < 6; r++)
        for (let g = 0; g < 6; g++)
          for (let b = 0; b < 6; b++) palette.push(((r * 51) << 16) | ((g * 51) << 8) | (b * 51));
      for (let i = 0; i < 40; i++) {
        const v = Math.round((i / 39) * 255);
        palette.push((v << 16) | (v << 8) | v);
      }
      const frames = Math.max(1, Math.floor(dur * fps));
      const buf = new Uint8Array(W * H * frames + 1024 * 1024);
      const writer = new GifWriter(buf, W, H, { loop: 0, palette });
      const off = document.createElement("canvas");
      off.width = W;
      off.height = H;
      const octx = off.getContext("2d", { willReadFrequently: true });
      if (!octx) throw new Error("No 2D canvas context");
      const delayCs = Math.max(2, Math.round(100 / fps));
      const frameDur = dur / frames;
      void this.play();
      // stop playback the moment we've sampled every frame
      for (let f = 0; f < frames; f++) {
        const targetT = f * frameDur;
        // let the clock reach targetT (bounded wait: 400 ms per frame)
        const deadlineNs = systemClock.nowNs() + 400 * NS_PER_MS;
        while (this.t < targetT && !reached(systemClock.nowNs(), deadlineNs)) {
          await new Promise((r) => requestAnimationFrame(() => r(null)));
        }
        // readiness-checked capture: never sample a half-seeked frame
        await this.frameReadyAt(Math.min(dur, targetT), 400);
        octx.filter = "none";
        octx.globalAlpha = 1;
        octx.drawImage(this.canvas, 0, 0, W, H);
        const img = octx.getImageData(0, 0, W, H);
        writer.addFrame(0, 0, W, H, gifIndices(img.data, palette, opts.dither !== false), {
          delay: delayCs,
          disposal: 1,
        });
        onProgress(Math.min(1, (f + 1) / frames));
      }
      if (!wasPlaying) this.pause();
      this.loop = wasLoop;
      return new Blob([buf.subarray(0, writer.end())], { type: "image/gif" });
    } finally {
      if (!wasPlaying) this.pause();
      this.loop = wasLoop;
      this.exportScale = prevScale;
      this.previewMaxSide = prevCap;
      this.exporting = false;
    }
  }

  /**
   * Audio-only export: render the full mix offline through an
   * OfflineAudioContext, then encode 16-bit WAV. Used for podcast / voiceover
   * workflows and as the audio half of the WAV download option.
   */
  /**
   * Decode every media blob to an AudioBuffer once, for the offline mixers.
   *
   * Shared by the WAV export and the frame-stepped MP4/WebM export so both get
   * identical audio. Returns null for media whose audio cannot be decoded
   * (silent videos, broken files) rather than throwing.
   */
  async decodeAllAudio(
    ctx: BaseAudioContext,
    mediaIds: Iterable<string>,
  ): Promise<Map<string, AudioBuffer | null>> {
    const bufs = new Map<string, AudioBuffer | null>();
    for (const mediaId of mediaIds) {
      if (bufs.has(mediaId)) continue;
      const rec = this.els.get(mediaId);
      let buf: AudioBuffer | null = null;
      try {
        if (rec?.url) {
          const blob = await fetch(rec.url).then((r) => r.blob());
          buf = await ctx.decodeAudioData(await blob.arrayBuffer());
        }
      } catch {
        buf = null;
      }
      bufs.set(mediaId, buf);
    }
    return bufs;
  }

  /**
   * Schedule the whole project's audio into an offline context.
   *
   * This is the audio half of a frame-stepped export. The gains come from
   * `mainClipGain` — the SAME function the preview's clock uses — so a muted
   * clip, a transition crossfade or an extracted-and-muted source behaves
   * identically in the exported file. The previous recorder path sampled a live
   * graph and could not guarantee that.
   *
   * Fades are written with short ramps rather than steps so transitions do not
   * click.
   */
  /** Reversed sample buffers, so a timeline of reversed clips copies each source once. */
  private reverseCache = new Map<string, AudioBuffer>();

  /**
   * Build the reversed version of a source, once per (media, window).
   *
   * The alternative — seeking a <video> backwards every frame — is what made
   * reversed clips silent. Here the samples are flipped in memory and handed to
   * the audio engine as an ordinary buffer, so playback is forward and native on
   * every target: Android WebView, iOS Safari, Electron, desktop browsers.
   *
   * Returns null when there is nothing usable to reverse, and the caller
   * schedules silence for that clip rather than failing the whole export.
   */
  private reverseBuffer(
    off: BaseAudioContext,
    buf: AudioBuffer,
    mediaId: string,
    clip: { in: number; out: number; speed: number },
  ): AudioBuffer | null {
    const win = reverseWindow({
      sourceDuration: buf.duration,
      inPoint: clip.in,
      outPoint: clip.out,
    });
    if (!win) return null;
    const key = `${mediaId}:${win.start.toFixed(3)}:${win.end.toFixed(3)}`;
    const cached = this.reverseCache.get(key);
    if (cached) return cached;
    const channels: Float32Array[] = [];
    for (let i = 0; i < buf.numberOfChannels; i++) channels.push(buf.getChannelData(i));
    const reversed = reverseChannels(channels, buf.sampleRate, win);
    if (!reversed.length || reversed[0].length === 0) return null;
    const out = off.createBuffer(reversed.length, reversed[0].length, buf.sampleRate);
    for (let i = 0; i < reversed.length; i++) out.copyToChannel(reversed[i], i);
    this.reverseCache.set(key, out);
    return out;
  }

  async scheduleOfflineAudio(
    off: BaseAudioContext,
    dest: AudioNode,
    bufs: Map<string, AudioBuffer | null>,
    opts: { from?: number; to?: number; step?: number } = {},
  ): Promise<void> {
    const spans = mainSpans(this.project);
    const from = Math.max(0, opts.from ?? 0);
    const to = Math.min(this.duration(), opts.to ?? this.duration());
    if (to <= from) return;
    // 60 Hz is finer than any visible fade and cheap to schedule.
    const step = Math.max(0.004, opts.step ?? 1 / 60);
    const hasSolo = this.project.tracks.some((t) => t.solo);
    const master = off.createGain();
    master.gain.value = this.project.masterGain ?? 1;
    master.connect(dest);

    const rampedSource = (
      buf: AudioBuffer,
      startAt: number,
      srcOffset: number,
      length: number,
      rate: number,
      gainAt: (localSec: number) => number,
      fxId: AudioFxId = "none",
    ) => {
      const src = off.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = Math.max(0.05, rate);
      const g = off.createGain();
      src.connect(g);
      // One-tap audio effects are built from the SAME recipe the preview uses,
      // on the offline context, so the exported file cannot sound different.
      const fx =
        fxId !== "none"
          ? buildAudioFx(off, fxId, {
              impulse: (sec) => makeImpulse(off, sec),
            })
          : null;
      if (fx) {
        g.connect(fx.input);
        fx.output.connect(master);
      } else {
        g.connect(master);
      }
      // piecewise-constant gain, smoothed with linear ramps
      let last = Math.max(0, Math.min(2, gainAt(0)));
      g.gain.setValueAtTime(last, startAt);
      for (let dt = step; dt < length; dt += step) {
        const v = Math.max(0, Math.min(2, gainAt(dt)));
        if (Math.abs(v - last) > 1e-4) {
          g.gain.linearRampToValueAtTime(v, startAt + dt);
          last = v;
        }
      }
      const dur2 = Math.min(length, buf.duration - srcOffset);
      if (dur2 > 0.001) src.start(startAt, Math.max(0, srcOffset), dur2);
    };

    // --- main track ---
    if (!hasSolo) {
      for (const s of spans) {
        // A reversed clip is no longer skipped here. Its sound is real: the
        // samples are reversed up front (see reverse-audio.ts) and played
        // forwards, which works on every target including a phone, where there
        // is no ffmpeg to do it afterwards.
        if (s.clip.freeze || s.clip.muted || !reverseAudioPlayable(s.clip)) continue;
        if (s.end <= from || s.start >= to) continue;
        const source = bufs.get(s.clip.mediaId);
        if (!source) continue;
        const idx = spans.indexOf(s);
        const nextSpan = idx + 1 < spans.length ? spans[idx + 1] : null;
        const clipDur = Math.max(0.01, s.end - s.start);
        const mainFx = s.clip.audioFx ?? "none";
        // A reversed clip reads from a buffer that is ALREADY backwards, so the
        // read is an ordinary forward read starting at the offset that
        // corresponds to this clip's out-point.
        let buf = source;
        let srcOffset = s.clip.in;
        let bufAudioFx = mainFx;
        let rate = s.clip.speed;
        if (s.clip.reverse) {
          const reversed = this.reverseBuffer(off, source, s.clip.mediaId, s.clip);
          if (!reversed) continue; // nothing decodable in this trim: stay silent
          const win = reverseWindow({
            sourceDuration: source.duration,
            inPoint: s.clip.in,
            outPoint: s.clip.out,
          })!;
          buf = reversed;
          srcOffset = reverseReadOffset(win, s.clip.out);
          // The reversed buffer already ends where the clip ends, so any pitch
          // effect would run it dry. Reversing and pitching together is a
          // combination we do not fake.
          bufAudioFx = "none";
          rate = s.clip.speed;
        }
        const fxRate = audioFxRecipe(bufAudioFx).rate;
        // The main track is ducked by overlay clips that ask for it, exactly
        // as the preview ducks it.
        rampedSource(
          buf,
          Math.max(from, s.start),
          srcOffset,
          clipDur,
          rate * fxRate,
          (dt) =>
            mainClipGain(s.clip, s, nextSpan, s.start + dt, idx > 0) *
            this.duckFactor(s.start + dt),
          bufAudioFx,
        );
      }
    }

    // --- overlay tracks (audio clips and any video with sound) ---
    for (const tr of this.project.tracks) {
      if (tr.hidden) continue;
      // A muted track (or one excluded by another track's solo) is inaudible:
      // schedule nothing rather than a source with a zero gain.
      const trackGain = hasSolo ? (tr.solo ? 1 : 0) : tr.muted ? 0 : 1;
      if (trackGain === 0) continue;
      for (const c of tr.clips) {
        if (!c.mediaId) continue;
        if (c.kind === "text") continue;
        if (c.kind === "video") continue; // sticker video is silent by design
        const start = Math.max(0, c.start);
        const end = start + Math.max(0, c.duration);
        if (end <= from || start >= to) continue;
        const source = bufs.get(c.mediaId);
        if (!source) continue;
        // A reversed audio overlay reads its sound backwards too — same trick as
        // the main track: reverse the samples once, then read forward.
        let buf = source;
        let srcStart = 0;
        let revWindow: { start: number; end: number } | null = null;
        if (c.reverse) {
          revWindow = reverseWindow({
            sourceDuration: source.duration,
            inPoint: 0,
            outPoint: start + Math.max(0, c.duration),
          });
          if (!revWindow) continue;
          const key = `${c.mediaId}:rev:${revWindow.start.toFixed(3)}:${revWindow.end.toFixed(3)}`;
          let cached = this.reverseCache.get(key);
          if (!cached) {
            const chans: Float32Array<ArrayBuffer>[] = [];
            for (let i = 0; i < source.numberOfChannels; i++) chans.push(source.getChannelData(i));
            const flipped = reverseChannels(chans, source.sampleRate, revWindow);
            if (!flipped.length || !flipped[0].length) continue;
            cached = off.createBuffer(flipped.length, flipped[0].length, source.sampleRate);
            for (let i = 0; i < flipped.length; i++) cached.copyToChannel(flipped[i], i);
            this.reverseCache.set(key, cached);
          }
          buf = cached;
          // The clip's own span of source, mirror-imaged inside the window.
          srcStart = Math.max(0, revWindow.end - (start + Math.max(0, c.duration)));
        }
        const vol = Math.max(0, Math.min(1, c.volume ?? 1));
        const fadeIn = Math.max(0, c.fadeIn ?? 0.15);
        const fadeOut = Math.max(0, c.fadeOut ?? 0.15);
        // A pitch effect changes the source rate, so the same clip covers a
        // different amount of source audio. Without this the file would run
        // out of sound (or overrun) compared with the preview.
        const fxId = c.audioFx ?? "none";
        const fxRate = audioFxRecipe(fxId).rate;
        rampedSource(
          buf,
          Math.max(from, start),
          srcStart,
          end - start,
          fxRate,
          (dt) => {
            let v = vol;
            if (fadeIn > 0) v *= Math.min(1, dt / fadeIn);
            if (fadeOut > 0) v *= Math.min(1, (end - start - dt) / fadeOut);
            // Music ducks under a voiceover here too, not just on screen.
            return v * trackGain * this.duckFactor(start + dt);
          },
          fxId,
        );
      }
    }
  }

  /**
   * Export the project's audio as a 16-bit stereo WAV.
   *
   * This used to carry its OWN copy of the mix logic — a second scheduler with
   * its own idea of fades, solos and muted clips. That copy is why audio
   * effects, curves and ducking only ever appeared in the video exports: every
   * fix had to be made twice, and the second time was forgotten.
   *
   * It now renders through `scheduleOfflineAudio`, the same function the MP4
   * and WebM exporters use, so there is exactly one description of what the
   * project sounds like. A change to the mix cannot land in one format only.
   */
  async exportAudioWav(
    onProgress: (p: number) => void,
    opts: { sampleRate?: number; seconds?: number; from?: number; to?: number } = {},
  ): Promise<Blob> {
    const sr = Math.min(48000, Math.max(22050, opts.sampleRate ?? 44100));
    // The whole timeline, with no hidden ceiling. This used to be clamped to
    // 30 minutes, so a longer project exported audio that stopped mid-way with
    // no error — the "part of it just cut off" report.
    const span = exportSpan(opts, this.duration());
    if (!span) throw new Error("Nothing to export — add media first");
    const { from, to } = span;
    const OCtor =
      window.OfflineAudioContext ??
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;
    if (!OCtor) throw new Error("Offline audio rendering isn't available in this browser");

    const frames = Math.ceil((to - from) * sr);
    const off = new OCtor(2, frames, sr);
    onProgress(0.1);

    // Decode every distinct media the timeline references, once.
    const ids = new Set<string>();
    for (const c of this.project.main) ids.add(c.mediaId);
    for (const tr of this.project.tracks)
      for (const c of tr.clips) if (c.mediaId) ids.add(c.mediaId);
    const bufs = await this.decodeAllAudio(off, ids);
    onProgress(0.4);

    await this.scheduleOfflineAudio(off, off.destination, bufs, { from, to });
    onProgress(0.6);

    const rendered = await off.startRendering();
    onProgress(0.9);

    // interleave to stereo 16-bit PCM
    const L = rendered.getChannelData(0);
    const R = rendered.numberOfChannels > 1 ? rendered.getChannelData(1) : L;
    const n = L.length;
    const ab = new ArrayBuffer(44 + n * 4);
    const v = new DataView(ab);
    const tag = (o: number, t: string) => {
      for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i));
    };
    tag(0, "RIFF");
    v.setUint32(4, 36 + n * 4, true);
    tag(8, "WAVE");
    tag(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true);
    v.setUint16(22, 2, true);
    v.setUint32(24, sr, true);
    v.setUint32(28, sr * 4, true);
    v.setUint16(32, 4, true);
    v.setUint16(34, 16, true);
    tag(36, "data");
    v.setUint32(40, n * 4, true);
    let o = 44;
    for (let i = 0; i < n; i++) {
      v.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 32767, true);
      o += 2;
      v.setInt16(o, Math.max(-1, Math.min(1, R[i])) * 32767, true);
      o += 2;
    }
    onProgress(1);
    return new Blob([ab], { type: "audio/wav" });
  }

  /** PNG still of the current frame — instant thumbnail/cover export. */
  /**
   * Render one frame at an arbitrary time, guaranteeing it is real.
   *
   * This is the primitive a frame-stepping (non-real-time) exporter needs: it
   * seeks, waits for the decoder, and only then reports the canvas as valid.
   * The real-time recorder paths cannot use it directly, but the GIF path and
   * any future offline encoder can — and, importantly, it is the same code the
   * tests exercise.
   */
  async renderFrameAt(t: number, budgetMs = 500): Promise<HTMLCanvasElement | null> {
    if (!this.canvas) return null;
    await this.frameReadyAt(t, budgetMs);
    return this.canvas;
  }

  async exportStill(width = 1080): Promise<Blob> {
    if (!this.canvas) throw new Error("Canvas not ready");
    this.draw();
    const base = ASPECTS[this.project.aspect];
    const k = width / base.w;
    const c = document.createElement("canvas");
    c.width = Math.max(2, Math.round(base.w * k));
    c.height = Math.max(2, Math.round(base.h * k));
    const x = c.getContext("2d");
    if (!x) throw new Error("No 2D canvas context");
    x.drawImage(this.canvas, 0, 0, c.width, c.height);
    return new Promise((resolve, reject) =>
      c.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))), "image/png"),
    );
  }

  destroy() {
    this.destroyed = true;
    if (this.pendingDrawRaf !== null) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.pendingDrawRaf);
      this.pendingDrawRaf = null;
    }
    this.drawPending = false;
    this.pause();
    for (const [id, rec] of this.els) {
      this.stopBufSource(id);
      if (rec.videoLoadTimer) window.clearTimeout(rec.videoLoadTimer);
      const e = rec.el as Partial<AudioEl>;
      if (e) e.pause?.();
      if (rec.audioFallback) rec.audioFallback.pause();
      if (rec.url) URL.revokeObjectURL(rec.url);
      (rec.el as HTMLVideoElement).src = "";
    }
    this.els.clear();
    this.chromaCache.clear();
    // Reversed copies of decoded audio can be large (a full copy of the
    // samples); the engine is being thrown away, so drop them with it.
    this.reverseCache.clear();
    // Do not carry a held frame into whatever is drawn next.
    this.lastGoodFrame = null;
    this.missingSince = null;
    this.keyColorCache.clear();
    try {
      void this.audioCtx?.close();
    } catch {
      /* ignore */
    }
    this.audioCtx = null;
  }
}

// ---------------------------------------------------------------------------
// GIF palette mapping (nearest colour in a 256-entry palette)
// ---------------------------------------------------------------------------

function gifIndices(rgba: Uint8ClampedArray, palette: number[], dither: boolean): Uint8Array {
  const px = rgba.length / 4;
  const out = new Uint8Array(px);
  const pal = palette.map((v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff] as const);
  // cache: 15-bit RGB key → palette index (big win on flat frames)
  const cache = new Int16Array(32768).fill(-1);
  for (let i = 0; i < px; i++) {
    const o = i * 4;
    const r = rgba[o];
    const g = rgba[o + 1];
    const b = rgba[o + 2];
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    let best = cache[key];
    if (best < 0) {
      best = 0;
      let bd = Infinity;
      for (let p = 0; p < pal.length; p++) {
        const dr = r - pal[p][0];
        const dg = g - pal[p][1];
        const db = b - pal[p][2];
        // luma-weighted distance looks better than raw RGB to the eye
        const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
        if (d < bd) {
          bd = d;
          best = p;
        }
      }
      cache[key] = best;
    }
    out[i] = best;
    if (dither && i + 1 < px) {
      // cheap 1-neighbour error diffusion on the green channel only (fast)
      const o2 = o + 4;
      const er = (r - pal[best][0]) * 0.5;
      const eb = (b - pal[best][2]) * 0.5;
      rgba[o2] = Math.max(0, Math.min(255, rgba[o2] + er));
      rgba[o2 + 2] = Math.max(0, Math.min(255, rgba[o2 + 2] + eb));
    }
  }
  return out;
}
