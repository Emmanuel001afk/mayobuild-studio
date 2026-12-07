import { NS_PER_MS, nsToSeconds } from "./clock";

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
  /**
   * May the transport wait for this in-flight seek?
   *
   * Defaults to true, because the safe reading of "a seek is in flight" is that
   * the picture is on its way. The engine sets it false for a drift correction,
   * which is maintenance rather than a jump to somewhere new — see `SeekKind`.
   */
  blocksWhileSeeking?: boolean;
}

export const HAVE_CURRENT_DATA = 2;

export function blocksPlayback(s: VideoPlaybackState): boolean {
  if (s.videoBroken) return false; // nothing will ever arrive; do not hold the show
  // Absent means "assume it holds". An unknown seek should stop the transport
  // rather than race it: guessing wrong here puts wrong content on screen, and
  // only a caller that knows it issued a cheap correction may opt out.
  if (s.seeking) return s.blocksWhileSeeking !== false;
  if (s.readyState >= HAVE_CURRENT_DATA) return false;
  return !s.warm;
}

/**
 * What KIND of seek is in flight.
 *
 * The distinction exists because the two are not the same event and must not be
 * treated the same way:
 *
 *   "sync"   — a cut, Play-from-zero, a loop wrap, or a hard scrub. The playhead
 *              has moved somewhere new and the element must be taken there, so
 *              the transport genuinely cannot advance until the frame exists.
 *
 *   "drift"  — the loop noticed the element had slipped a fraction of a second
 *              behind and issued a corrective seek. The element is already
 *              showing the right neighbourhood of the clip; this is maintenance.
 *
 * Blocking on "drift" is what turned a slow decoder into an unwatchable video.
 * A measured simulation of the real loop (see .diag/sim-freeze-loop.mjs) with a
 * decoder running at 0.85x shows the difference plainly over a 171 s clip:
 *
 *   drift seeks freeze the transport → 84 freezes, 15.8-24.1% of wall time
 *                                      spent in "Preparing", 0.76-0.84x speed
 *   drift seeks never freeze it      → 0 freezes, 0% frozen, 1.0x speed
 *
 * The second row is not free — it issues MORE seeks (407 vs 84) — but they
 * happen underneath a running picture, which is the whole point.
 */
export type SeekKind = "sync" | "drift";

/**
 * How long the loop leaves the decoder alone after a drift correction.
 *
 * A correcting seek is only worth issuing if the decoder has had time to act on
 * the last one. Issuing it every frame keeps the element permanently seeking,
 * which starves the very picture we are trying to steady — the simulation shows
 * exactly this when the cooldown is removed (407 seeks where 84 do the job).
 */
export const DRIFT_SEEK_COOLDOWN_MS = 900;
/**
 * The same cooldown in nanoseconds — what the play loop actually compares against.
 *
 * Every timing constant in this file is stated in both units on purpose: the
 * millisecond value is the human-readable definition, and the nanosecond value is
 * what the engine uses. Keeping them derived means they cannot drift apart.
 */
export const DRIFT_SEEK_COOLDOWN_NS = DRIFT_SEEK_COOLDOWN_MS * NS_PER_MS;

/**
 * Beyond this much drift, the picture on screen is simply the wrong part of the
 * clip, and a running transport would be playing the wrong content. At that
 * point waiting for the seek is correct — it is no longer maintenance, it is a
 * jump.
 */
export const DRIFT_RESYNC_SECONDS = 1.5;

/**
 * Should the loop correct the element's drift, and if so, must it wait?
 *
 * Returned instead of a bare boolean so the caller cannot accidentally treat a
 * cheap correction as a reason to freeze the show — the seek kind is carried
 * with the decision.
 */
export function driftCorrection(input: {
  /** element.currentTime - intended source time, in seconds */
  drift: number;
  /** how far off is invisible */
  tolerance: number;
  playing: boolean;
  /** a seek we already issued has not landed */
  seekInFlight: boolean;
  /** since the last drift correction, NANOSECONDS */
  nsSinceLastCorrection: number;
  /** overrides the cooldown, in nanoseconds */
  cooldownNs?: number;
}): { seek: boolean; kind: SeekKind } {
  const none: { seek: false; kind: "drift" } = { seek: false, kind: "drift" };
  if (!Number.isFinite(input.drift)) return none;
  const abs = Math.abs(input.drift);
  if (abs <= input.tolerance) return none;
  // The element is showing the wrong place entirely. Stop the clock and take it
  // there; letting it run would deliver wrong content at the right time.
  if (abs > DRIFT_RESYNC_SECONDS) return { seek: true, kind: "sync" };
  // Mid-clip maintenance: never while another seek is landing, and not more
  // often than the decoder can act on.
  if (!input.playing) return { seek: true, kind: "sync" };
  if (input.seekInFlight) return none;
  const cooldown = input.cooldownNs ?? DRIFT_SEEK_COOLDOWN_NS;
  const since = Number.isFinite(input.nsSinceLastCorrection)
    ? input.nsSinceLastCorrection
    : Number.POSITIVE_INFINITY;
  if (since < cooldown) return none;
  return { seek: true, kind: "drift" };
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

/**
 * How far ahead a cut is warmed.
 *
 * One clip and 3 s was not enough to make a cut seamless on a phone: the clip
 * was asked to load, but nothing told it which frame to have ready, so the
 * browser buffered from wherever it liked and then had to seek when the
 * playhead arrived. Pre-decoding three clips ahead (capped, because each
 * pre-decoded source costs memory) means the frame behind the cut is usually
 * already there.
 */
export const WARM_AHEAD_SECONDS = 3;
export const WARM_AHEAD_CLIPS = 3;
/** Frames needed before we call a source "prepared": HAVE_ENOUGH_DATA. */
export const HAVE_ENOUGH_DATA = 4;

/**
 * The media that should be loading right now.
 *
 * This is what the warm-ahead list is built from, and it is deliberately wider
 * than "what is on screen": an element being warmed is not in the active set,
 * and the loop used to pause everything outside the active set — 30 times a
 * second for the whole warm window. Asking the decoders to prepare a file while
 * pausing it is why cuts stalled in "Preparing video…" with no sound.
 */
export function warmTargets(a: {
  /** clips on screen at the playhead */
  activeMediaIds: string[];
  /** main-track spans, in playback order */
  spans: { mediaId: string; start: number }[];
  now: number;
  /** how many pre-decoded sources we are willing to hold */
  limit?: number;
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (id: string) => {
    if (!id || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  for (const id of a.activeMediaIds) add(id);
  const ahead = a.spans
    .filter((s) => s.start > a.now && s.start - a.now <= WARM_AHEAD_SECONDS)
    .sort((x, y) => x.start - y.start)
    .slice(0, WARM_AHEAD_CLIPS);
  for (const s of ahead) add(s.mediaId);
  const limit = a.limit ?? 4;
  return out.slice(0, Math.max(1, limit));
}

/**
 * May the loop pause this element?
 *
 * `activeIds` alone is not enough, and that was the bug: a clip outside the
 * active set but inside the warm window is exactly the element that must NOT be
 * paused. Pausing a paused element is free; pausing a loading one is not, and
 * the old code did it on every frame.
 */
export function mayPauseElement(input: {
  mediaId: string;
  activeMediaIds: Iterable<string>;
  warmMediaIds: Iterable<string>;
  paused: boolean;
}): boolean {
  if (input.paused) return false;
  const active =
    input.activeMediaIds instanceof Set ? input.activeMediaIds : new Set(input.activeMediaIds);
  const warm = input.warmMediaIds instanceof Set ? input.warmMediaIds : new Set(input.warmMediaIds);
  if (active.has(input.mediaId)) return false;
  if (warm.has(input.mediaId)) return false;
  return true;
}

/**
 * What the transport should do while the picture is not ready yet.
 *
 * The report was "the preparing thing causes issues when playing an edit and it
 * goes silent". It went silent because the hard stop paused every element,
 * including the one whose audio the user was listening to, and waited for a
 * frame with nothing playing.
 *
 * An NLE never does that. It holds the last good frame, keeps the audio that is
 * already running, and lets the next picture arrive underneath. The only time a
 * real stop is justified is when there is no picture at all AND nothing is
 * audible — otherwise we are stopping something that is working.
 */
export interface WaitDecision {
  /** stop the clock (default) or keep it running and hold the last frame */
  hold: boolean;
  /** pause the media elements (destructive: the audio stops with them) */
  hardStop: boolean;
  /** what to tell the user */
  message: "none" | "preparing";
}

export function waitDecision(input: {
  /** at least one pending element is the one we are about to display */
  needsFrame: boolean;
  /** something on screen already has a frame */
  anyVisibleFrame: boolean;
}): WaitDecision {
  // Nothing on screen can show anything: hold, but do not tear the audio down
  // as well unless there is genuinely nothing to listen to. That distinction is
  // made by the caller, which knows whether any element is audible.
  return {
    hold: true,
    hardStop: !input.needsFrame && !input.anyVisibleFrame,
    message: "preparing",
  };
}

/**
 * When is the "Preparing video…" badge worth showing?
 *
 * It appeared the instant a frame was pending, on every cut, and drew the eye
 * away from the edit. A badge that is usually right is worse than no badge:
 * show it only once the wait is long enough to be a real wait, and stop showing
 * it the moment the picture returns.
 */
export const PREPARING_BADGE_DELAY_MS = 220;
export const PREPARING_BADGE_DELAY_NS = PREPARING_BADGE_DELAY_MS * NS_PER_MS;

export function showPreparingBadge(input: {
  /** nanoseconds, from the same clock as `now` */
  waitingSince: number | null;
  now: number;
  brokenAtPlayhead: boolean;
}): boolean {
  if (input.brokenAtPlayhead) return false;
  if (input.waitingSince === null) return false;
  // A NaN or infinite clock reading must not show the badge at all. Note that
  // `waited >= threshold` already returns false for NaN, so this cannot be
  // demonstrated with a NaN assertion in the tests — it is here to keep the
  // intent explicit and to stop a future edit from making the comparison
  // `!(waited < threshold)` or similar, which would swallow NaN as "show it".
  if (!Number.isFinite(input.now) || !Number.isFinite(input.waitingSince)) return false;
  const waited = input.now - input.waitingSince;
  // A clock that went backwards (a shell that reset `performance.now`) must not
  // leave the badge stuck on. A negative wait is "not waiting".
  if (waited < 0) return false;
  return waited >= PREPARING_BADGE_DELAY_NS;
}

/**
 * Is a seek cheap, or does it cost a fresh decode?
 *
 * A media element decodes forward from the nearest keyframe it already holds.
 * Seeking a little way forward is nearly free. Seeking BACKWARDS, or a long way
 * forward, makes the element drop what it has and start again — which is the
 * expensive case, and it is why a cut played in slow motion on a phone.
 *
 * `forward` is what lets the caller choose `fastSeek` (nearest keyframe, no
 * re-decode) instead of a precise seek. Being a frame or two off for one frame
 * during a cut is invisible; a stall is not.
 */
export interface SeekCost {
  /** true when the element can walk forward from where it is */
  forward: boolean;
  /** long seeks throw away the decode buffer even when they go forward */
  expensive: boolean;
}

export function seekCost(
  from: number,
  to: number,
  tolerance = 0.3,
): SeekCost & { needed: boolean } {
  if (!Number.isFinite(from) || !Number.isFinite(to))
    return { forward: false, expensive: true, needed: false };
  const delta = to - from;
  const needed = Math.abs(delta) > tolerance;
  return {
    forward: delta > 0,
    expensive: delta < 0 || delta > 1.5,
    needed,
  };
}

/**
 * Why the preview stopped to prepare, in words.
 *
 * The report that made this necessary: the badge flickered at what looked like
 * random moments, and there was no way to tell from the outside whether the
 * device was slow, the file was too big, or the app was doing it to itself.
 *
 * The three causes look identical on screen and are completely different
 * problems. Naming them turns "it's random" into something fixable.
 */
export type StallCause =
  /** a source has never produced a frame here — first play, or a codec problem */
  | "cold"
  /** we asked for a seek and are waiting for the browser to honour it */
  | "seek"
  /** the clip HAS played; this is ordinary re-buffering under load */
  | "refill"
  /** something else */
  | "unknown";

export function stallCause(states: VideoPlaybackState[]): StallCause {
  const live = states.filter((s) => !s.videoBroken);
  if (!live.length) return "unknown";
  // Only a seek that actually holds the transport is worth naming. A drift
  // correction runs underneath a playing picture, so blaming it would mislabel
  // a stall that came from somewhere else.
  if (live.some((s) => s.seeking && s.blocksWhileSeeking !== false)) return "seek";
  if (live.some((s) => s.readyState < HAVE_CURRENT_DATA && !s.warm)) return "cold";
  if (live.some((s) => s.readyState < HAVE_CURRENT_DATA)) return "refill";
  return "unknown";
}

export const STALL_CAUSE_TEXT: Record<StallCause, string> = {
  cold: "first frame not decoded yet",
  seek: "waiting for a seek to land",
  refill: "re-buffering mid-clip",
  unknown: "waiting",
};

/** Human-readable device description, for a bug report the user can send. */
export interface DeviceSummary {
  tier: string;
  previewCap: number;
  cores: number | null;
  memoryGb: number | null;
  platform: string;
  p95FrameMs: number | null;
}

export interface StallEntry {
  /** NANOSECONDS since the engine was created */
  at: number;
  cause: StallCause;
  /** nearest main clip being played, for a human to recognise */
  clip: string;
  /** how long the wait lasted, in NANOSECONDS (filled in when it ends) */
  waited?: number;
}

/**
 * A tiny receipt of what happened, so "random" can be diagnosed from the user's
 * own device instead of guessed at from a desk.
 *
 * Bounded on purpose: a long edit must not grow this without limit, and the
 * newest entries are the ones worth keeping.
 */
export const STALL_LOG_LIMIT = 40;

export function pushStall(log: StallEntry[], entry: StallEntry): StallEntry[] {
  const next =
    log.length >= STALL_LOG_LIMIT ? log.slice(log.length - STALL_LOG_LIMIT + 1) : log.slice();
  next.push(entry);
  return next;
}

/** The line a user can copy into a message. Short, and specific. */
export function stallReportSummary(log: StallEntry[], device: DeviceSummary): string {
  if (!log.length) return "No stalls recorded.";
  const byCause = new Map<StallCause, number>();
  let total = 0;
  for (const e of log) {
    byCause.set(e.cause, (byCause.get(e.cause) ?? 0) + 1);
    total += e.waited ?? 0;
  }
  const parts = [...byCause.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([c, n]) => `${n}× ${STALL_CAUSE_TEXT[c]}`)
    .join(", ");
  const mem = device.memoryGb ? `, ${device.memoryGb} GB RAM` : "";
  const cores = device.cores ? `, ${device.cores} cores` : "";
  // Nanoseconds to seconds at the point of display. `waited` is summed in ns, so
  // a run of sub-millisecond waits still adds up instead of rounding to zero.
  const seconds = nsToSeconds(total);
  return `${log.length} stall(s), ${seconds.toFixed(3)} s waiting — ${parts}. Device: ${device.tier} tier, preview ${device.previewCap}px, ${device.platform}${cores}${mem}.`;
}
