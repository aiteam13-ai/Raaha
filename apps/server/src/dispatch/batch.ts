import { BATCH_GREEDY_LIMIT } from "./config";
import type { ScoreResult } from "./scoring";

export interface ScoredCandidate { driverId: string; distanceKm: number; etaMin: number; score: number; result: ScoreResult }
export interface BatchRequest { id: string; candidates: ScoredCandidate[] }
export type Assignment = Map<string, ScoredCandidate>; // requestId -> chosen candidate

const INF = 1e18;
const BIG = 1e6; // cost of an infeasible (request, driver) pair

/**
 * Hungarian algorithm (Kuhn–Munkres, O(n²m)) for rectangular cost matrices.
 * Returns, for each row, the assigned column index (every row gets one when rows ≤ cols).
 */
export function hungarian(cost: number[][]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  const m = cost[0]!.length;
  if (n > m) { // transpose so rows ≤ cols, then invert the mapping
    const t = Array.from({ length: m }, (_, j) => cost.map((row) => row[j]!));
    const colToRow = hungarian(t);
    const out = new Array<number>(n).fill(-1);
    colToRow.forEach((row, col) => { if (row >= 0) out[row] = col; });
    return out;
  }
  const u = new Array<number>(n + 1).fill(0), v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0), way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(INF), used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = INF, j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) { minv[j] = cur; way[j] = j0; }
        if (minv[j]! < delta) { delta = minv[j]!; j1 = j; }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) { u[p[j]!] = u[p[j]!]! + delta; v[j] = v[j]! - delta; } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do { const j1 = way[j0]!; p[j0] = p[j1]!; j0 = j1; } while (j0 !== 0);
  }
  const out = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]! > 0) out[p[j]! - 1] = j - 1;
  return out;
}

/** Globally optimal: maximise the number of matched requests, then total score (cost = 1 − score). */
export function assignOptimal(reqs: BatchRequest[]): Assignment {
  const drivers = [...new Set(reqs.flatMap((r) => r.candidates.map((c) => c.driverId)))];
  const out: Assignment = new Map();
  if (!reqs.length || !drivers.length) return out;
  const col = new Map(drivers.map((d, i) => [d, i]));
  const cost = reqs.map(() => new Array<number>(drivers.length).fill(BIG));
  reqs.forEach((r, i) => r.candidates.forEach((c) => { cost[i]![col.get(c.driverId)!] = 1 - c.score; }));
  const pick = hungarian(cost);
  pick.forEach((j, i) => {
    if (j < 0 || cost[i]![j]! >= BIG) return;
    const c = reqs[i]!.candidates.find((x) => x.driverId === drivers[j]);
    if (c) out.set(reqs[i]!.id, c);
  });
  return out;
}

/** Fallback for very large batches: best-score-first greedy. */
export function assignGreedy(reqs: BatchRequest[]): Assignment {
  const pairs = reqs.flatMap((r) => r.candidates.map((c) => ({ id: r.id, c }))).sort((a, b) => b.c.score - a.c.score);
  const out: Assignment = new Map(), usedD = new Set<string>();
  for (const { id, c } of pairs) {
    if (out.has(id) || usedD.has(c.driverId)) continue;
    out.set(id, c); usedD.add(c.driverId);
  }
  return out;
}

/** Baseline v1 policy: requests in arrival order each take the nearest free driver. */
export function assignNearest(reqs: BatchRequest[]): Assignment {
  const out: Assignment = new Map(), used = new Set<string>();
  for (const r of reqs) {
    const best = [...r.candidates].filter((c) => !used.has(c.driverId)).sort((a, b) => a.distanceKm - b.distanceKm)[0];
    if (best) { out.set(r.id, best); used.add(best.driverId); }
  }
  return out;
}

export function assignBatch(reqs: BatchRequest[], limit = BATCH_GREEDY_LIMIT): Assignment {
  return reqs.length > limit ? assignGreedy(reqs) : assignOptimal(reqs);
}
