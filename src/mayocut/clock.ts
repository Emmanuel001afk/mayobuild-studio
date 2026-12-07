// MayoCut — the clock, at the finest resolution the platform will give us.
//
// The whole playback policy turns on how long things take: how long a seek has
// been in flight, how far the element has drifted, how long the last stall
// lasted, whether a frame is over budget. Those comparisons were written against
// milliseconds, which is a coarse unit for work that completes in microseconds —
// and it made the arithmetic read as if it were more approximate than it is.
//
// So the engine now measures in NANOSECONDS and converts only at the edges, where
// a human or a CSS badge needs a number.
//
// WHAT THIS CAN AND CANNOT BUY
//
// `performance.now()` is already double-precision milliseconds, and a double holds
// ~15-16 significant decimal digits. Its real resolution depends on the platform:
// in a normal browser it is deliberately coarsened (1 ms, or 100 µs/5 µs with
// cross-origin isolation) as a Spectre mitigation, while a bundled app shell or a
// CI box reports microseconds or better. Converting to nanoseconds therefore does
// NOT find precision the clock does not have — it stops us throwing away the
// precision it does have, and it makes the units of every timing constant
// explicit.
//
// Two hard limits, documented here so nobody "fixes" them later:
//
//   1. epoch nanoseconds exceed Number.MAX_SAFE_INTEGER (9.007e15). A full epoch
//      timestamp in ns (~1.79e18) cannot be represented exactly as a double, so
//      we never form one. `nowNs()` is nanoseconds since `timeOrigin` only, which
//      is exact for ~104 days of continuous uptime — far beyond any edit session.
//   2. Nothing here can make a timer fire sooner. setTimeout/setInterval clamp to
//      an integer millisecond, and browsers clamp nested timers to 4 ms. Deadlines
//      are therefore CHECKED at sub-millisecond resolution and FIRED by the
//      nearest timer the platform allows.

/** Nanoseconds in one millisecond. */
export const NS_PER_MS = 1_000_000;
/** Nanoseconds in one second. */
export const NS_PER_SECOND = 1_000_000_000;

/**
 * Smallest delay that actually works, in milliseconds.
 *
 * A zero delay still queues a task for the next timer turn; the browser clamps
 * nested timers to 4 ms. Asking for the minimum explicitly is both faster than 0
 * on some engines and honest about what is achievable.
 */
export const MIN_TIMER_MS = 1;

/** A monotonic nanosecond clock. Injectable so the policy is testable. */
export interface Clock {
  /** Nanoseconds since this clock's origin. Monotonic, never epoch. */
  nowNs(): number;
}

/**
 * The platform clock, in nanoseconds since `performance.timeOrigin`.
 *
 * Falls back to a plain millisecond counter where `performance` is missing
 * (older shells, some embedded webviews) rather than throwing.
 */
export const systemClock: Clock = {
  nowNs(): number {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now() * NS_PER_MS;
    }
    return Date.now() * NS_PER_MS;
  },
};

/** Nanoseconds, rounded — for putting a number in front of a person. */
export function toMs(ns: number): number {
  return Math.round(ns / NS_PER_MS);
}

/** Nanoseconds to milliseconds, keeping the fractional part. */
export function toMsPrecise(ns: number): number {
  return ns / NS_PER_MS;
}

/** Milliseconds to nanoseconds. */
export function msToNs(ms: number): number {
  return ms * NS_PER_MS;
}

/** Seconds to nanoseconds. */
export function secondsToNs(s: number): number {
  return s * NS_PER_SECOND;
}

/** Nanoseconds to seconds. */
export function nsToSeconds(ns: number): number {
  return ns / NS_PER_SECOND;
}

/**
 * A deadline, in nanoseconds, that a timer can be asked to honour.
 *
 * Returns the delay to hand to setTimeout — at least `MIN_TIMER_MS`, because a
 * negative or zero delay would fire in the timer turn rather than after the
 * remaining time. The CALLER should still compare `nowNs()` against the deadline
 * when the timer fires: the timer is a wake-up, not the measurement.
 */
export function timerDelayMs(deadlineNs: number, nowNs: number): number {
  const remainingNs = deadlineNs - nowNs;
  if (!Number.isFinite(remainingNs)) return MIN_TIMER_MS;
  if (remainingNs <= 0) return MIN_TIMER_MS;
  // Round UP: waking a fraction early would make the caller think the deadline
  // had not passed and re-arm the timer, costing a full extra turn.
  return Math.max(MIN_TIMER_MS, Math.ceil(remainingNs / NS_PER_MS));
}

/**
 * Has `deadlineNs` passed at `nowNs`?
 *
 * Kept as a function rather than an inline comparison so the "a NaN deadline
 * never fires" rule is stated once. A corrupt deadline must not spin the loop.
 */
export function reached(nowNs: number, deadlineNs: number): boolean {
  if (!Number.isFinite(nowNs) || !Number.isFinite(deadlineNs)) return false;
  return nowNs >= deadlineNs;
}

/**
 * Duration formatting for the stall report and the badge.
 *
 * Sub-millisecond waits are real (a seek that lands in 300 µs) and used to be
 * rendered as "0 ms", which reads like a bug. They now say "µs" while below a
 * millisecond, and keep the unit the number deserves.
 */
export function formatDuration(ns: number): string {
  if (!Number.isFinite(ns) || ns < 0) return "0 ms";
  if (ns < NS_PER_MS) return `${Math.round(ns / 1000)} µs`;
  if (ns < NS_PER_SECOND) return `${(ns / NS_PER_MS).toFixed(1)} ms`;
  return `${(ns / NS_PER_SECOND).toFixed(2)} s`;
}
