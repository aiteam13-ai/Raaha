/** Grid search for planner settings. Tunes on --seeds starting at --seed, validates the best few on held-out seeds. */
import { runComparison } from "../src/pulse/compare";
import { DEFAULT_SCENARIO, DEFAULT_TUNING, type PulseTuning, type Scenario } from "../src/pulse/world";
const arg = (k: string, d: number) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const drivers = arg("drivers", DEFAULT_SCENARIO.drivers), rpm = arg("rpm", DEFAULT_SCENARIO.requestsPerMin);
const TRAIN = [1, 2], HOLD = [101, 102, 103];
async function score(sc: Scenario, t: PulseTuning, seeds: number[]) {
  let eta = 0, dead = 0, wait = 0, canc = 0, kept = 0;
  for (const s of seeds) { const v = (await runComparison({ ...sc, seed: s }, t)).verdict!; eta += v.etaImprovementPct; dead += v.deadKmImprovementPct; wait += v.waitImprovementPct; canc += v.cancelImprovementPct; kept += v.keptRate ?? 0; }
  const n = seeds.length; return { eta: eta / n, dead: dead / n, wait: wait / n, canc: canc / n, kept: kept / n };
}
const sc: Scenario = { ...DEFAULT_SCENARIO, drivers, requestsPerMin: rpm };
const R = DEFAULT_TUNING.reposition;
const grid: { need: number; deficit: number; maxmove: number; every: number; cool: number; maxmoves: number; conf: number }[] = [];
for (const need of [1.0, 1.5, 2.0]) for (const deficit of [0.4, 0.8]) for (const maxmove of [3, 5]) for (const every of [30, 60]) for (const cool of [60, 180]) for (const maxmoves of [60, 120]) grid.push({ need, deficit, maxmove, every, cool, maxmoves, conf: 0.3 });
const results: { g: (typeof grid)[number]; r: Awaited<ReturnType<typeof score>>; obj: number }[] = [];
for (const g of grid) {
  const t: PulseTuning = { ...DEFAULT_TUNING, planEverySec: g.every, cooldownSec: g.cool, reposition: { ...R, needPerRide: g.need, minDeficit: g.deficit, maxMoveKm: g.maxmove, maxMovesPerRound: g.maxmoves, minConfidence: g.conf } };
  const r = await score(sc, t, TRAIN);
  results.push({ g, r, obj: Math.min(r.eta / 25, r.dead / 20) });
}
results.sort((a, b) => b.obj - a.obj);
console.log(`scenario: ${drivers} drivers, ${rpm} req/min — top 6 of ${grid.length} on training seeds ${TRAIN.join(",")}`);
for (const { g, r } of results.slice(0, 6)) console.log(JSON.stringify(g), `ETA ${r.eta.toFixed(1)}% dead ${r.dead.toFixed(1)}% wait ${r.wait.toFixed(1)}% cancel ${r.canc.toFixed(1)}%`);
const best = results[0]!.g;
const bt: PulseTuning = { ...DEFAULT_TUNING, planEverySec: best.every, cooldownSec: best.cool, reposition: { ...R, needPerRide: best.need, minDeficit: best.deficit, maxMoveKm: best.maxmove, maxMovesPerRound: best.maxmoves, minConfidence: best.conf } };
const h = await score(sc, bt, HOLD);
console.log(`\nHELD-OUT seeds ${HOLD.join(",")} with the best setting: ETA ${h.eta.toFixed(1)}% (target 25) · dead km ${h.dead.toFixed(1)}% (target 20) · wait ${h.wait.toFixed(1)}% · cancellations ${h.canc.toFixed(1)}% · kept ${h.kept.toFixed(1)}%`);
