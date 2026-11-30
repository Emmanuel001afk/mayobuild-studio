// MayoCut — reversed clips that keep their sound.
//
// The old position was "browsers cannot play a media element backwards, so a
// reversed clip is frame-stepped with its audio muted". The first half is true.
// The second half was a choice, and on a phone with no ffmpeg it was the wrong
// one: the app ships as an APK and an EXE, so "the browser cannot do it" is not
// an answer unless no other route exists.
//
// There is a route, and it needs no native code at all. A reversed clip asks for
// the source read backwards. An AudioBuffer is just samples in memory, so we can
// hand the audio engine a buffer that ALREADY contains the reversed samples and
// play it forwards. Same duration, same sample rate, same engine, no seeking —
// it works on Android WebView, iOS Safari, Electron and desktop browsers alike.
//
// What this file holds is only the part that can be wrong without a speaker:
// which slice of the source a reversed clip needs, and how to produce it. The
// scheduling lives in the engine.
//
// Two limits worth stating rather than discovering later:
//   • a reversed clip is silent across a speed CHANGE (a speed ramp or a speed
//     curve), because the samples would have to be resampled non-linearly. We
//     play it at a constant rate and the picture still ramps, so picture and
//     sound would drift apart. We prefer silence to drift.
//   • reversing a 10-minute source costs a full copy of its samples to hold
//     twice. Callers cache one reversed buffer per media, not per clip.

/** The stretch of a source that a reversed clip needs, in source seconds. */
export interface ReverseSpan {
  /** full length of the decoded source, seconds */
  sourceDuration: number;
  inPoint: number;
  outPoint: number;
}

/** Can this clip's sound be reversed, given how it is trimmed? */
export function reverseSpanOk(span: ReverseSpan): boolean {
  const { sourceDuration, inPoint, outPoint } = span;
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) return false;
  if (!Number.isFinite(inPoint) || !Number.isFinite(outPoint)) return false;
  if (outPoint <= inPoint) return false;
  // A trim past the end of the decoded audio would ask for samples that do not
  // exist. Clamp rather than refuse: the picture is already allowed to run to
  // the end of its own trim.
  return inPoint >= 0;
}

/**
 * Source range actually reversed, clamped to the decoded audio.
 *
 * Returns null when there is nothing to reverse, so a caller can fall back to
 * silence instead of scheduling a zero-length buffer (which throws in some
 * engines and silently does nothing in others).
 */
export function reverseWindow(
  span: ReverseSpan,
): { start: number; end: number; seconds: number } | null {
  if (!reverseSpanOk(span)) return null;
  const start = Math.max(0, span.inPoint);
  const end = Math.min(span.sourceDuration, span.outPoint);
  const seconds = end - start;
  if (seconds <= 1 / 1000) return null;
  return { start, end, seconds };
}

/**
 * Produce the reversed samples for a window of `source`.
 *
 * Only the requested window is copied, so reversing a short clip out of a long
 * file does not pay for the whole file. Channel count is preserved; the result
 * is a new Float32Array per channel, ready to be handed to `ctx.createBuffer`.
 *
 * Symmetric on purpose: reversing twice returns the original, which is what the
 * audit pins.
 */
export function reverseChannels(
  channels: ArrayLike<number>[],
  sampleRate: number,
  window: { start: number; end: number },
): Float32Array<ArrayBuffer>[] {
  if (!Array.isArray(channels) || channels.length === 0) return [];
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) return [];
  const first = Math.max(0, Math.floor(window.start * sampleRate));
  const last = Math.floor(window.end * sampleRate);
  const count = last - first;
  if (count <= 0) return channels.map(() => new Float32Array(0));
  return channels.map((src) => {
    const out = new Float32Array(count);
    const limit = Math.min(src.length, last);
    for (let i = 0; i < count; i++) {
      // walk the window backwards; `last - 1 - i` is its mirror image
      const from = last - 1 - i;
      out[i] = from >= first && from < limit ? src[from] : 0;
    }
    return out;
  });
}

/**
 * Where in the reversed buffer a reversed clip should start reading.
 *
 * The buffer covers `[start, end]` of the source. A reversed clip begins at its
 * OUT point, so the offset into the reversed buffer is `end - outPoint` — usually
 * 0, but not when the clip was trimmed short and we reversed a wider window.
 */
export function reverseReadOffset(
  window: { start: number; end: number },
  outPoint: number,
): number {
  const offset = window.end - outPoint;
  return Number.isFinite(offset) ? Math.max(0, offset) : 0;
}

/**
 * Reversed audio cannot follow a speed ramp or curve.
 *
 * Constant speed is fine: the reversed buffer is simply played at that rate. A
 * changing rate would need the samples resampled along the curve, and getting
 * that wrong makes the sound drift away from the picture — worse than silence.
 */
export function reverseAudioPlayable(clip: {
  reverse: boolean;
  speed?: number;
  rampTo?: number;
  curve?: unknown[];
}): boolean {
  if (!clip.reverse) return true;
  if (clip.rampTo != null) return false;
  if (Array.isArray(clip.curve) && clip.curve.length > 1) return false;
  const speed = clip.speed ?? 1;
  return Number.isFinite(speed) && speed > 0;
}
