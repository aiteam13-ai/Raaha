/** Wait-time guarantee: promise a pickup time only when we're confident, credit the rider when we miss. */
export const GUARANTEE = {
  graceMin: 2,            // a promise is broken only when we're more than this late
  minConfidence: 0.7,     // below this, no badge
  maxPromiseMin: 12,      // never promise longer than this
  safetyMin: 1,           // padding on top of the expected pickup time
  overheadSec: 25,        // matching + driver response time
  creditPct: 0.1, creditMin: 10, creditMax: 50, // ₹ credit = 10% of the fare, clamped
} as const;

export interface Promise { guaranteed: boolean; promisedMin: number | null; etaMin: number | null; confidence: number }
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * @param etasSec  pickup ETAs (seconds) of the idle drivers who could take this ride, in any order
 * @param pressure 0–1: how much forecast demand is competing for the same drivers (higher = less sure)
 */
export function promiseFor(etasSec: number[], pressure: number): Promise {
  if (!etasSec.length) return { guaranteed: false, promisedMin: null, etaMin: null, confidence: 0 };
  const e = [...etasSec].sort((a, b) => a - b);
  const nearest = e[0]!, second = e[1] ?? nearest * 1.6, third = e[2] ?? second * 1.3;
  // If the nearest driver declines, the next one takes over: plan for a blend, leaning on the second.
  const expected = 0.6 * nearest + 0.25 * second + 0.15 * third + GUARANTEE.overheadSec;
  const promisedMin = Math.ceil(expected / 60 + GUARANTEE.safetyMin);
  const support = Math.min(1, e.length / 3);
  const spread = e.length >= 2 ? clamp((second - nearest) / 300, 0, 1) : 0.5;
  const confidence = clamp(0.45 * support + 0.25 * (1 - spread) + 0.3 * (1 - clamp(pressure, 0, 1)), 0, 1);
  return {
    guaranteed: confidence >= GUARANTEE.minConfidence && promisedMin <= GUARANTEE.maxPromiseMin,
    promisedMin, etaMin: Math.max(1, Math.round(nearest / 60)), confidence: Math.round(confidence * 100) / 100,
  };
}

/** Late by more than the grace period? (all values in seconds) */
export const isBreach = (promisedSec: number, actualSec: number) => actualSec > promisedSec + GUARANTEE.graceMin * 60;
export const creditFor = (fare: number) => Math.round(clamp(fare * GUARANTEE.creditPct, GUARANTEE.creditMin, GUARANTEE.creditMax));
