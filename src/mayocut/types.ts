// MayoCut — core data model.
import type { AudioFxId } from "./audio-fx";
import type { CurveSet } from "./curves";
import type { FrameGeometry } from "./geometry";
import type { HslSet } from "./hsl";
import type { EaseId, Bezier4 } from "./easings";
import type { CurvePoint } from "./curves";
import type { StickerKind } from "./sticker-kinds";
import { FONT_CATALOGUE, resolveFontCss } from "./fonts";
// Everything lives on the user's device (IndexedDB). No database, no backend.

export type MediaKind = "video" | "image" | "audio";

export interface MediaItem {
  id: string;
  name: string;
  kind: MediaKind;
  size: number; // bytes
  createdAt: number;
  duration?: number; // seconds (video/audio)
  width?: number;
  height?: number;
  thumb?: string; // dataURL, small
  wave?: number[]; // ~128 normalized amplitude bins (audio display)
  rms?: number; // overall root-mean-square level 0..1 (audio)
  isGif?: boolean; // animated sticker (frames decoded from the stored blob)
  gifFrames?: number;
  denoised?: boolean; // audio processed by the RNNoise denoise batch
  unplayable?: boolean; // source media cannot be decoded on this device
  codecHint?: string; // best-effort codec identifier read from the container header
}

export interface FilterAdjust {
  brightness: number; // 100 = neutral
  contrast: number; // 100
  saturation: number; // 100
  hue: number; // 0 degrees
  /** warmth: -100 (cold/blue) .. 100 (warm/amber) — CapCut's "temperature" */
  temperature?: number;
  /** green↔magenta axis: -100 (green) .. 100 (magenta) — CapCut's "tint" */
  tint?: number;
  /** 0..100 — lifts the black point, film-style matte fade */
  fade?: number;
  /** 0..100 — unsharp-mask amount */
  sharpen?: number;
  /** 0..100 — corner darkening */
  vignette?: number;
  /** 0..100 — split-tone teal shadows / orange highlights */
  splitTone?: number;
}

export const DEFAULT_ADJUST: FilterAdjust = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  hue: 0,
  temperature: 0,
  tint: 0,
  fade: 0,
  sharpen: 0,
  vignette: 0,
  splitTone: 0,
};

export type TransitionKind =
  | "none"
  | "crossfade"
  | "fadeblack"
  | "fadewhite"
  | "slideleft"
  | "slideright"
  | "slideup"
  | "slidedown"
  | "wipeleft"
  | "wiperight"
  | "wipeup"
  | "wipedown"
  | "zoom"
  | "blur"
  // --- additional families -------------------------------------------------
  | "wipeleftsoft"
  | "wiperightsoft"
  | "wipeupsoft"
  | "wipedownsoft"
  /** diagonal push: B enters from bottom-right, A exits top-left */
  | "slide"
  // --- the trending set ---------------------------------------------------
  /** white flash between the clips: the beat-drop cut, no softness at all */
  | "flash"
  /** the outgoing frame whips around as the incoming one lands — spin trend */
  | "spin"
  /** digital tearing, chromatic fringes, scan judder */
  | "glitch"
  /** animated film burn: a warm organic edge sweeps the frame */
  | "lightleak"
  /** exposure/pixel-mix dissolve: the luma wipe everyone uses for reveals */
  | "luma"
  /** push in with motion blur then release — the \"smooth zoom\" transition */
  | "zoomblur"
  /** fast lateral whip with heavy blur, in both directions */
  | "whipl"
  | "whipr";

/** Transition families used to group the picker into tabs. */
export type TransitionFamily = "basic" | "slide" | "wipe" | "zoom" | "trend";

export const TRANSITION_FAMILY: Record<TransitionKind, TransitionFamily> = {
  none: "basic",
  crossfade: "basic",
  fadeblack: "basic",
  fadewhite: "basic",
  slideleft: "slide",
  slideright: "slide",
  slideup: "slide",
  slidedown: "slide",
  slide: "slide",
  wipeleft: "wipe",
  wiperight: "wipe",
  wipeup: "wipe",
  wipedown: "wipe",
  wipeleftsoft: "wipe",
  wiperightsoft: "wipe",
  wipeupsoft: "wipe",
  wipedownsoft: "wipe",
  zoom: "zoom",
  blur: "zoom",
  flash: "trend",
  spin: "trend",
  glitch: "trend",
  lightleak: "trend",
  luma: "trend",
  zoomblur: "trend",
  whipl: "trend",
  whipr: "trend",
};

/** Hard-edged or feathered wipe direction, or null when not a wipe. */
export function wipeDir(
  kind: TransitionKind,
): { dir: "left" | "right" | "up" | "down"; soft: boolean } | null {
  switch (kind) {
    case "wipeleft":
      return { dir: "left", soft: false };
    case "wiperight":
      return { dir: "right", soft: false };
    case "wipeup":
      return { dir: "up", soft: false };
    case "wipedown":
      return { dir: "down", soft: false };
    case "wipeleftsoft":
      return { dir: "left", soft: true };
    case "wiperightsoft":
      return { dir: "right", soft: true };
    case "wipeupsoft":
      return { dir: "up", soft: true };
    case "wipedownsoft":
      return { dir: "down", soft: true };
    default:
      return null;
  }
}

export const TRANSITIONS: { id: TransitionKind; name: string }[] = [
  { id: "none", name: "None" },
  { id: "crossfade", name: "Crossfade" },
  { id: "fadeblack", name: "Dip to black" },
  { id: "fadewhite", name: "Dip to white" },
  { id: "slideleft", name: "Push left" },
  { id: "slideright", name: "Push right" },
  { id: "slideup", name: "Push up" },
  { id: "slidedown", name: "Push down" },
  { id: "slide", name: "Diagonal push" },
  { id: "wipeleft", name: "Wipe left" },
  { id: "wiperight", name: "Wipe right" },
  { id: "wipeup", name: "Wipe up" },
  { id: "wipedown", name: "Wipe down" },
  { id: "wipeleftsoft", name: "Soft wipe left" },
  { id: "wiperightsoft", name: "Soft wipe right" },
  { id: "wipeupsoft", name: "Soft wipe up" },
  { id: "wipedownsoft", name: "Soft wipe down" },
  { id: "zoom", name: "Zoom punch" },
  { id: "blur", name: "Blur dissolve" },
  // --- trending family ---------------------------------------------------
  // These are the names creators search for. "Flash" is the beat-drop cut,
  // "spin" and "glitch" are the two most-copied effects on Reels and TikTok,
  // "luma" is the reveal everyone uses for transitions into a new scene.
  { id: "flash", name: "Flash" },
  { id: "spin", name: "Spin" },
  { id: "glitch", name: "Glitch" },
  { id: "lightleak", name: "Light leak" },
  { id: "luma", name: "Luma wipe" },
  { id: "zoomblur", name: "Smooth zoom" },
  { id: "whipl", name: "Whip left" },
  { id: "whipr", name: "Whip right" },
];

export function isDipTo(kind: TransitionKind): "black" | "white" | null {
  if (kind === "fadeblack") return "black";
  if (kind === "fadewhite") return "white";
  return null;
}

/**
 * Animation values that can be keyframed on a clip (all clips).
 * x / y are fractions of the canvas (-1..1), scale 0.2..2 (1 = neutral),
 * rotation in degrees, opacity 0..1.
 */
export interface AnimValues {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

export const DEFAULT_ANIM: AnimValues = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };

/** A keyframe: full animation snapshot at clip-local timeline seconds. */
export interface Keyframe {
  at: number; // seconds relative to the clip start
  v: AnimValues;
  /**
   * Easing applied to the segment *after* this keyframe — the same model CapCut
   * and Kdenlive use, where the curve belongs to the outgoing side. Absent
   * means linear, which is what every keyframe written before easing existed
   * is, so old projects interpolate exactly as they did.
   */
  ease?: EaseId;
  /** Control points for `ease: "custom"`. */
  bez?: Bezier4;
}

/**
 * Per-property multi-point curves, keyed by property id (see property-curves.ts).
 *
 * Deliberately NOT called `curves`: that name is already taken on MainClip for
 * the RGB tone-curve set. A keyframe is a *snapshot* of every animatable value
 * at one instant, which forces them to move together; a property curve is one
 * value over time, so properties can be shaped independently — which is what a
 * CapCut-style graph editor draws.
 */
export type PropCurves = Record<string, CurvePoint[]>;

/** Built-in motion effects applied to a main clip (deterministic, offline). */
export type EffectId =
  | "none"
  | "zoom-pulse"
  | "heartbeat"
  | "shake"
  | "spin"
  | "glitch"
  | "flash-in"
  | "blur-in"
  | "vhs"
  | "zoom-out"
  | "pan-left"
  | "pan-right"
  | "tilt-up"
  | "kenburns"
  | "pulse-color"
  | "sway"
  // --- second wave -------------------------------------------------------
  // REMOVED: tilt-down, roll, float(kept), breathe, dolly-in, dolly-out,
  // tilt-shift, sway. Each of these was measured (scripts/effect-diversity.mjs)
  // to move the picture in the SAME WAY as another entry — "roll" was "spin"
  // at a different speed, "tilt-down" was "drift-down", and so on. A grid of
  // 36 names where 12 are re-scaled duplicates is why the catalogue read as
  // "they all look similar".
  /** kept: its horizontal surge is slow and large, unlike every other entry */
  | "sway"
  | "float"
  | "jitter"
  | "whip-left"
  | "whip-right"
  | "earthquake"
  | "orbit"
  // --- third wave: the effects creators reach for by name ---------------
  /** motion blur on movement, the single most-requested "make it smooth" fix */
  | "motion-blur"
  /** soft bloom over the highlights, for text and product shots */
  | "glow"
  /** chromatic aberration: RGB pulled apart at the frame edges */
  | "chroma"
  /** light rays through the frame, catches dust and windows */
  | "light-rays"
  // --- fourth wave: REPLACEMENTS ----------------------------------------
  // These are not motion presets. The fifteen entries above were all scale /
  // rotate / translate with different numbers; these change what the picture
  // LOOKS LIKE. Built to replace the duplicates one-for-one, so the catalogue
  // is no smaller and every entry earns its place.
  /** the frame drains to a single flat colour, then colour floods back in */
  | "color-freeze"
  /** unlit neon contour tracing the edges of whatever is in frame */
  | "neon-edge"
  /** rising heat shimmer that warps the picture vertically */
  | "heat-haze"
  /** a ring of distortion expanding from the centre, like an impact */
  | "shockwave"
  /** concentric ripples spreading from the middle of the frame */
  | "ripple"
  /** shards of the frame sliding out of alignment */
  | "glass"
  /** ordered 1-bit dithering: the full retro-computer look */
  | "dither"
  /** newspaper halftone dots, with a slow rosette drift */
  | "halftone"
  /** inverted luminance with glowing edges — the "scanner" look */
  | "xray"
  /** hard on/off light flicker, cut to a tempo, not a sine wave */
  | "strobe"
  /** rows of the picture pushed sideways by a moving noise field */
  | "displace"
  /** left half and right half drift apart into a mirrored double */
  | "mirror-world"
  // --- ours, not theirs --------------------------------------------------
  /** VELOCITY HYPE: real speed acceleration through the middle of the clip,
   *  with directional blur tied to the ramp, then a hard landing back at 1x.
   *  This is the "velocity edit" that dominates short-form, done as a genuine
   *  time warp rather than a zoom pretending to be speed. */
  | "hype-ramp"
  /** AURA PULSE: a breathing bloom that swells and collapses on a fixed
   *  tempo, over a subtle colour wash that moves with it. */
  | "aura-pulse"
  /** GLOW-UP: the frame resolves from soft-focus + desaturated into a sharp,
   *  saturated reveal, with a light streak sweeping across the transition. */
  | "glow-up";

export const EFFECTS: { id: EffectId; name: string }[] = [
  { id: "none", name: "None" },
  { id: "zoom-pulse", name: "Zoom pulse" },
  { id: "heartbeat", name: "Heartbeat" },
  { id: "shake", name: "Shake" },
  { id: "spin", name: "Spin" },
  { id: "glitch", name: "Glitch" },
  { id: "flash-in", name: "Flash in" },
  { id: "blur-in", name: "Blur in" },
  { id: "vhs", name: "VHS" },
  { id: "zoom-out", name: "Zoom out" },
  { id: "pan-left", name: "Pan left" },
  { id: "pan-right", name: "Pan right" },
  { id: "tilt-up", name: "Tilt up" },
  { id: "kenburns", name: "Ken Burns (slow drift)" },
  { id: "pulse-color", name: "Color pulse" },
  { id: "sway", name: "Sway" },
  { id: "float", name: "Float" },
  { id: "jitter", name: "Jitter" },
  { id: "whip-left", name: "Whip pan left" },
  { id: "whip-right", name: "Whip pan right" },
  { id: "earthquake", name: "Earthquake" },
  { id: "orbit", name: "Orbit" },
  // --- third wave --------------------------------------------------------
  { id: "motion-blur", name: "Motion blur" },
  { id: "glow", name: "Glow" },
  { id: "chroma", name: "Chromatic" },
  { id: "light-rays", name: "Light rays" },
  // --- fourth wave: replacements for the duplicates ----------------------
  { id: "color-freeze", name: "Color freeze" },
  { id: "neon-edge", name: "Neon edge" },
  { id: "heat-haze", name: "Heat haze" },
  { id: "shockwave", name: "Shockwave" },
  { id: "ripple", name: "Ripple" },
  { id: "glass", name: "Glass shards" },
  { id: "dither", name: "Dither" },
  { id: "halftone", name: "Halftone" },
  { id: "xray", name: "X-ray" },
  { id: "strobe", name: "Strobe" },
  { id: "displace", name: "Displace" },
  { id: "mirror-world", name: "Mirror world" },
  // --- ours --------------------------------------------------------------
  { id: "hype-ramp", name: "Hype ramp" },
  { id: "aura-pulse", name: "Aura pulse" },
  { id: "glow-up", name: "Glow-up" },
];

/** Effect grouping for the Effects tab. */
export type EffectFamily = "camera" | "motion" | "impact" | "retro";

export const EFFECT_FAMILY: Record<EffectId, EffectFamily> = {
  none: "camera",
  "zoom-pulse": "motion",
  heartbeat: "motion",
  shake: "impact",
  spin: "camera",
  glitch: "retro",
  "flash-in": "impact",
  "blur-in": "motion",
  vhs: "retro",
  "zoom-out": "camera",
  "pan-left": "motion",
  "pan-right": "motion",
  "tilt-up": "motion",
  kenburns: "camera",
  "pulse-color": "motion",
  sway: "motion",
  float: "motion",
  jitter: "motion",
  "whip-left": "motion",
  "whip-right": "motion",
  earthquake: "impact",
  orbit: "camera",
  "motion-blur": "motion",
  glow: "retro",
  chroma: "retro",
  "light-rays": "retro",
  // replacements: the texture family, where the picture itself changes
  "color-freeze": "impact",
  "neon-edge": "retro",
  "heat-haze": "motion",
  shockwave: "impact",
  ripple: "motion",
  glass: "impact",
  dither: "retro",
  halftone: "retro",
  xray: "retro",
  strobe: "impact",
  displace: "motion",
  "mirror-world": "motion",
  // ours
  "hype-ramp": "impact",
  "aura-pulse": "retro",
  "glow-up": "camera",
};

/**
 * A drawable speed curve point. `at` is normalised position through the source
 * segment (0..1), `v` is the playback speed there. Points are sorted by `at`;
 * the curve is linearly interpolated between them.
 */
export interface SpeedPoint {
  at: number; // 0..1 through the clip's source range
  v: number; // speed multiplier at that point
}

export interface MainClip {
  id: string;
  mediaId: string;
  in: number; // source in-point (seconds)
  out: number; // source out-point (seconds)
  speed: number; // 0.25 .. 4
  rampTo?: number; // optional: linearly ramp speed → rampTo across the clip (speed ramp)
  /** drawable multi-point speed curve; overrides `speed` / `rampTo` when ≥2 points */
  curve?: SpeedPoint[];
  reverse: boolean; // play the source segment backwards, sound included
  /** frozen frame: the source position is fixed at `in` and the clip holds it */
  freeze?: boolean;
  filter: string; // preset id
  lut?: string; // LUT name (built-in or imported .cube)
  effect?: EffectId; // motion effect
  adjust: FilterAdjust;
  /** tone / RGB curves, applied after the grade in the same pixel pass */
  curves?: CurveSet;
  /** per-colour-range HSL (CapCut's "HSL" panel) */
  hsl?: HslSet;
  volume: number; // 0..1
  muted: boolean;
  transitionIn: TransitionKind;
  transitionDur: number; // seconds
  keyframes?: Keyframe[];
  /** independent per-property curves (multi-point graph editor) */
  propCurves?: PropCurves;
  /** how the source fills the canvas: cover (crop), contain (letterbox), blur-fill */
  fit?: FrameFit;
  /**
   * Crop / transform: anchor, crop aspect, zoom and rotation.
   *
   * Absent means "behave exactly as before" — centred cover fit — so every
   * project saved before this existed keeps rendering identically.
   */
  frame?: FrameGeometry;
  flipX?: boolean;
  flipY?: boolean;
  /** equaliser-style voice shaping, dB-ish -1..1 offsets */
  voice?: VoiceShape;
  /** one-tap audio effect (echo, chipmunk, cave…), applied in preview AND export */
  audioFx?: AudioFxId;
}

export type FrameFit = "cover" | "contain" | "blur";

/** Cheap treble/bass/mid shaping applied per clip (biquad chain in WebAudio). */
export interface VoiceShape {
  low?: number; // -1..1 low shelf gain
  mid?: number; // -1..1 peaking gain
  high?: number; // -1..1 high shelf gain
}

export type OverlayKind =
  | "text"
  | "image"
  | "video"
  | "audio"
  /**
   * Adjustment layer (CapCut's "Adjustment", Kdenlive's effect clip).
   *
   * Not media: a transparent band on the timeline whose grade is applied to the
   * clips UNDER it for its duration. It is the difference between grading eight
   * clips one by one and laying one band over the sequence — and between eight
   * copies of a numeric grade that drift apart and one that cannot.
   *
   * Only `adjust` (and an optional look) are read; there is no picture of its
   * own, so it draws nothing except its grade.
   */
  | "adjustment";
export type TextPos = "tl" | "tc" | "tr" | "ml" | "mc" | "mr" | "bl" | "bc" | "br";
export type TextAnim =
  | "none"
  | "fade"
  | "slideup"
  | "slideleft"
  | "typewriter"
  | "karaoke"
  | "bounce"
  | "kenburns"
  | "neon"
  | "zoom-in"
  | "rise"
  | "wipe-in"
  // --- second wave -------------------------------------------------------
  | "pop"
  | "drop-in"
  | "swing"
  | "blur-in"
  | "tracking-in"
  | "flip"
  | "skew-in"
  | "wave";

export const TEXT_ANIMS: { id: TextAnim; name: string }[] = [
  { id: "none", name: "None" },
  { id: "fade", name: "Fade" },
  { id: "slideup", name: "Slide up" },
  { id: "typewriter", name: "Typewriter" },
  { id: "karaoke", name: "Karaoke" },
  { id: "bounce", name: "Bounce in" },
  { id: "kenburns", name: "Ken Burns" },
  { id: "neon", name: "Neon pulse" },
  { id: "zoom-in", name: "Zoom in" },
  { id: "slideleft", name: "Slide from left" },
  { id: "rise", name: "Rise + fade" },
  { id: "wipe-in", name: "Wipe in" },
  { id: "pop", name: "Pop" },
  { id: "drop-in", name: "Drop in" },
  { id: "swing", name: "Swing" },
  { id: "blur-in", name: "Blur in" },
  { id: "tracking-in", name: "Tracking in" },
  { id: "flip", name: "Flip in" },
  { id: "skew-in", name: "Skew in" },
  { id: "wave", name: "Wave" },
];

/** Text animation grouping for the Animation picker. */
export type TextAnimFamily = "in" | "loop" | "kinetic" | "style";

export const TEXT_ANIM_FAMILY: Record<TextAnim, TextAnimFamily> = {
  none: "in",
  fade: "in",
  slideup: "in",
  slideleft: "in",
  bounce: "in",
  "zoom-in": "in",
  rise: "in",
  "wipe-in": "in",
  pop: "in",
  "drop-in": "in",
  "blur-in": "in",
  flip: "in",
  "skew-in": "in",
  swing: "in",
  kenburns: "loop",
  neon: "loop",
  wave: "loop",
  typewriter: "kinetic",
  karaoke: "kinetic",
  "tracking-in": "kinetic",
};

/**
 * Text fonts — re-exported from fonts.ts, which is the single source of truth.
 *
 * Kept as `FONTS` in this shape because the canvas, the export and the picker
 * all read it; `fontCss` now also resolves imported families, which it did not
 * before (an imported font rendered as the default).
 */
export const FONTS: { id: string; name: string; css: string }[] = FONT_CATALOGUE.map(
  ({ id, name, css }) => ({ id, name, css }),
);

/**
 * One-tap text looks (CapCut's "text styles"). Each is a pure patch on the
 * text clip, so applying another one never leaves stray settings behind.
 */
export const TEXT_PRESETS: { name: string; patch: Partial<OverlayClip> }[] = [
  {
    name: "Clean white",
    patch: {
      color: "#ffffff",
      bg: "",
      bold: true,
      stroke: 0,
      shadow: 0.6,
      upper: false,
      tracking: 0,
      underline: false,
      italic: false,
    },
  },
  {
    name: "Caption box",
    patch: {
      color: "#ffffff",
      bg: "rgba(0,0,0,0.62)",
      bold: true,
      stroke: 0,
      shadow: 0.2,
      radius: 35,
      tracking: 0,
    },
  },
  {
    name: "Bold outline",
    patch: {
      color: "#ffffff",
      bg: "",
      bold: true,
      stroke: 8,
      strokeColor: "#000000",
      shadow: 0.3,
      upper: true,
      tracking: 2,
    },
  },
  {
    name: "Neon glow",
    patch: {
      color: "#22d3ee",
      bg: "",
      bold: true,
      stroke: 0,
      shadow: 0.9,
      anim: "neon",
      tracking: 3,
    },
  },
  {
    name: "Title card",
    patch: {
      color: "#ffffff",
      bg: "",
      bold: true,
      upper: true,
      tracking: 12,
      shadow: 0.7,
      size: 110,
      anim: "rise",
    },
  },
  {
    name: "Yellow pop",
    patch: {
      color: "#facc15",
      bg: "#111827",
      bold: true,
      stroke: 0,
      radius: 12,
      upper: true,
      anim: "bounce",
    },
  },
  {
    name: "Editorial serif",
    patch: {
      color: "#f8fafc",
      font: "serif",
      bold: false,
      italic: true,
      bg: "",
      shadow: 0.4,
      size: 84,
    },
  },
  {
    name: "Typewriter",
    patch: {
      color: "#ffffff",
      font: "mono",
      bg: "",
      bold: false,
      anim: "typewriter",
      stroke: 0,
      shadow: 0.3,
    },
  },
  {
    name: "Underline key",
    patch: { color: "#ffffff", bg: "", bold: true, underline: true, stroke: 0, anim: "slideup" },
  },
  {
    name: "Label chip",
    patch: {
      color: "#ffffff",
      bg: "#0ea5e9",
      bold: true,
      radius: 100,
      upper: true,
      tracking: 6,
      size: 44,
    },
  },
  // --- second wave: social-native looks (CapCut sells these as "Styles") ---
  {
    name: "TikTok white",
    patch: {
      color: "#ffffff",
      bg: "",
      bold: true,
      stroke: 6,
      strokeColor: "#000000",
      shadow: 0.9,
      upper: false,
      anim: "pop",
    },
  },
  {
    name: "Yellow bar",
    patch: {
      color: "#111111",
      bg: "#ffe14d",
      bold: true,
      radius: 6,
      shadow: 0,
      upper: true,
      tracking: 1,
    },
  },
  {
    name: "Pink sticker",
    patch: {
      color: "#ffffff",
      bg: "#ff3d81",
      bold: true,
      radius: 60,
      shadow: 0.5,
      upper: true,
      anim: "bounce",
    },
  },
  {
    name: "Mint chip",
    patch: {
      color: "#04241c",
      bg: "#5eead4",
      bold: true,
      radius: 50,
      shadow: 0,
      upper: true,
    },
  },
  {
    name: "Gradient-ish glow",
    patch: {
      color: "#a78bfa",
      bg: "",
      bold: true,
      stroke: 0,
      shadow: 1,
      anim: "neon",
      upper: true,
    },
  },
  {
    name: "Subtitle line",
    patch: {
      color: "#ffffff",
      bg: "rgba(0,0,0,0.45)",
      bold: false,
      radius: 12,
      size: 34,
      pos: "bc",
      shadow: 0.4,
    },
  },
  {
    name: "Headline split",
    patch: {
      color: "#ffffff",
      bg: "",
      bold: true,
      upper: true,
      size: 96,
      tracking: 6,
      align: "left",
      pos: "ml",
      anim: "tracking-in",
      shadow: 0.7,
    },
  },
  {
    name: "Retro chrome",
    patch: {
      color: "#fde68a",
      bg: "",
      bold: true,
      stroke: 4,
      strokeColor: "#7c2d12",
      shadow: 0.8,
      italic: true,
      upper: true,
      anim: "swing",
    },
  },
  {
    name: "Notebook",
    patch: {
      color: "#1e293b",
      bg: "#fef9c3",
      bold: false,
      radius: 4,
      underline: true,
      shadow: 0,
      italic: true,
    },
  },
  {
    name: "News lower third",
    patch: {
      color: "#ffffff",
      bg: "#b91c1c",
      bold: true,
      radius: 0,
      upper: true,
      align: "left",
      pos: "bl",
      tracking: 1,
      anim: "slideleft",
    },
  },
];

export function fontCss(id?: string, imported?: { id: string; family: string }[]): string {
  return resolveFontCss(id, imported);
}

export type BlendMode =
  "normal" | "multiply" | "screen" | "overlay" | "lighten" | "darken" | "difference";

export type MaskShape = "none" | "spotlight" | "bar" | "line";

/** Word-level timing for karaoke text (clip-local seconds). */
export interface TextWord {
  t: number; // start of the word (clip-local)
  text: string;
}

/** Audio FX for an overlay audio clip (WebAudio, also applied in export). */
export interface AudioFx {
  reverb?: number; // 0..1 wet amount
  echo?: number; // 0..1 wet amount
  pitch?: number; // semitones, -12..+12 (clips ≤ 120 s)
}

export interface OverlayClip {
  id: string;
  kind: OverlayKind;
  mediaId?: string; // image / video / audio
  start: number; // timeline seconds
  duration: number;
  /** Source time of the left edge for trimmed audio/video overlays. */
  sourceOffset?: number;
  /**
   * Adjustment bands only: the grade applied to everything underneath, and an
   * optional look. Reusing the main clip's grade type (rather than a parallel
   * one) is deliberate — it means a band and a manually graded clip cannot
   * diverge, and the inspector can share its controls.
   */
  adjust?: FilterAdjust;
  // (an adjustment band reuses the existing `filter` field for its look)
  // text
  text?: string;
  size?: number; // px at 1080 reference height
  color?: string;
  bg?: string; // css color or "" for none
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** text outline (px at 1080 reference height), 0 = none */
  stroke?: number;
  strokeColor?: string;
  /** drop shadow strength 0..1 (default 0.5 = the classic soft shadow) */
  shadow?: number;
  /** letter spacing in px (1080 reference height) */
  tracking?: number;
  /** line height multiplier (default 1.18) */
  leading?: number;
  /** force uppercase rendering */
  upper?: boolean;
  /** corner radius of the background pill, in px */
  radius?: number;
  align?: "left" | "center" | "right";
  opacity?: number; // 0..1 base opacity for text
  font?: string; // FONTS id
  pos?: TextPos;
  anim?: TextAnim;
  /**
   * Which flavour of "sticker" this text overlay is, when it came from the
   * sticker panel. A Unicode emoji and a drawn shape like "★" are both
   * Extended_Pictographic, so a regex cannot tell them apart — the picker
   * records the answer instead of guessing later. Absent = plain text.
   */
  sticker?: StickerKind;
  words?: TextWord[]; // per-word timing (karaoke)
  // image / video overlay
  scale?: number; // fraction of canvas width (0.05..1.2)
  x?: number; // -1..1 fraction of center
  y?: number;
  rot?: number; // degrees
  flipX?: boolean;
  flipY?: boolean;
  chroma?: boolean; // green-screen keying (video/image overlays)
  chromaTol?: number; // key tolerance 10..255 (default 90)
  blend?: BlendMode; // compositing mode for image/video overlays
  mask?: MaskShape; // shape mask (spotlight / bar / line)
  // video/image overlay framing
  fit?: FrameFit;
  /** video-overlay playback speed */
  speed?: number;
  /** play the overlay's footage and sound backwards */
  reverse?: boolean;
  /** loop the sticker's footage when the clip is longer than the source */
  loop?: boolean;
  /** duck other audio while this clip plays (music bed under a voiceover) */
  duck?: number; // 0..1 how much to duck, 0 = off
  // audio
  volume?: number; // 0..1
  fadeIn?: number; // seconds (default 0.15)
  fadeOut?: number; // seconds (default 0.15)
  fx?: AudioFx; // reverb / echo / pitch
  /** one-tap audio effect (telephone, chipmunk, cave…), applied in preview AND export */
  audioFx?: AudioFxId;
  filter?: string;
  keyframes?: Keyframe[];
  /** independent per-property curves (multi-point graph editor) */
  propCurves?: PropCurves;
}

export interface OverlayTrack {
  id: string;
  name: string;
  clips: OverlayClip[];
  /** audio tracks: mute / solo; any track: hidden (visibility toggle) */
  muted?: boolean;
  solo?: boolean;
  hidden?: boolean;
}

export type AspectId = "9:16" | "1:1" | "4:5" | "16:9" | "4:3" | "3:4" | "21:9" | "2:3";

export interface AspectDef {
  w: number;
  h: number;
  label: string;
  /** short platform hint shown in pickers */
  hint?: string;
}

export const ASPECTS: Record<AspectId, AspectDef> = {
  "9:16": { w: 1080, h: 1920, label: "9:16 · Reels / Shorts", hint: "TikTok, Reels, Shorts" },
  "1:1": { w: 1080, h: 1080, label: "1:1 · Square", hint: "Feed posts, LinkedIn" },
  "4:5": { w: 1080, h: 1350, label: "4:5 · Portrait feed", hint: "Instagram feed" },
  "16:9": { w: 1920, h: 1080, label: "16:9 · Landscape", hint: "YouTube, desktop" },
  "4:3": { w: 1440, h: 1080, label: "4:3 · Classic", hint: "Older TV, presentations" },
  "3:4": { w: 1080, h: 1440, label: "3:4 · Vertical", hint: "Pinterest, tablets" },
  "21:9": { w: 2560, h: 1080, label: "21:9 · Cinematic", hint: "Film bars, widescreen" },
  "2:3": { w: 1080, h: 1620, label: "2:3 · Tall portrait", hint: "Prints, flyers" },
};

export const ASPECT_ORDER: AspectId[] = ["9:16", "4:5", "1:1", "16:9", "3:4", "4:3", "2:3", "21:9"];

/** Aspect ratio as a number (w/h). */
export function aspectRatio(a: AspectId): number {
  const d = ASPECTS[a] ?? ASPECTS["9:16"];
  return d.w / d.h;
}

export interface ExportPreset {
  fps: number;
  kbps: number;
  scale: 1 | 2;
}

export interface Project {
  id: string;
  name: string;
  aspect: AspectId;
  main: MainClip[];
  tracks: OverlayTrack[]; // fixed 3: text, overlay, audio
  createdAt: number;
  updatedAt: number;
  thumb?: string; // dataURL
  sourceTemplate?: string; // template name when created from a template
  missingMedia?: string[]; // media ids still unmatched after template remap
  /** remembered export settings (CapCut remembers per draft) */
  exportPreset?: ExportPreset;
  /** canvas background behind letterboxed footage */
  background?: string; // css color, default "#000"
  /** beat markers (timeline seconds) drawn on the ruler */
  beats?: number[];
  /** master audio gain 0..2 (1 = neutral) */
  masterGain?: number;
  /** ducking amount applied to music under a voiceover 0..1 */
  duckAmount?: number;
  /** on-device imported fonts (ids stored in IndexedDB font store) */
  fonts?: { id: string; family: string; name: string }[];
}

export interface UserTemplate {
  id: string;
  name: string;
  desc: string;
  aspect: AspectId;
  createdAt: number;
  project?: Project; // serialized project (kind "project"); media remapped by file name on open
  thumb?: string; // dataURL
  // --- pack extension (v0.2) ---
  kind?: "project" | "enhance"; // default "project"
  packName?: string; // originating template pack
  swatch?: string; // css gradient for the gallery card
  enhance?: EnhanceOp[]; // declarative ops applied to a chosen project (kind "enhance")
}

// ---------------------------------------------------------------------------
// Template packs (v0.2) — shareable JSON, no media blobs, fully offline.
// ---------------------------------------------------------------------------

export type EnhanceOp =
  | { op: "aspect"; value: AspectId }
  | { op: "filter"; value: string } // apply preset to every main clip
  | { op: "adjust"; value: Partial<FilterAdjust> } // merge into every main clip
  | { op: "transition"; value: TransitionKind; dur: number } // every clip after the first
  | { op: "add-text"; track: "t_text"; clip: Omit<OverlayClip, "id"> }
  | { op: "speed"; value: number }; // every main clip

export interface PackTemplate {
  id: string;
  name: string;
  desc: string;
  aspect: AspectId;
  swatch?: string;
  kind: "project" | "enhance";
  project?: Project; // for kind "project" (media matched by file name on open)
  enhance?: EnhanceOp[]; // for kind "enhance"
}

export interface TemplatePack {
  format: "mayocut-pack";
  version: 1;
  name: string;
  desc: string;
  templates: PackTemplate[];
}

export interface ExportItem {
  id: string;
  name: string;
  size: number;
  createdAt: number;
  mime: string;
}

export function uid(prefix = "id"): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyTracks(): OverlayTrack[] {
  return [
    { id: "t_text", name: "Text", clips: [] },
    { id: "t_overlay", name: "Overlay", clips: [] },
    { id: "t_audio", name: "Audio", clips: [] },
    { id: "t_adjust", name: "Adjustment", clips: [] },
  ];
}

export function newProject(name: string, aspect: AspectId): Project {
  const now = Date.now();
  return {
    id: uid("prj"),
    name,
    aspect,
    main: [],
    tracks: emptyTracks(),
    createdAt: now,
    updatedAt: now,
  };
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Speed curves are clamped to a sane range and sorted; bad data degrades safely. */
export function speedCurveOf(c: MainClip): SpeedPoint[] | null {
  // The effect's own curve wins: Hype ramp IS a speed warp, and letting a
  // hand-drawn curve override it would leave the effect doing nothing while
  // still being selected in the UI.
  const raw = effectSpeedCurve(c) ?? c.curve;
  if (!raw || raw.length < 2) return null;
  const pts = raw
    .filter((p) => Number.isFinite(p.at) && Number.isFinite(p.v))
    .map((p) => ({ at: clamp(p.at, 0, 1), v: clamp(p.v, 0.05, 16) }))
    .sort((a, b) => a.at - b.at);
  if (pts.length < 2) return null;
  // force the curve to span the whole segment so the maths stays total
  if (pts[0].at > 0) pts.unshift({ at: 0, v: pts[0].v });
  if (pts[pts.length - 1].at < 1) pts.push({ at: 1, v: pts[pts.length - 1].v });
  return pts;
}

/** Speed at normalised source position `x` (0..1) for a clip. */
/** A finite, usable speed. Guards legacy/imported clips with no `speed`. */
function safeSpeed(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.max(0.05, Math.min(100, n));
}

export function speedAt(c: MainClip, x: number): number {
  const curve = speedCurveOf(c);
  if (curve) {
    const u = clamp(x, 0, 1);
    for (let i = 1; i < curve.length; i++) {
      const a = curve[i - 1];
      const b = curve[i];
      if (u <= b.at) {
        const span = b.at - a.at;
        if (span < 1e-9) return b.v;
        return a.v + ((b.v - a.v) * (u - a.at)) / span;
      }
    }
    return curve[curve.length - 1].v;
  }
  const v0 = safeSpeed(c.speed);
  const v1 = c.rampTo != null ? safeSpeed(c.rampTo) : v0;
  return v0 + (v1 - v0) * clamp(x, 0, 1);
}

/**
 * Exact source distance travelled after `tau` seconds of playback.
 *
 * For a piecewise-linear speed curve v(x) the travel time over one linear
 * segment is ∫ L·dx / (a + k·(x − xa)) = (L/k)·ln(vb/va) — the same closed form
 * the single-ramp case used, so a two-point curve is bit-identical to the old
 * `rampTo` maths.
 */
function distanceAfter(c: MainClip, L: number, tau: number): number {
  if (tau <= 0) return 0;
  const curve = speedCurveOf(c);
  if (!curve) {
    const v0 = safeSpeed(c.speed);
    const v1 = c.rampTo != null ? safeSpeed(c.rampTo) : v0;
    if (Math.abs(v1 - v0) < 1e-9) return Math.min(L, tau * v0);
    const k = (v1 - v0) / L;
    return clamp((v0 / k) * (Math.exp(k * tau) - 1), 0, L);
  }
  const seg = (i: number) => ({
    a: curve[i].v,
    b: curve[i + 1].v,
    x0: curve[i].at,
    x1: curve[i + 1].at,
  });
  /** seconds needed to sweep one segment */
  const segTime = (g: { a: number; b: number; x0: number; x1: number }) => {
    const w = (g.x1 - g.x0) * L;
    if (w < 1e-9) return 0;
    if (Math.abs(g.b - g.a) < 1e-9) return w / g.a;
    return (w / (g.b - g.a)) * Math.log(g.b / g.a);
  };
  let left = tau;
  for (let i = 0; i < curve.length - 1; i++) {
    const g = seg(i);
    const dt = segTime(g);
    if (left <= dt || i === curve.length - 2) {
      const w = (g.x1 - g.x0) * L;
      const k = (g.b - g.a) / Math.max(1e-9, w);
      let x;
      if (Math.abs(k) < 1e-9) x = left * g.a;
      else x = (g.a / k) * (Math.exp(k * left) - 1);
      return clamp(g.x0 * L + Math.min(w, x), 0, L);
    }
    left -= dt;
  }
  return L;
}

/** Inverse of `distanceAfter`: timeline seconds needed to travel `x` source units. */
function timeForDistance(c: MainClip, L: number, x: number): number {
  const curve = speedCurveOf(c);
  if (!curve) {
    const v0 = safeSpeed(c.speed);
    const v1 = c.rampTo != null ? safeSpeed(c.rampTo) : v0;
    if (Math.abs(v1 - v0) < 1e-9) return x / v0;
    const k = (v1 - v0) / L;
    return Math.log((k * x) / v0 + 1) / k;
  }
  let t = 0;
  for (let i = 0; i < curve.length - 1; i++) {
    const g = { a: curve[i].v, b: curve[i + 1].v, x0: curve[i].at, x1: curve[i + 1].at };
    const w = (g.x1 - g.x0) * L;
    const k = (g.b - g.a) / Math.max(1e-9, w);
    if (x <= g.x1 * L || i === curve.length - 2) {
      const dx = clamp(x - g.x0 * L, 0, w);
      if (Math.abs(k) < 1e-9) return t + dx / g.a;
      return t + Math.log((k * dx) / g.a + 1) / k;
    }
    // whole segment consumed
    t += Math.abs(k) < 1e-9 ? w / g.a : (w / (g.b - g.a)) * Math.log(g.b / g.a);
  }
  return t;
}

/**
 * The speed curve the Hype ramp effect implies, or null for any other clip.
 *
 * Hype ramp is ours, and it is the one effect here that is a real TIME warp
 * rather than a zoom that pretends to be speed. It overwrites the clip's curve
 * instead of layering another motion on top, so the audio, the frame seeking and
 * the export all follow the same warp — a fake version (blurring and scaling)
 * would drift out of sync with the sound the moment the ramp started.
 *
 * Shape: 1x → 0.55x (the wind-up) → 3.4x (the hit) → 1x (the landing). The
 * landing is short and hard because that is what the trend actually looks like;
 * an eased-out decay reads as slow motion, not impact.
 */
export const HYPE_RAMP_CURVE: SpeedPoint[] = [
  { at: 0, v: 1 },
  { at: 0.16, v: 0.55 },
  { at: 0.34, v: 1.15 },
  { at: 0.58, v: 3.4 },
  { at: 0.86, v: 1.35 },
  { at: 1, v: 1 },
];

export function effectSpeedCurve(c: MainClip): SpeedPoint[] | null {
  return c.effect === "hype-ramp" ? HYPE_RAMP_CURVE : null;
}

export function mainClipDuration(c: MainClip): number {
  // Never return NaN: it poisons the transport clock, the seek maths and
  // playbackRate (which browsers silently ignore when NaN).
  const srcIn = Number.isFinite(c.in) ? c.in : 0;
  const srcOut = Number.isFinite(c.out) ? c.out : Math.max(srcIn + 0.1, srcIn + 5);
  if (c.freeze) return Math.max(0.1, srcOut - srcIn); // held frame length
  const L = Math.max(0, srcOut - srcIn);
  if (L <= 0) return 0.1;
  const d = timeForDistance(c, L, L);
  return Number.isFinite(d) && d > 0 ? Math.max(0.1, d) : Math.max(0.1, L / safeSpeed(c.speed));
}

/**
 * Source position for clip-local timeline time (handles reverse, speed ramp and
 * a drawable speed curve). Inverse of the duration integral — closed form.
 */
export function mainSrcAt(c: MainClip, localT: number): number {
  if (c.freeze) return c.in + 1 / 60; // a single held frame
  const L = Math.max(1e-6, c.out - c.in);
  const dur = mainClipDuration(c);
  const tau = clamp(localT, 0, dur);
  const x = clamp(distanceAfter(c, L, tau), 0, L);
  return c.reverse ? c.out - x : c.in + x;
}

/** Playback rate to apply to the media element at clip-local time. */
export function mainRateAt(c: MainClip, localT: number): number {
  if (c.freeze || c.reverse) return 1;
  const L = Math.max(1e-6, c.out - c.in);
  const src = mainSrcAt(c, localT);
  const x = c.reverse ? c.out - src : src - c.in;
  const r = speedAt(c, x / L);
  return Number.isFinite(r) && r > 0 ? Math.max(0.05, r) : safeSpeed(c.speed);
}

/** Rate of change of the timeline clock — the media element plays at this
 *  multiple of real time. Identical to `mainRateAt` except it accounts for
 *  reverse (where the element still runs forward). */
export function mainPlaybackRate(c: MainClip, localT: number): number {
  if (c.freeze) return 1;
  const L = Math.max(1e-6, c.out - c.in);
  const src = mainSrcAt(c, localT);
  const x = c.reverse ? c.out - src : src - c.in;
  const r = speedAt(c, x / L);
  // MUST be finite: assigning NaN to playbackRate is a silent no-op, leaving
  // the element running at whatever rate the previous clip set.
  return Number.isFinite(r) && r > 0 ? Math.max(0.05, Math.min(16, r)) : safeSpeed(c.speed);
}

/**
 * Gain for a main clip at timeline time `t`, given the next clip in the
 * sequence (null for the last one).
 *
 * Both halves of a transition must be shaped, or the overlap simply sums:
 * with the incoming clip fading up and the outgoing clip still at 100%, the
 * two together are ~2x loud — heard as two voices on top of each other.
 * Pure so it can be asserted without a DOM.
 */
export function mainClipGain(
  clip: MainClip,
  span: { start: number; end: number },
  next: { clip: MainClip; start: number; end: number } | null,
  t: number,
  hasPrevious = true,
): number {
  if (clip.reverse || clip.freeze) return 0; // frame-stepped / held frames are silent
  // A legacy clip may have no `volume`; NaN here would propagate into the gain
  // node and silence the entire audio chain.
  const baseVolume = Number.isFinite(clip.volume) ? clip.volume : 1;
  // Volume is a LINEAR multiplier and may legitimately exceed 1: loudness
  // normalisation computes a gain that takes quiet footage up to the target, and
  // clamping it here made that a silent no-op in the preview while the export
  // path (rampedSource) applied it — the same clip was louder in the file than
  // in the editor. Only 0 is a floor (a negative gain inverts phase).
  let v = clip.muted ? 0 : Math.max(0, baseVolume);
  // incoming: fade up across this clip's own transition-in window — but only
  // if something precedes it. The first clip has no incoming transition, and
  // treating it as one silenced the start of every video.
  if (hasPrevious && clip.transitionIn !== "none" && t < span.start && clip.transitionDur > 0) {
    v *= Math.max(0, Math.min(1, (t - (span.start - clip.transitionDur)) / clip.transitionDur));
  }
  // outgoing: fade down across the NEXT clip's transition-in window
  if (next && next.clip.transitionIn !== "none" && next.clip.transitionDur > 0) {
    const winStart = next.start - next.clip.transitionDur;
    if (t >= winStart) {
      v *= Math.max(0, Math.min(1, 1 - (t - winStart) / next.clip.transitionDur));
    }
  }
  return Math.max(0, v);
}

/** Sequential spans of main-track clips in timeline seconds. */
/**
 * Move one caption word in time without letting it overtake its neighbours
 * (which would make the karaoke highlight run backwards).
 */
export function nudgeWord(
  words: TextWord[],
  index: number,
  delta: number,
  duration: number,
  step = 0.05,
): TextWord[] {
  if (index < 0 || index >= words.length) return words;
  const next = words.map((w) => ({ ...w }));
  const lo = index === 0 ? 0 : next[index - 1].t + step;
  const hi =
    index === words.length - 1 ? Math.max(lo, duration) : Math.max(lo, next[index + 1].t - step);
  const t = Math.min(hi, Math.max(lo, next[index].t + delta));
  next[index].t = Math.round(t * 1000) / 1000;
  return next;
}

/** Spread caption words evenly across the clip; used by "re-space". */
export function respaceWords(words: TextWord[], duration: number): TextWord[] {
  const step = duration / Math.max(1, words.length);
  return words.map((w, i) => ({ ...w, t: Math.round(i * step * 1000) / 1000 }));
}

/** Shift the whole caption, clamped so the first word stays ≥ 0 and the last
 * word stays inside the clip. */
export function shiftWords(words: TextWord[], delta: number, duration: number): TextWord[] {
  if (words.length === 0) return words;
  const first = words[0].t;
  const last = words[words.length - 1].t;
  const d = Math.max(-first, Math.min(Math.max(0, duration - last), delta));
  if (Math.abs(d) < 1e-9) return words;
  return words.map((w) => ({ ...w, t: Math.round((w.t + d) * 1000) / 1000 }));
}

export function mainSpans(project: Project): { clip: MainClip; start: number; end: number }[] {
  let t = 0;
  return project.main.map((clip) => {
    const dur = mainClipDuration(clip);
    const span = { clip, start: t, end: t + dur };
    t += dur;
    return span;
  });
}

/** Last usable instant of an overlay clip, tolerating corrupt fields. */
function overlayEnd(c: { start: number; duration: number }): number {
  // `mainClipDuration` already refuses to return NaN, but an overlay's raw
  // fields were never checked — and one bad number here set the whole project
  // duration to NaN. `seek()` then computed Math.max(0, Math.min(NaN, t)) = NaN,
  // so the playhead was non-finite, `sampleTimeline` threw "Invalid timeline
  // time" on every frame, and the app came up dead. A single corrupt clip must
  // cost that clip, not the project.
  const start = Number.isFinite(c.start) ? c.start : 0;
  const dur = Number.isFinite(c.duration) && c.duration > 0 ? c.duration : 0;
  return start + dur;
}

export function projectDuration(project: Project): number {
  const spans = mainSpans(project);
  let end = spans.length ? spans[spans.length - 1].end : 0;
  for (const tr of project.tracks) {
    if (!tr || !Array.isArray(tr.clips)) continue;
    for (const c of tr.clips) end = Math.max(end, overlayEnd(c));
  }
  // Belt and braces, and honestly unreachable today: with the per-clip guard
  // above, no mutation of the test suite can make `end` non-finite, so this line
  // is defence in depth rather than a tested path. It stays because the cost of
  // being wrong here is the whole app failing to start.
  return Number.isFinite(end) && end > 0 ? end : 0;
}

// ---------------------------------------------------------------------------
// Freeze frame & speed helpers
// ---------------------------------------------------------------------------

/** Values offered by the speed control (CapCut's ladder, offline-safe). */
export const SPEED_PRESETS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 8];

/**
 * Make a 3-second held-frame clip from `clip` at its source position
 * `srcTime`. The caller splices it into the main track.
 */
export function freezeClipFrom(clip: MainClip, srcTime: number, hold = 3): MainClip {
  return {
    ...clip,
    id: uid("mc"),
    in: Math.max(0, srcTime),
    out: Math.max(0, srcTime) + Math.max(0.2, hold),
    freeze: true,
    speed: 1,
    rampTo: undefined,
    reverse: false,
    muted: true,
    transitionIn: "none",
    transitionDur: 0,
    keyframes: clip.keyframes
      ? clip.keyframes.map((k) => ({ at: k.at, v: { ...k.v } }))
      : undefined,
  };
}

/** Convert a clip's source length to the duration shown on the timeline. */
export function sourceSpan(c: MainClip): number {
  return Math.max(0, c.out - c.in);
}
