// MayoCut — the rules that decide when the play loop may advance.
//
// These were tangled inside Engine.loopRaf(), where they could only be exercised
// by a real browser with real video — which is why the freeze they caused went
// unnoticed. Extracted so the policy is testable, and so the next person can see
// the rule instead of inferring it from an rAF closure.

/**
 * Should this playing video hold the whole transport up?
 *
 * The original test was `readyState < 2 || seeking`. `readyState < 2` is ALSO
 * what a browser reports while re-buffering a clip that has been playing
 * happily for seconds, and `seeking` is what the drift correction itself sets
 * every frame. So with a second video on screen the loop kept pausing
 * everything, including the element whose seek was about to complete, and
 * playback stalled in the middle of a clip and again near the end.
 *
 * The rule now distinguishes the three genuinely different states:
 *
 *   never loaded   → hold (nothing can be shown, the decoders need the budget)
 *   seek in flight → hold, but only until `seeked` (bounded by the caller)
 *   was playing    → do not hold; a stale frame for a few ms beats a freeze
 */
export interface VideoPlaybackState {
  /** HTMLMediaElement.readyState */
  readyState: number;
  /** a seek we issued has not reported `seeked` yet */
  seeking: boolean;
  /** this element has produced a frame for the current clip before */
  warm: boolean;
  /** cannot decode video at all — its sound plays through a shadow element */
  videoBroken: boolean;
}

export const HAVE_CURRENT_DATA = 2;

export function blocksPlayback(s: VideoPlaybackState): boolean {
  if (s.videoBroken) return false; // nothing will ever arrive; do not hold the show
  if (s.seeking) return true;
  if (s.readyState >= HAVE_CURRENT_DATA) return false;
  return !s.warm;
}

/**
 * Should the transport PAUSE, given what is on screen?
 *
 * Pausing every element is a hard stop that can cancel the very seek that would
 * resolve the wait. It is only justified when nothing on screen can render —
 * if one element is catching up while another is showing a frame, the picture is
 * alive and stopping it is the wrong call.
 */
export function shouldHardStop(states: VideoPlaybackState[]): boolean {
  const relevant = states.filter((s) => !s.videoBroken);
  if (relevant.length === 0) return false;
  // A warm clip is alive even while it refills: it still has its last frame on
  // screen, so stopping the transport would freeze a picture that is fine. This
  // was wrong in the first draft of this function — the states were checked by
  // readyState alone, which is exactly the mistake that caused the original bug.
  return relevant.every((s) => s.readyState < HAVE_CURRENT_DATA && !s.warm);
}

/**
 * Which editor layout a viewport gets.
 *
 * The breakpoint used to live inline in the editor as
 * `(max-width: 767px), (max-height: 500px)`. The width half is the phone case.
 * The HEIGHT half was doing something else entirely: any desktop window shorter
 * than 500 px — a small laptop window, a split screen, a browser with devtools
 * docked — was switched into the phone layout, which drops the media and
 * inspector panels and keeps only the preview, transport, timeline and bottom
 * bar. That is a plausible route to the report "except the aspect your work
 * disappears on laptop": the work is still there, but its panels are gone and
 * the only thing left that looks like the project is the picture.
 *
 * A short window on a machine with a mouse and a keyboard is not a phone, so the
 * height test now also requires a coarse pointer. Width alone still switches, so
 * a genuinely narrow window behaves like a phone.
 */
export function isPhoneLayout(input: {
  width: number;
  height: number;
  coarsePointer: boolean;
}): boolean {
  const { width, height, coarsePointer } = input;
  if (!(width > 0)) return false;
  if (width <= 767) return true;
  return height <= 500 && coarsePointer;
}

/** Media query matching the same rule, for `matchMedia`. */
export const PHONE_LAYOUT_QUERY = "(max-width: 767px), ((max-height: 500px) and (pointer: coarse))";

/**
 * Should the last painted frame be carried instead of drawing nothing?
 *
 * The report: "if you edit and add videos together … it shows a mini black
 * screen instead of seamlessly". At a cut the incoming clip's decoder has not
 * produced its first frame yet, so `drawMainItem` returns having painted
 * NOTHING — and `draw()` has already cleared the canvas to the project
 * background. On a phone that is several frames of black, at every cut.
 *
 * Carrying the previous frame is what every editor does and what the eye
 * expects: the outgoing picture holds for a frame or two rather than the
 * screen blinking. A hard cut hides this because both clips look similar;
 * a cut between two different shots makes it a visible flash.
 *
 * The bound matters. Carrying for ever after the media is deleted, or while a
 * seek sits unfinished for seconds, would freeze the preview on stale content
 * and look like a hang. Past the limit we let the frame stand on its own
 * (background + whatever else is on screen) rather than pretending.
 */
export function shouldHoldLastFrame(input: {
  /** nothing was painted for the main track this frame */
  mainMissing: boolean;
  /** how long the hold has been running, milliseconds */
  heldMs: number;
  /** longest a stale frame may stand in for live picture */
  limitMs: number;
}): boolean {
  if (!input.mainMissing) return false;
  if (!Number.isFinite(input.heldMs) || input.heldMs < 0) return false;
  const limit = Number.isFinite(input.limitMs) && input.limitMs > 0 ? input.limitMs : 250;
  return input.heldMs <= limit;
}

/**
 * Can one decoder element serve both the main track and a picture overlay?
 *
 * No. The engine keeps ONE media element per source (`els` is keyed by
 * mediaId), and both the main-track branch and the overlay branch seek that
 * element to *their* idea of the current frame. Using the same video as an
 * overlay therefore produces two competing seeks every frame, each one
 * cancelling the other — which the browser reports as a never-ready element, so
 * the transport buffers.
 *
 * The report called it exactly right: "why if you add an overlay preparing of
 * video shows almost every time". It is not the cost of decoding two streams;
 * it is one decoder being fought over.
 *
 * Until a second decoder per source exists, the honest behaviour is to let the
 * MAIN track own the element and pin the overlay to a still frame taken from
 * the same source, rather than stalling the whole transport. A pinned frame is a
 * smaller loss than a preview that cannot play.
 */
export function overlaySharesMainVideo(input: {
  overlayMediaId?: string | null;
  mainMediaIds: readonly string[];
  overlayKind?: string;
}): boolean {
  if (input.overlayKind !== "video") return false;
  const id = input.overlayMediaId;
  if (!id) return false;
  return input.mainMediaIds.includes(id);
}

/**
 * Where should Play start from, given the playhead?
 *
 * Play used to rewind only at the very end of the timeline
 * (`t >= duration - 0.02`), so pressing Play while parked anywhere in the first
 * fraction of a second simply started there — over a frame the user never
 * asked for. Pressing Home then Play appeared to "not start from the
 * beginning", and the transport could look stuck because the elapsed time was
 * already tiny. Anything at (or effectively at) zero restarts at exactly zero.
 *
 * The 0.02 is the same slop the end-of-timeline check uses, so play-start and
 * play-end agree on what "the boundary" means. A genuinely negative or
 * non-finite `t` is clamped to 0 rather than played from a bad value.
 */
export const PLAY_START_EPSILON = 0.02;

export function playbackStartTime(t: number, duration: number): number {
  if (!Number.isFinite(t) || t <= PLAY_START_EPSILON) return 0;
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  if (t >= duration - PLAY_START_EPSILON) return 0;
  return t;
}

/**
 * How long Play may spend waiting for the opening frame before the clock starts.
 *
 * This wait is what stopped the first third of a second playing over a black
 * frame, so it has to stay for a COLD clip — one that has never produced a
 * frame. But it used to run unconditionally for up to 700 ms, and pressing Play
 * on a clip that was already showing a picture therefore looked like Play did
 * nothing. A warm clip does not need the budget: it has frame data on screen
 * already, and if a seek is in flight the loop holds the clock for the few
 * frames that seek actually takes.
 */
export const COLD_START_BUDGET_MS = 700;

export function playStartBudgetMs(hasOnlyWarmSources: boolean): number {
  return hasOnlyWarmSources ? 0 : COLD_START_BUDGET_MS;
}
