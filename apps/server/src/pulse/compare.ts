import { randomUUID } from "node:crypto";
import { PulseWorld, buildScenario, DEFAULT_SCENARIO, DEFAULT_TUNING, type Bucket, type PulseTuning, type Scenario, type Summary } from "./world";

export interface Side { series: Bucket[]; summary?: Summary }
export interface CompareResult {
  id: string; status: "running" | "done" | "error"; progress: number; scenario: Scenario; startedAt: number; finishedAt?: number; error?: string;
  /** reactive = drivers chase the surge map (the realistic status quo); wait = drivers stay put; pulse = forecast-driven. */
  reactive: Side; wait: Side; pulse: Side;
  /** Pulse vs the realistic baseline (drivers chase the surge map). */
  verdict?: Verdict;
  /** Pulse vs the most favourable baseline for dead mileage (drivers wait in place). */
  verdictVsWait?: Verdict;
}
export interface Verdict {
  etaImprovementPct: number; waitImprovementPct: number; deadKmImprovementPct: number; cancelImprovementPct: number;
  targets: { eta: number; deadKm: number }; etaMet: boolean; deadKmMet: boolean; keptRate: number | null; keptMet: boolean | null; allMet: boolean;
}
/** Percent reduction from a to b (positive = b is lower/better). */
const down = (a: number, b: number) => (a === 0 ? 0 : Math.round(((a - b) / a) * 1000) / 10);

export function verdict(r: Summary, p: Summary): Verdict {
  const etaImprovementPct = down(r.etaAvgMin, p.etaAvgMin), deadKmImprovementPct = down(r.deadKmPerRide, p.deadKmPerRide);
  const targets = { eta: 25, deadKm: 20 };
  const keptMet = p.keptRate == null ? null : p.keptRate >= 90;
  return {
    etaImprovementPct, waitImprovementPct: down(r.waitAvgMin, p.waitAvgMin), deadKmImprovementPct, cancelImprovementPct: down(r.cancelRate, p.cancelRate), targets,
    etaMet: etaImprovementPct >= targets.eta, deadKmMet: deadKmImprovementPct >= targets.deadKm, keptRate: p.keptRate, keptMet,
    allMet: etaImprovementPct >= targets.eta && deadKmImprovementPct >= targets.deadKm && keptMet !== false,
  };
}

/** Runs both policies in lockstep on identical demand, yielding to the event loop so the server stays responsive. */
export async function runComparison(sc: Scenario = DEFAULT_SCENARIO, tune: PulseTuning = DEFAULT_TUNING, onUpdate?: (r: CompareResult) => void): Promise<CompareResult> {
  const built = buildScenario(sc);
  const reactive = new PulseWorld("chase", sc, tune, built), wait = new PulseWorld("wait", sc, tune, built), pulse = new PulseWorld("pulse", sc, tune, built);
  const res: CompareResult = { id: randomUUID(), status: "running", progress: 0, scenario: sc, startedAt: Date.now(), reactive: { series: reactive.series }, wait: { series: wait.series }, pulse: { series: pulse.series } };
  const total = sc.hours * 3600;
  let n = 0;
  while (!reactive.done) {
    reactive.step(); wait.step(); pulse.step();
    if (++n % 150 === 0) { // ~5 virtual minutes
      res.progress = Math.min(0.99, reactive.time / total); onUpdate?.(res);
      await new Promise<void>((r) => setImmediate(r));
    }
  }
  res.reactive.summary = reactive.summary(); res.wait.summary = wait.summary(); res.pulse.summary = pulse.summary();
  res.verdict = verdict(res.reactive.summary, res.pulse.summary);
  res.verdictVsWait = verdict(res.wait.summary, res.pulse.summary);
  res.status = "done"; res.progress = 1; res.finishedAt = Date.now(); onUpdate?.(res);
  return res;
}
