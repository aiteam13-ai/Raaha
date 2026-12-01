import { destinationPoint, haversineKm, type DriverPosition, type LatLng } from "@raaha/shared";
import { assignBatch, type BatchRequest } from "../dispatch/batch";
import { generateCandidates } from "../dispatch/candidates";
import { DECLINE_COOLDOWN_MS, RADII_KM } from "../dispatch/config";
import { fallbackEtaSec } from "../dispatch/eta";
import { scoreDriver } from "../dispatch/scoring";
import { GeoIndex } from "../geoIndex";
import { intensity, sampleDriverStart, sampleDrop, samplePickup } from "../sim/demand";
import { Rng } from "../sim/rng";
import { ForecastModel, seedFromDemand } from "./forecast";
import { creditFor, isBreach, promiseFor, GUARANTEE } from "./guarantee";
import { DEFAULT_REPOSITION, planRepositions, type RepositionConfig } from "./reposition";
import { zoneCenter as zoneCenterOf, zoneOf, zonesNear, type ZoneId } from "./zones";

/** wait = drivers stay where their last trip ended; chase = drivers drive toward where demand recently was (the "surge map" status quo); pulse = forecast-driven, coordinated repositioning. */
export type Policy = "wait" | "chase" | "pulse";
const ROAD = 1.35, SPEED_KMH = 28, DT = 2, BATCH_S = 2, GIVE_UP_S = 60;
const EPOCH = Date.UTC(2026, 0, 5, 0, 0, 0); // a Monday 00:00 UTC; the virtual clock counts from here

export interface Scenario {
  seed: number; drivers: number; hours: number; startHour: number; requestsPerMin: number; declineRate: number;
  /** How much the forecast's history under/over-states real demand (1 = accurate). Used for robustness tests. */
  priorScale: number;
}
export const DEFAULT_SCENARIO: Scenario = { seed: 42, drivers: 500, hours: 4, startHour: 7, requestsPerMin: 11, declineRate: 0.15, priorScale: 1 };

export interface PulseTuning {
  complianceRate: number; planEverySec: number; cooldownSec: number; repositionBonusWindowSec: number; guarantee: boolean;
  reposition: RepositionConfig; horizonMin: number;
  /** Baseline "chase" behaviour: how often an idle driver reacts to the live surge map, and how far they will drive. */
  chaseProb: number; chaseKm: number; chaseRatio: number;
}
export const DEFAULT_TUNING: PulseTuning = {
  complianceRate: 0.85, planEverySec: 30, cooldownSec: 180, repositionBonusWindowSec: 900, guarantee: true,
  reposition: DEFAULT_REPOSITION, horizonMin: 10, chaseProb: 0.3, chaseKm: 3, chaseRatio: 1.5,
};

interface Req { id: number; t: number; pickup: LatLng; drop: LatLng; tripSec: number; patienceSec: number }
interface Drv {
  id: string; idx: number; pos: LatLng; rating: number; acceptance: number; cancelRate: number;
  state: "idle" | "moving" | "held" | "busy"; busyUntil: number; idleSince: number; declinedAt: number;
  target?: LatLng; targetZone?: ZoneId; repoUntil: number; repoZone?: ZoneId; lastMoveEnd: number;
}
export interface Bucket { t: number; waitAvgMin: number; etaAvgMin: number; cancelRate: number; deadKm: number; deadKmPerRide: number; requests: number; matched: number; keptRate: number | null }
export interface Summary {
  policy: Policy; requests: number; matched: number; completed: number; cancelled: number; unmatched: number;
  etaAvgMin: number; etaP95Min: number; waitAvgMin: number; waitP95Min: number; cancelRate: number;
  deadKm: number; pickupKm: number; repositionKm: number; deadKmPerRide: number;
  promises: number; kept: number; keptRate: number | null; creditsInr: number; badgeRate: number;
  repositionMoves: number; repositionCompliance: number;
}

/** Deterministic pseudo-random number from (seed, a, b): both policies see identical driver/rider behaviour for the same pair. */
function hash01(seed: number, a: number, b: number): number {
  let h = (seed ^ Math.imul(a + 1, 0x9e3779b1) ^ Math.imul(b + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d); h = Math.imul(h ^ (h >>> 15), 0x846ca68b); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

export function buildScenario(sc: Scenario): { drivers: { pos: LatLng; rating: number; acceptance: number; cancelRate: number }[]; reqs: Req[] } {
  const r = new Rng(sc.seed);
  const drivers = Array.from({ length: sc.drivers }, () => ({
    pos: sampleDriverStart(r, sc.startHour), rating: 3.8 + r.next() * 1.2, acceptance: 0.7 + r.next() * 0.28, cancelRate: r.next() * 0.06,
  }));
  const reqs: Req[] = [];
  for (let m = 0; m < sc.hours * 60; m++) {
    const hour = (sc.startHour + m / 60) % 24;
    const n = r.poisson(sc.requestsPerMin * intensity(hour));
    for (let i = 0; i < n; i++) {
      const p = samplePickup(r, hour).at, d = sampleDrop(r, p).at;
      reqs.push({ id: reqs.length, t: m * 60 + Math.floor(r.float(0, 60)), pickup: p, drop: d, tripSec: (haversineKm(p, d) * ROAD / SPEED_KMH) * 3600 + 120, patienceSec: r.float(5, 11) * 60 });
    }
  }
  reqs.sort((a, b) => a.t - b.t).forEach((q, i) => (q.id = i));
  return { drivers, reqs };
}

/**
 * A fast, deterministic, in-memory model of a city's ride-hailing market. It runs the REAL dispatch modules
 * (candidates, scoring, Hungarian batching) and, for the Pulse policy, the real forecast model, reposition
 * planner and guarantee logic. Both policies replay the exact same demand, so any difference is the policy.
 */
export class PulseWorld {
  readonly policy: Policy;
  private t = 0;
  private drivers: Drv[];
  private byId = new Map<string, Drv>();
  private idx = new GeoIndex();
  private reqs: Req[]; private nextReq = 0;
  private pending: (Req & { promisedSec: number | null; guaranteed: boolean })[] = [];
  private offers: { req: Req & { promisedSec: number | null; guaranteed: boolean }; d: Drv; at: number; accept: boolean }[] = [];
  private model = new ForecastModel();
  private lastPlan = -1e9; private lastChase = -1e9;
  readonly series: Bucket[] = [];

  // counters
  private etas: number[] = []; private waits: number[] = [];
  private c = { requests: 0, matched: 0, completed: 0, cancelled: 0, unmatched: 0, pickupKm: 0, repoKm: 0, promises: 0, kept: 0, credits: 0, badges: 0, moves: 0, accepted: 0 };
  private fares = 0;

  constructor(policy: Policy, private sc: Scenario, private tune: PulseTuning = DEFAULT_TUNING, built = buildScenario(sc)) {
    this.policy = policy;
    this.reqs = built.reqs;
    this.drivers = built.drivers.map((d, i) => ({ id: `d${i}`, idx: i, pos: d.pos, rating: d.rating, acceptance: d.acceptance, cancelRate: d.cancelRate, state: "idle" as const, busyUntil: 0, idleSince: 0, declinedAt: -1e9, repoUntil: 0, lastMoveEnd: -1e9 }));
    for (const d of this.drivers) { this.byId.set(d.id, d); this.idx.upsert(this.dp(d)); }
    if (policy === "pulse") seedFromDemand(this.model, new Rng(sc.seed ^ 0xabcdef), sc.requestsPerMin * sc.priorScale);
    // (chase and pulse both watch recent demand; only pulse also has a seasonal history to forecast from)
  }

  get done() { return this.t >= this.sc.hours * 3600; }
  get time() { return this.t; }
  private ms() { return EPOCH + (this.sc.startHour * 3600 + this.t) * 1000; }
  private hour() { return (this.sc.startHour + this.t / 3600) % 24; }
  private dp(d: Drv): DriverPosition { return { id: d.id, ...d.pos, heading: 0, speed: 0, vehicleType: "mini", ts: 0 }; }
  private available(d: Drv) { return d.state === "idle" || d.state === "moving"; }

  step() {
    this.t += DT;
    const t = this.t;
    for (const d of this.drivers) if (d.state === "busy" && d.busyUntil <= t) { d.state = "idle"; d.idleSince = t; this.idx.upsert(this.dp(d)); }
    while (this.nextReq < this.reqs.length && this.reqs[this.nextReq]!.t <= t) this.arrive(this.reqs[this.nextReq++]!);
    if (t % 60 === 0) this.model.tickMinute(this.ms());
    if (this.policy === "pulse" && t - this.lastPlan >= this.tune.planEverySec) { this.lastPlan = t; this.plan(); }
    if (this.policy === "chase" && t - this.lastChase >= 60) { this.lastChase = t; this.chase(); }
    this.move();
    this.resolveOffers();
    this.expire();
    if (t % BATCH_S === 0 && this.pending.length) this.dispatch();
    if (t % 300 === 0) this.snapshot();
  }

  // ---- demand arrives (and Pulse learns from it) ------------------------------------------------
  private arrive(r: Req) {
    this.c.requests++;
    if (this.policy !== "wait") this.model.observe(zoneOf(r.pickup), this.ms());
    // Promise: computed the same way in both worlds; only Pulse *shows* it (the reactive world's count is hypothetical).
    const near = this.idx.nearby(r.pickup, 5).filter((x) => this.available(this.byId.get(x.id)!));
    const queued = this.pending.filter((p) => zoneOf(p.pickup) === zoneOf(r.pickup)).length;
    const pressure = Math.min(1, ((queued + 1) / (near.length + 1)) / 3);
    const p = promiseFor(near.slice(0, 6).map((x) => fallbackEtaSec(x.distanceKm)), pressure);
    if (p.guaranteed) this.c.badges++;
    this.pending.push({ ...r, promisedSec: p.guaranteed ? p.promisedMin! * 60 : null, guaranteed: p.guaranteed });
  }

  // ---- Pulse: forecast → plan → drivers start moving --------------------------------------------
  private plan() {
    const ms = this.ms();
    const zones = this.model.predictAll(ms, this.tune.horizonMin).map((f) => ({ zone: f.zone, predicted: f.predicted, confidence: f.confidence }));
    const idle = this.drivers.filter((d) => d.state === "idle" && this.t - d.lastMoveEnd >= this.tune.cooldownSec && this.t - d.idleSince >= 30).map((d) => ({ id: d.id, pos: d.pos }));
    const inbound = new Map<ZoneId, number>();
    for (const d of this.drivers) if (d.state === "moving" && d.targetZone) inbound.set(d.targetZone, (inbound.get(d.targetZone) ?? 0) + 1);
    for (const m of planRepositions(zones, idle, inbound, this.tune.reposition)) {
      const d = this.byId.get(m.driverId)!;
      if (hash01(this.sc.seed, d.idx, Math.floor(this.t / this.tune.planEverySec) + 7919) >= this.tune.complianceRate) continue; // driver ignores the suggestion
      d.state = "moving"; d.target = m.to; d.targetZone = m.zone; this.c.moves++;
    }
  }

  /**
   * Status-quo behaviour: each idle driver looks at the live "demand ÷ drivers" map around them and, some of the
   * time, drives to the hottest nearby zone. Nobody coordinates, so the same few zones attract everyone (herding),
   * and the map shows where demand *was*.
   */
  private chase() {
    const present = new Map<ZoneId, number>();
    for (const d of this.drivers) if (d.state === "idle") { const z = zoneOf(d.pos); present.set(z, (present.get(z) ?? 0) + 1); }
    const round = Math.floor(this.t / 60);
    for (const d of this.drivers) {
      if (d.state !== "idle" || this.t - d.idleSince < 180 || this.t - d.lastMoveEnd < 300) continue;
      if (hash01(this.sc.seed + 5, d.idx, round) >= this.tune.chaseProb) continue;
      const here = zoneOf(d.pos), hereScore = this.model.recentRate(here) / (1 + (present.get(here) ?? 0));
      let best: ZoneId | null = null, bestScore = Math.max(0.02, hereScore * this.tune.chaseRatio);
      for (const z of zonesNear(d.pos, this.tune.chaseKm)) {
        const s = this.model.recentRate(z) / (1 + (present.get(z) ?? 0));
        if (s > bestScore) { bestScore = s; best = z; }
      }
      if (best) { d.state = "moving"; d.target = zoneCenterOf(best); d.targetZone = best; this.c.moves++; present.set(best, (present.get(best) ?? 0) + 1); }
    }
  }

  private move() {
    const step = (SPEED_KMH * DT) / 3600; // road km per tick
    for (const d of this.drivers) {
      if (d.state !== "moving" || !d.target) continue;
      const remaining = haversineKm(d.pos, d.target) * ROAD;
      if (remaining <= step) { this.c.repoKm += remaining; d.pos = d.target; this.arrived(d); continue; }
      const f = step / remaining;
      d.pos = { lat: d.pos.lat + (d.target.lat - d.pos.lat) * f, lng: d.pos.lng + (d.target.lng - d.pos.lng) * f };
      this.c.repoKm += step;
      this.idx.upsert(this.dp(d));
    }
  }
  private arrived(d: Drv) {
    d.state = "idle"; d.idleSince = this.t; d.lastMoveEnd = this.t; d.repoZone = d.targetZone; d.repoUntil = this.t + this.tune.repositionBonusWindowSec;
    d.target = undefined; d.targetZone = undefined; this.idx.upsert(this.dp(d));
  }

  // ---- dispatch: identical in both worlds apart from the reposition feature ---------------------
  private dispatch() {
    const t = this.t;
    const batch: BatchRequest[] = this.pending.map((q) => ({
      id: String(q.id),
      candidates: generateCandidates((c, r, vt) => this.idx.nearby(c, r, vt), q.pickup, "mini", {
        radiiKm: RADII_KM.length ? [1, 2, 5] : [5], exclude: new Set<string>(), isBusy: (id) => !this.available(this.byId.get(id)!),
        recentlyDeclined: (id) => (t - this.byId.get(id)!.declinedAt) * 1000 < DECLINE_COOLDOWN_MS,
      }).map((c) => {
        const d = this.byId.get(c.id)!, etaSec = fallbackEtaSec(c.distanceKm);
        const inZone = this.policy === "pulse" && d.repoUntil > t && d.repoZone === zoneOf(q.pickup);
        const result = scoreDriver({
          etaMin: etaSec / 60, rating: d.rating, acceptanceRate: d.acceptance, cancelRate: d.cancelRate, position: d.pos, idleSince: new Date(d.idleSince * 1000),
          repositionBonus: inZone ? 1 : 0,
        }, q.pickup, t * 1000);
        return { driverId: c.id, distanceKm: c.distanceKm, etaMin: etaSec / 60, score: result.score, result };
      }),
    }));
    const assigned = assignBatch(batch);
    for (const [rid, cand] of assigned) {
      const q = this.pending.find((p) => String(p.id) === rid)!, d = this.byId.get(cand.driverId)!;
      this.pending.splice(this.pending.indexOf(q), 1);
      d.state = "held"; this.idx.remove(d.id);
      const accept = hash01(this.sc.seed, d.idx, q.id) >= this.sc.declineRate && hash01(this.sc.seed + 1, d.idx, q.id) < d.acceptance + 0.2;
      this.offers.push({ req: q, d, at: t + (accept ? 4 : 10), accept });
    }
  }

  private resolveOffers() {
    const t = this.t;
    for (let i = this.offers.length - 1; i >= 0; i--) {
      const o = this.offers[i]!;
      if (o.at > t) continue;
      this.offers.splice(i, 1);
      const { req: q, d } = o;
      if (!o.accept) { d.declinedAt = t; d.state = d.target ? "moving" : "idle"; this.idx.upsert(this.dp(d)); this.pending.push(q); continue; }
      const km = haversineKm(d.pos, q.pickup) * ROAD, etaSec = fallbackEtaSec(haversineKm(d.pos, q.pickup));
      const wait = t - q.t + etaSec;
      this.c.matched++; this.etas.push(etaSec); this.waits.push(wait);
      d.target = undefined; d.targetZone = undefined;
      if (q.promisedSec != null) {
        this.c.promises++;
        if (isBreach(q.promisedSec, wait)) this.c.credits += creditFor(80); else this.c.kept++;
      }
      if (wait > q.patienceSec) { // the rider gives up while the driver is still on the way
        const frac = Math.max(0, Math.min(1, (q.patienceSec - (t - q.t)) / etaSec));
        this.c.cancelled++; this.c.pickupKm += km * frac;
        d.pos = { lat: d.pos.lat + (q.pickup.lat - d.pos.lat) * frac, lng: d.pos.lng + (q.pickup.lng - d.pos.lng) * frac };
        d.state = "idle"; d.idleSince = t; d.lastMoveEnd = t; this.idx.upsert(this.dp(d));
        continue;
      }
      this.c.pickupKm += km; this.c.completed++;
      this.fares += 1;
      d.state = "busy"; d.busyUntil = t + etaSec + q.tripSec; d.pos = q.drop; d.repoUntil = 0; d.repoZone = undefined;
    }
  }

  private expire() {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const q = this.pending[i]!;
      if (this.t - q.t > Math.min(GIVE_UP_S, q.patienceSec)) {
        this.c.unmatched++; this.pending.splice(i, 1);
        if (q.promisedSec != null) { this.c.promises++; this.c.credits += creditFor(80); } // promised but never served = broken promise
      }
    }
  }

  // ---- reporting ------------------------------------------------------------------------------------
  private pct(a: number[], p: number) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; }
  private mean(a: number[]) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0; }

  private snapshot() {
    const done = this.c.completed + this.c.cancelled;
    this.series.push({
      t: this.t, waitAvgMin: round(this.mean(this.waits) / 60), etaAvgMin: round(this.mean(this.etas) / 60),
      cancelRate: this.c.requests ? round(((this.c.cancelled + this.c.unmatched) / this.c.requests) * 100) : 0,
      deadKm: Math.round(this.c.pickupKm + this.c.repoKm), deadKmPerRide: this.c.completed ? round((this.c.pickupKm + this.c.repoKm) / this.c.completed) : 0,
      requests: this.c.requests, matched: this.c.matched, keptRate: this.c.promises ? round((this.c.kept / this.c.promises) * 100) : null,
    });
    void done;
  }

  summary(): Summary {
    const dead = this.c.pickupKm + this.c.repoKm;
    return {
      policy: this.policy, requests: this.c.requests, matched: this.c.matched, completed: this.c.completed, cancelled: this.c.cancelled, unmatched: this.c.unmatched,
      etaAvgMin: round(this.mean(this.etas) / 60), etaP95Min: round(this.pct(this.etas, 0.95) / 60), waitAvgMin: round(this.mean(this.waits) / 60), waitP95Min: round(this.pct(this.waits, 0.95) / 60),
      cancelRate: this.c.requests ? round(((this.c.cancelled + this.c.unmatched) / this.c.requests) * 100) : 0,
      deadKm: Math.round(dead), pickupKm: Math.round(this.c.pickupKm), repositionKm: Math.round(this.c.repoKm), deadKmPerRide: this.c.completed ? round(dead / this.c.completed) : 0,
      promises: this.c.promises, kept: this.c.kept, keptRate: this.c.promises ? round((this.c.kept / this.c.promises) * 100) : null, creditsInr: Math.round(this.c.credits), badgeRate: this.c.requests ? round((this.c.badges / this.c.requests) * 100) : 0,
      repositionMoves: this.c.moves, repositionCompliance: this.tune.complianceRate,
    };
  }
}
const round = (n: number) => Math.round(n * 10) / 10;
export { GUARANTEE, destinationPoint };
