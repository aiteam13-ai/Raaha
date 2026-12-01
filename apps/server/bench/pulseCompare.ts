/** npm run compare -w @raaha/server -- --drivers 420 --rpm 11 --hours 4 --seeds 5 */
import { runComparison } from "../src/pulse/compare";
import { DEFAULT_SCENARIO, DEFAULT_TUNING } from "../src/pulse/world";
const arg = (k: string, d: number) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const seeds = arg("seeds", 3), seed0 = arg("seed", 42);
const sc = { ...DEFAULT_SCENARIO, drivers: arg("drivers", DEFAULT_SCENARIO.drivers), requestsPerMin: arg("rpm", DEFAULT_SCENARIO.requestsPerMin), hours: arg("hours", DEFAULT_SCENARIO.hours), startHour: arg("start", DEFAULT_SCENARIO.startHour), priorScale: arg("prior", 1) };
const R = DEFAULT_TUNING.reposition;
const tune = {
  ...DEFAULT_TUNING, complianceRate: arg("comply", DEFAULT_TUNING.complianceRate), planEverySec: arg("every", DEFAULT_TUNING.planEverySec), cooldownSec: arg("cool", DEFAULT_TUNING.cooldownSec), horizonMin: arg("horizon", DEFAULT_TUNING.horizonMin),
  reposition: { ...R, horizonMin: arg("horizon", R.horizonMin), maxMoveKm: arg("maxmove", R.maxMoveKm), minDeficit: arg("deficit", R.minDeficit), minConfidence: arg("conf", R.minConfidence), needPerRide: arg("need", R.needPerRide), maxMovesPerRound: arg("maxmoves", R.maxMovesPerRound) },
};
const rows: Record<string, number[]> = {};
const push = (k: string, v: number | null) => { if (v != null) (rows[k] ??= []).push(v); };
for (let i = 0; i < seeds; i++) {
  const t0 = Date.now();
  const r = await runComparison({ ...sc, seed: seed0 + i }, tune);
  const a = r.reactive.summary!, b = r.pulse.summary!, v = r.verdict!, w = r.wait.summary!, vw = r.verdictVsWait!;
  console.log(`seed ${seed0 + i}: ${a.requests} req | ETA ${a.etaAvgMin}→${b.etaAvgMin} min (${v.etaImprovementPct}%) | dead km/ride ${a.deadKmPerRide}→${b.deadKmPerRide} (${v.deadKmImprovementPct}%) [pickup ${a.pickupKm}→${b.pickupKm} km, repos ${b.repositionKm} km, completed ${a.completed}→${b.completed}] | wait ${a.waitAvgMin}→${b.waitAvgMin} | cancel ${a.cancelRate}%→${b.cancelRate}% | kept ${b.keptRate}% (react ${a.keptRate}%) | moves ${b.repositionMoves} (${b.repositionKm} km) | ${Date.now() - t0} ms\n         vs WAIT baseline: ETA ${w.etaAvgMin}→${b.etaAvgMin} (${vw.etaImprovementPct}%), dead km/ride ${w.deadKmPerRide}→${b.deadKmPerRide} (${vw.deadKmImprovementPct}%), cancel ${w.cancelRate}%→${b.cancelRate}%`);
  push("etaW", vw.etaImprovementPct); push("deadW", vw.deadKmImprovementPct);
  push("eta", v.etaImprovementPct); push("dead", v.deadKmImprovementPct); push("wait", v.waitImprovementPct); push("cancel", v.cancelImprovementPct); push("kept", b.keptRate);
}
const m = (a: number[] = []) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : "n/a");
console.log(`\nAVERAGE over ${seeds} seeds: ETA −${m(rows.eta)}% (target 25) · dead km/ride −${m(rows.dead)}% (target 20) · wait −${m(rows.wait)}% · cancellations −${m(rows.cancel)}% · promises kept ${m(rows.kept)}% (target 90)`);
console.log(`vs drivers WAITING in place: ETA −${m(rows.etaW)}% · dead km/ride −${m(rows.deadW)}%`);
