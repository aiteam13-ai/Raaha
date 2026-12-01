import { CITY_CENTER, intensity, samplePickup } from "../sim/demand";
import type { Rng } from "../sim/rng";
import { neighbours, zoneOf, type ZoneId } from "./zones";

export const BLEND = { seasonal: 0.5, recent: 0.35, neighbour: 0.15 } as const;
const HOURS_PER_WEEK = 168;
const EWMA_ALPHA = 0.25; // per minute: ~4 min memory

export interface ZoneForecast { zone: ZoneId; predicted: number; confidence: number; seasonal: number; recent: number; neighbour: number }

/** Hour-of-week index (0–167) for a timestamp or a virtual clock. */
export const hourOfWeek = (ms: number) => { const d = new Date(ms); return ((d.getUTCDay() * 24 + d.getUTCHours()) % HOURS_PER_WEEK); };

/**
 * Per-zone demand forecast = blend of
 *   • a seasonal baseline (requests/min seen in this zone at this hour of the week),
 *   • an exponentially-weighted recent rate (what's happening right now), and
 *   • the neighbouring zones' recent rate (demand spills across zone borders).
 * Pure and in-memory: feed it observations and ask for predictions. Transparent on purpose (no black box).
 */
export class ForecastModel {
  private seasonalSum = new Map<ZoneId, Float64Array>();     // requests per zone per hour-of-week
  private minutesObserved = new Float64Array(HOURS_PER_WEEK); // minutes of data per hour-of-week (same for every zone)
  private recent = new Map<ZoneId, number>();                 // requests/min, EWMA
  private pending = new Map<ZoneId, number>();                // requests in the current minute, not yet folded in

  /** Record one request. */
  observe(zone: ZoneId, ts: number) {
    let a = this.seasonalSum.get(zone);
    if (!a) this.seasonalSum.set(zone, (a = new Float64Array(HOURS_PER_WEEK)));
    a[hourOfWeek(ts)]! += 1;
    this.pending.set(zone, (this.pending.get(zone) ?? 0) + 1);
  }

  /** Call once per (virtual) minute: folds the minute's counts into the EWMA and extends the seasonal observation window. */
  tickMinute(ts: number) {
    this.minutesObserved[hourOfWeek(ts)]! += 1;
    for (const [z, rate] of this.recent) {
      const next = (1 - EWMA_ALPHA) * rate + EWMA_ALPHA * (this.pending.get(z) ?? 0);
      if (next < 0.002 && !this.pending.has(z)) this.recent.delete(z); else this.recent.set(z, next);
    }
    for (const [z, n] of this.pending) if (!this.recent.has(z)) this.recent.set(z, EWMA_ALPHA * n);
    this.pending.clear();
  }

  private seasonalRate(zone: ZoneId, how: number): { rate: number; minutes: number } {
    const minutes = this.minutesObserved[how]!;
    const sum = this.seasonalSum.get(zone)?.[how] ?? 0;
    return { rate: minutes > 0 ? sum / minutes : 0, minutes };
  }
  private neighbourRate(zone: ZoneId) { let s = 0; for (const n of neighbours(zone)) s += this.recent.get(n) ?? 0; return s / 8; }

  /** Expected requests in `zone` over the next `horizonMin` minutes, with a 0–1 confidence. */
  predict(zone: ZoneId, now: number, horizonMin: number): ZoneForecast {
    const mid = now + (horizonMin * 60_000) / 2;
    const { rate: seasonal, minutes } = this.seasonalRate(zone, hourOfWeek(mid));
    const recent = this.recent.get(zone) ?? 0 + (this.pending.get(zone) ?? 0) * 0;
    const neigh = this.neighbourRate(zone);
    // With no seasonal history yet, lean on what we've just seen.
    const hist = Math.min(1, minutes / 60);
    const ws = BLEND.seasonal * hist, wr = BLEND.recent + BLEND.seasonal * (1 - hist), wn = BLEND.neighbour;
    const rate = ws * seasonal + wr * recent + wn * neigh;
    // do the signals tell the same story? (two zeros are not agreement: with no information we know nothing)
    const agree = seasonal + recent === 0 ? 0 : 1 - Math.abs(seasonal - recent) / (seasonal + recent + 0.05);
    const support = Math.min(1, (seasonal + recent) * horizonMin / 3);                // enough activity to trust
    const confidence = Math.max(0, Math.min(1, 0.45 * hist + 0.35 * agree + 0.2 * support));
    return { zone, predicted: rate * horizonMin, confidence, seasonal, recent, neighbour: neigh };
  }

  /** Forecast for every zone that has any history or recent activity. */
  predictAll(now: number, horizonMin: number): ZoneForecast[] {
    const zones = new Set<ZoneId>([...this.seasonalSum.keys(), ...this.recent.keys()]);
    const out: ZoneForecast[] = [];
    for (const z of zones) { const f = this.predict(z, now, horizonMin); if (f.predicted > 0.01) out.push(f); }
    return out;
  }

  /** Requests/min seen recently in a zone (what a driver looking at a live surge map would see). */
  recentRate(zone: ZoneId) { return this.recent.get(zone) ?? 0; }
  get zonesTracked() { return this.seasonalSum.size; }
  /** Minutes of history for an hour-of-week (for tests/diagnostics). */
  minutesFor(how: number) { return this.minutesObserved[how]!; }
}

/**
 * Seed a model with a week of history drawn from the simulation's own demand profile
 * (so the seasonal baseline knows offices peak at 9 and 18, nightlife at 22, …). Deterministic for a given Rng.
 * `perMinAtAvg` matches the engine's `requestsPerMin`; `samplesPerHour` controls how noisy the history is.
 */
export function seedFromDemand(model: ForecastModel, rng: Rng, perMinAtAvg: number, opts: { samplesPerHour?: number; weeks?: number } = {}) {
  const samples = opts.samplesPerHour ?? 2500, weeks = opts.weeks ?? 2;
  const anyModel = model as unknown as { seasonalSum: Map<ZoneId, Float64Array>; minutesObserved: Float64Array };
  for (let how = 0; how < HOURS_PER_WEEK; how++) {
    const hour = how % 24;
    const expectedPerHour = perMinAtAvg * intensity(hour) * 60 * weeks;
    const scale = expectedPerHour / samples;
    const counts = new Map<ZoneId, number>();
    for (let i = 0; i < samples; i++) { const z = zoneOf(samplePickup(rng, hour).at); counts.set(z, (counts.get(z) ?? 0) + 1); }
    for (const [z, n] of counts) {
      let a = anyModel.seasonalSum.get(z);
      if (!a) anyModel.seasonalSum.set(z, (a = new Float64Array(HOURS_PER_WEEK)));
      a[how] = n * scale;
    }
    anyModel.minutesObserved[how] = 60 * weeks;
  }
}
export { CITY_CENTER };
