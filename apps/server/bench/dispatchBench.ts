/**
 * Dispatch benchmark: v1 "nearest driver" vs v2 "scored + batch (Hungarian)".
 * Default = equal reach (5 km) so only scoring + batch matching differ. --escalate 1 adds the production 30 s escalation.
 * Use --drivers 180 to see an over-saturated fleet.
 * Same seeded demand, same drivers, same accept/decline behaviour — only the policy differs.
 *
 *   npm run bench -w @raaha/server -- --requests 1000 --drivers 180 --seeds 5
 */
import { destinationPoint, haversineKm, type DriverPosition, type LatLng } from "@raaha/shared";
import { assignBatch, assignNearest, type BatchRequest } from "../src/dispatch/batch";
import { generateCandidates } from "../src/dispatch/candidates";
import { DECLINE_COOLDOWN_MS, ESCALATED_RADIUS_KM, RADII_KM } from "../src/dispatch/config";
import { fallbackEtaSec } from "../src/dispatch/eta";
import { scoreDriver } from "../src/dispatch/scoring";
import { GeoIndex } from "../src/geoIndex";

const arg = (k: string, d: number) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? Number(process.argv[i + 1]) : d; };
const ESCALATE = arg("escalate", 0) === 1; // 1 = v2 widens to 8 km after 30 s (production behaviour)
const N_REQ = arg("requests", 1000), N_DRV = arg("drivers", 450), SEEDS = arg("seeds", 5), SEED0 = arg("seed", 1);

const HORIZON = 7200;          // 2 simulated hours
const BATCH_S = 2;             // intelligent policy collects requests for 2 s
const GIVE_UP_S = 60;          // unmatched after this long
const CENTER: LatLng = { lat: 12.9759, lng: 77.6055 };
const HOTSPOTS = [0, 1, 2, 3].map((i) => destinationPoint(CENTER, i * 90 + 30, 2.5));

function rng(seed: number) { // mulberry32: good statistical quality (a plain LCG clusters points along lines)
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Req { id: number; t: number; pickup: LatLng; dropKm: number; dropBearing: number; tripSec: number; tried: Set<string>; heldUntil?: number }
interface Drv { id: string; pos: LatLng; rating: number; acceptance: number; cancelRate: number; idleSince: number; busyUntil: number; idleTotal: number; trips: number; lastFree: number; declinedAt: number }

function scenario(seed: number) {
  const r = rng(seed);
  const around = (c: LatLng, km: number) => destinationPoint(c, r() * 360, Math.sqrt(r()) * km);
  const drivers: Drv[] = Array.from({ length: N_DRV }, (_, i) => ({
    id: `d${i}`, pos: around(CENTER, 5), rating: 3.8 + r() * 1.2, acceptance: 0.6 + r() * 0.38, cancelRate: r() * 0.1,
    idleSince: 0, busyUntil: 0, idleTotal: 0, trips: 0, lastFree: 0, declinedAt: -1e9,
  }));
  // 50% of demand arrives in 12 short bursts (concurrent requests → contention), the rest is uniform.
  const bursts = Array.from({ length: 12 }, () => 300 + r() * (HORIZON - 900));
  const reqs: Req[] = Array.from({ length: N_REQ }, (_, id) => {
    const t = r() < 0.5 ? bursts[Math.floor(r() * bursts.length)]! + r() * 300 : r() * HORIZON;
    const pickup = r() < 0.7 ? around(HOTSPOTS[Math.floor(r() * HOTSPOTS.length)]!, 1.3) : around(CENTER, 5);
    return { id, t: Math.floor(t), pickup, dropKm: 2 + r() * 6, dropBearing: r() * 360, tripSec: (8 + r() * 17) * 60, tried: new Set<string>() };
  }).sort((a, b) => a.t - b.t);
  return { drivers, reqs, accept: rng(seed * 7919 + 13) };
}

function percentile(a: number[], p: number) { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))]! : 0; }
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const std = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

function simulate(policy: "nearest" | "intelligent", seed: number) {
  const { drivers, reqs, accept } = scenario(seed);
  const idx = new GeoIndex();
  const byId = new Map(drivers.map((d) => [d.id, d]));
  const free = new Set(drivers.map((d) => d.id));
  const pos = (d: Drv): DriverPosition => ({ id: d.id, ...d.pos, heading: 0, speed: 0, vehicleType: "mini", ts: 0 });
  drivers.forEach((d) => idx.upsert(pos(d)));
  const takeOut = (d: Drv, t: number) => { idx.remove(d.id); free.delete(d.id); d.idleTotal += t - d.lastFree; };
  const putBack = (d: Drv, t: number) => { idx.upsert(pos(d)); free.add(d.id); d.lastFree = t; };

  let next = 0;
  const pending: Req[] = [];
  const offers: { req: Req; d: Drv; at: number; etaSec: number; willAccept: boolean }[] = [];
  const etaAtAccept: number[] = [], wait: number[] = [], offersPerRide: number[] = [];
  const offerCount = new Map<number, number>();
  let unmatched = 0; 

  for (let t = 0; t < HORIZON + 600; t++) {
    // drivers finishing trips come back at their drop location
    for (const d of drivers) if (d.busyUntil && d.busyUntil <= t && !free.has(d.id)) { d.busyUntil = 0; d.idleSince = t; putBack(d, t); }
    while (next < reqs.length && reqs[next]!.t <= t) pending.push(reqs[next++]!);
    // resolve offers
    for (let i = offers.length - 1; i >= 0; i--) {
      const o = offers[i]!;
      if (o.at > t) continue;
      offers.splice(i, 1);
      o.req.heldUntil = undefined;
      if (o.willAccept) {
        etaAtAccept.push(o.etaSec); wait.push(t - o.req.t + o.etaSec); offersPerRide.push(offerCount.get(o.req.id) ?? 1);
        o.d.busyUntil = t + o.etaSec + o.req.tripSec; o.d.trips++;
        o.d.pos = destinationPoint(o.req.pickup, o.req.dropBearing, o.req.dropKm); // drop-off location
      } else {
        o.req.tried.add(o.d.id); o.d.declinedAt = t; putBack(o.d, t); pending.push(o.req);
      }
    }
    // expire
    for (let i = pending.length - 1; i >= 0; i--) if (t - pending[i]!.t > GIVE_UP_S) { unmatched++; pending.splice(i, 1); }

    const dispatchNow = policy === "nearest" || t % BATCH_S === 0;
    if (!dispatchNow || !pending.length || !free.size) continue;

    const batch: BatchRequest[] = pending.map((rq) => ({
      id: String(rq.id),
      candidates: generateCandidates((c, rad, vt) => idx.nearby(c, rad, vt), rq.pickup, "mini", {
        radiiKm: policy === "nearest" ? [5] : ESCALATE ? (t - rq.t >= 30 ? [...RADII_KM, ESCALATED_RADIUS_KM] : RADII_KM) : [1, 2, 5], // default: same 5 km reach as the baseline minCount: policy === "nearest" ? 1 : undefined,
        exclude: rq.tried, isBusy: () => false, recentlyDeclined: (id) => t - byId.get(id)!.declinedAt < DECLINE_COOLDOWN_MS,
      }).map((c) => {
        const d = byId.get(c.id)!;
        const etaSec = fallbackEtaSec(c.distanceKm);
        const result = scoreDriver({ etaMin: etaSec / 60, rating: d.rating, acceptanceRate: d.acceptance, cancelRate: d.cancelRate, position: d.pos, idleSince: new Date(d.idleSince * 1000) }, rq.pickup, t * 1000);
        return { driverId: c.id, distanceKm: c.distanceKm, etaMin: etaSec / 60, score: result.score, result };
      }),
    }));
    const assigned = policy === "nearest" ? assignNearest(batch) : assignBatch(batch);
    for (const [rid, c] of assigned) {
      const rq = pending.find((p) => String(p.id) === rid)!;
      const d = byId.get(c.driverId)!;
      pending.splice(pending.indexOf(rq), 1);
      takeOut(d, t);
      offerCount.set(rq.id, (offerCount.get(rq.id) ?? 0) + 1);
      const ok = accept() < d.acceptance;
      offers.push({ req: rq, d, at: t + (ok ? 4 : 10), etaSec: Math.round(c.etaMin * 60), willAccept: ok }); // drivers take ~4 s to accept, ~10 s to decline
    }
  }
  const idle = drivers.map((d) => d.idleTotal + (free.has(d.id) ? HORIZON - d.lastFree : 0));
  void haversineKm;
  return {
    matched: wait.length, unmatchedPct: (unmatched / reqs.length) * 100,
    etaAvg: mean(etaAtAccept) / 60, etaP95: percentile(etaAtAccept, 0.95) / 60,
    waitAvg: mean(wait) / 60, waitP95: percentile(wait, 0.95) / 60,
    offersPerRide: mean(offersPerRide), idleStdMin: std(idle) / 60, tripsStd: std(drivers.map((d) => d.trips)),
  };
}

type M = ReturnType<typeof simulate>;
const avg = (rs: M[]): M => Object.fromEntries((Object.keys(rs[0]!) as (keyof M)[]).map((k) => [k, mean(rs.map((r) => r[k]))])) as M;

const base: M[] = [], smart: M[] = [];
for (let s = 0; s < SEEDS; s++) { base.push(simulate("nearest", SEED0 + s)); smart.push(simulate("intelligent", SEED0 + s)); }
const a = avg(base), b = avg(smart);

const rows: [string, keyof M, string, boolean][] = [
  ["Avg pickup ETA at assignment (min)", "etaAvg", "", true],
  ["P95 pickup ETA at assignment (min)", "etaP95", "", true],
  ["Avg wait to pickup incl. matching (min)", "waitAvg", "", true],
  ["P95 wait to pickup incl. matching (min)", "waitP95", "", true],
  ["Unmatched requests (%)", "unmatchedPct", "", true],
  ["Offers per matched ride", "offersPerRide", "", true],
  ["Driver idle-time std dev (min)", "idleStdMin", "", true],
  ["Trips per driver std dev", "tripsStd", "", true],
];
console.log(`\nDispatch benchmark — ${N_REQ} requests, ${N_DRV} drivers, ${SEEDS} seeds (avg), 2 h simulated, ${ESCALATE ? "v2 with 30 s escalation to 8 km" : "equal 5 km reach for both policies"}\n`);
console.log("Metric".padEnd(44) + "Nearest (v1)".padStart(14) + "Intelligent".padStart(14) + "Change".padStart(10));
console.log("-".repeat(82));
for (const [label, k] of rows) {
  const x = a[k], y = b[k], pct = x === 0 ? 0 : ((y - x) / x) * 100;
  console.log(label.padEnd(44) + x.toFixed(2).padStart(14) + y.toFixed(2).padStart(14) + `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`.padStart(10));
}
console.log("\n(lower is better for every row)\n");
