import { describe, expect, it } from "vitest";
import { destinationPoint, type DriverPosition } from "@raaha/shared";
import { assignBatch, assignGreedy, assignNearest, assignOptimal, hungarian, type BatchRequest, type ScoredCandidate } from "../src/dispatch/batch";
import { generateCandidates, type NearbyFn } from "../src/dispatch/candidates";
import { EtaService, fallbackEtaSec } from "../src/dispatch/eta";
import { scoreDriver, type DriverFeatures } from "../src/dispatch/scoring";
import { GeoIndex } from "../src/geoIndex";

const P = { lat: 12.9759, lng: 77.6055 };
const base = (o: Partial<DriverFeatures> = {}): DriverFeatures => ({
  etaMin: 5, rating: 4.5, acceptanceRate: 0.8, cancelRate: 0.05, position: destinationPoint(P, 0, 1), heading: null, speedMps: 0, idleSince: null, ...o,
});
const s = (f: DriverFeatures, now = Date.now()) => scoreDriver(f, P, now).score;

describe("scoring", () => {
  it("is monotonic in each factor", () => {
    expect(s(base({ etaMin: 2 }))).toBeGreaterThan(s(base({ etaMin: 8 })));
    expect(s(base({ rating: 5 }))).toBeGreaterThan(s(base({ rating: 3.5 })));
    expect(s(base({ acceptanceRate: 0.95 }))).toBeGreaterThan(s(base({ acceptanceRate: 0.4 })));
    expect(s(base({ cancelRate: 0.02 }))).toBeGreaterThan(s(base({ cancelRate: 0.3 })));
    expect(s(base({ repositionBonus: 1 }))).toBeGreaterThan(s(base({ repositionBonus: 0 })));
    const now = Date.now();
    expect(s(base({ idleSince: new Date(now - 15 * 60_000) }), now)).toBeGreaterThan(s(base({ idleSince: new Date(now - 1 * 60_000) }), now));
  });
  it("rewards a driver heading toward the pickup over one heading away", () => {
    const pos = destinationPoint(P, 0, 1); // driver is north of pickup → toward pickup is south (180°)
    const toward = s(base({ position: pos, heading: 180, speedMps: 8 }));
    const away = s(base({ position: pos, heading: 0, speedMps: 8 }));
    const stationary = s(base({ position: pos, heading: 0, speedMps: 0 }));
    expect(toward).toBeGreaterThan(stationary);
    expect(stationary).toBeGreaterThan(away);
  });
  it("clamps out-of-range inputs and never returns NaN", () => {
    const r = scoreDriver(base({ etaMin: 999, rating: 99, acceptanceRate: 7, cancelRate: -1 }), P);
    expect(Number.isFinite(r.score)).toBe(true);
    for (const f of r.factors) { expect(f.value).toBeGreaterThanOrEqual(0); expect(f.value).toBeLessThanOrEqual(1); }
  });
  it("explains the top reasons in plain language, at most two", () => {
    const r = scoreDriver(base({ etaMin: 1.2, rating: 4.9, acceptanceRate: 0.95 }), P);
    expect(r.reasons.length).toBeLessThanOrEqual(2);
    expect(r.reasons[0]).toMatch(/min away/);
    expect(r.factors).toHaveLength(7);
    expect(r.factors.find((f) => f.key === "cancelRisk")!.contribution).toBeLessThanOrEqual(0);
  });
  it("score equals the sum of factor contributions", () => {
    const r = scoreDriver(base({ idleSince: new Date(Date.now() - 600_000), heading: 180, speedMps: 5 }), P);
    expect(r.score).toBeCloseTo(r.factors.reduce((a, f) => a + f.contribution, 0), 10);
  });
});

// Seeded PRNG for reproducible random matrices.
const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);

function bruteForceMin(cost: number[][]): number {
  const n = cost.length, m = cost[0]!.length, k = Math.min(n, m);
  let best = Infinity;
  const rec = (row: number, usedCols: number, picked: number, sum: number, skipped: number) => {
    if (row === n) { if (picked === k) best = Math.min(best, sum); return; }
    for (let c = 0; c < m; c++) if (!(usedCols & (1 << c))) rec(row + 1, usedCols | (1 << c), picked + 1, sum + cost[row]![c]!, skipped);
    if (n - (row + 1) >= k - picked) rec(row + 1, usedCols, picked, sum, skipped + 1); // leave this row unassigned (n > m)
  };
  rec(0, 0, 0, 0, 0);
  return best;
}

describe("hungarian", () => {
  it("matches brute force on random square and rectangular matrices", () => {
    const r = rng(7);
    for (let t = 0; t < 120; t++) {
      const n = 1 + Math.floor(r() * 6), m = 1 + Math.floor(r() * 6);
      const cost = Array.from({ length: n }, () => Array.from({ length: m }, () => Math.round(r() * 100) / 10 - 3));
      const pick = hungarian(cost);
      const cols = pick.filter((c) => c >= 0);
      expect(new Set(cols).size).toBe(cols.length);          // no column used twice
      expect(cols.length).toBe(Math.min(n, m));              // maximal matching
      const total = pick.reduce((sum, c, i) => sum + (c >= 0 ? cost[i]![c]! : 0), 0);
      expect(total).toBeCloseTo(bruteForceMin(cost), 6);
    }
  });
  it("handles empty input", () => { expect(hungarian([])).toEqual([]); });
});

const cand = (driverId: string, score: number, distanceKm = 1): ScoredCandidate => ({ driverId, score, distanceKm, etaMin: distanceKm * 2, result: { score, factors: [], reasons: [] } });

describe("batch assignment", () => {
  const reqs: BatchRequest[] = [
    { id: "R1", candidates: [cand("d1", 0.9, 0.5), cand("d2", 0.8, 0.9)] },
    { id: "R2", candidates: [cand("d1", 0.85, 0.6)] }, // only d1 can serve R2
  ];
  it("optimal serves both riders where greedy and nearest serve only one", () => {
    expect(assignGreedy(reqs).size).toBe(1);
    expect(assignNearest(reqs).size).toBe(1);
    const opt = assignOptimal(reqs);
    expect(opt.size).toBe(2);
    expect(opt.get("R1")!.driverId).toBe("d2");
    expect(opt.get("R2")!.driverId).toBe("d1");
  });
  it("never assigns one driver twice", () => {
    const many: BatchRequest[] = Array.from({ length: 8 }, (_, i) => ({ id: `r${i}`, candidates: ["a", "b", "c"].map((d, k) => cand(d, 0.5 + ((i + k) % 3) / 10)) }));
    const a = assignOptimal(many);
    expect(a.size).toBe(3);
    expect(new Set([...a.values()].map((c) => c.driverId)).size).toBe(3);
  });
  it("falls back to greedy above the size limit", () => {
    const r = rng(3);
    const big: BatchRequest[] = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, candidates: Array.from({ length: 5 }, (_, k) => cand(`d${(i + k) % 70}`, r())) }));
    const a = assignBatch(big);
    expect(a.size).toBeGreaterThan(40);
    expect(new Set([...a.values()].map((c) => c.driverId)).size).toBe(a.size);
  });
  it("returns nothing when there are no candidates", () => { expect(assignBatch([{ id: "x", candidates: [] }]).size).toBe(0); });
});

describe("candidate generation", () => {
  const mk = (n: number, km: number): DriverPosition => ({ id: `d${n}`, ...destinationPoint(P, n * 40, km), heading: 0, speed: 0, vehicleType: "mini", ts: 0 });
  const idx = new GeoIndex();
  [mk(1, 0.5), mk(2, 1.5), mk(3, 1.8), mk(4, 3), mk(5, 3.5), mk(6, 7)].forEach((d) => idx.upsert(d));
  const nearby: NearbyFn = (c, r, vt) => idx.nearby(c, r, vt);
  const ctx = { exclude: new Set<string>(), isBusy: () => false };

  it("expands 1 → 2 → 4 km until enough candidates", () => {
    expect(generateCandidates(nearby, P, "mini", { ...ctx, minCount: 1 }).map((c) => c.id)).toEqual(["d1"]);
    expect(generateCandidates(nearby, P, "mini", { ...ctx, minCount: 3 }).map((c) => c.id)).toEqual(["d1", "d2", "d3"]);
    expect(generateCandidates(nearby, P, "mini", { ...ctx, minCount: 99 }).map((c) => c.id)).toEqual(["d1", "d2", "d3", "d4", "d5"]); // 4 km cap
    expect(generateCandidates(nearby, P, "mini", { ...ctx, minCount: 99, radiiKm: [1, 2, 4, 8] }).map((c) => c.id)).toContain("d6");
  });
  it("filters excluded, busy and recently declined drivers", () => {
    const c = generateCandidates(nearby, P, "mini", { exclude: new Set(["d1"]), isBusy: (id) => id === "d2", recentlyDeclined: (id) => id === "d3", minCount: 1, radiiKm: [4] });
    expect(c.map((x) => x.id)).toEqual(["d4", "d5"]);
  });
});

describe("EtaService", () => {
  const okFetch = (calls: string[]) => (async (url: string) => {
    calls.push(url);
    const n = (url.match(/sources=([\d;]+)/)![1]!).split(";").length;
    return { ok: true, json: async () => ({ durations: Array.from({ length: n }, (_, i) => [60 * (i + 1)]) }) } as Response;
  }) as unknown as typeof fetch;

  it("fetches one batched table call and caches results", async () => {
    const calls: string[] = [];
    const eta = new EtaService({ fetcher: okFetch(calls), osrmUrl: "http://osrm.test" });
    const origins = [destinationPoint(P, 0, 1), destinationPoint(P, 90, 2), destinationPoint(P, 180, 3)];
    expect(await eta.etas(origins, P)).toEqual([60, 120, 180]);
    expect(calls).toHaveLength(1);
    expect(await eta.etas(origins, P)).toEqual([60, 120, 180]); // served from cache
    expect(calls).toHaveLength(1);
    expect(eta.hits).toBe(3);
  });
  it("falls back to haversine × road factor when OSRM fails", async () => {
    const eta = new EtaService({ fetcher: (async () => { throw new Error("down"); }) as unknown as typeof fetch });
    const o = destinationPoint(P, 0, 2);
    const [sec] = await eta.etas([o], P);
    expect(sec).toBe(fallbackEtaSec(2));
    expect(eta.fallbacks).toBe(1);
    expect(fallbackEtaSec(2)).toBeGreaterThan(fallbackEtaSec(1));
  });
});
