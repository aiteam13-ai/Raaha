import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import type { Ride } from "@prisma/client";
import type { Server } from "socket.io";
import {
  PULSE_EVENTS, haversineKm, pulseConfigSchema, type ForecastView, type GuaranteeOffer, type LatLng, type PulseConfig, type PulseScoreDto, type PulseStatus, type RepositionDto, type VehicleType,
} from "@raaha/shared";
import { prisma } from "../db";
import type { DispatchService } from "../dispatch";
import { fallbackEtaSec } from "../dispatch/eta";
import type { LocationService } from "../location";
import type { PaymentService } from "../payments";
import type { RideService } from "../rides";
import { isTerminal } from "../rideState";
import { Rng } from "../sim/rng";
import { ForecastModel, seedFromDemand } from "./forecast";
import { GUARANTEE, creditFor, isBreach, promiseFor } from "./guarantee";
import { DEFAULT_REPOSITION, planRepositions, type RepositionConfig } from "./reposition";
import { zoneBounds, zoneCenter, zoneOf, type ZoneId } from "./zones";

const KEY = "pulse";
const EPOCH = Date.UTC(2026, 0, 5, 0, 0, 0);
const SUGGESTION_TTL_MS = 10 * 60_000;     // a suggestion expires after 10 (virtual) minutes
const PRE_WINDOW_MS = 15 * 60_000;         // "pre-positioned" status lasts 15 minutes
const COOLDOWN_MS = 3 * 60_000;            // don't nudge the same driver again right away
const ARRIVE_KM = 0.25;
const PLAN_EVERY_MS = 30_000;
const HORIZON_MIN = 10;

interface Active { id: string; driverId: string; zone: ZoneId; to: LatLng; distanceKm: number; expectedRides: number; bonus: number; status: "suggested" | "accepted"; createdAt: number; expiresAt: number }
type SimClock = { isRunning: boolean; timeScaleFor(riderId: string): number };

/**
 * Pulse: predictive pre-positioning and the wait-time guarantee, running on the live system.
 *  • learns demand per ~1 km zone (seasonal history + what just happened + neighbours) and logs it every minute
 *  • every 30 s turns the forecast into suggestions: "move 800 m to Koramangala, ~3 rides expected, ₹40 bonus"
 *  • pays the bonus on arrival and tells dispatch the driver is pre-positioned (a scoring feature)
 *  • promises a pickup time when confident, and credits the rider's wallet if it's missed by more than 2 min
 */
export class PulseService {
  cfg: PulseConfig = { enabled: false, guarantee: true };
  model = new ForecastModel();
  readonly events = new EventEmitter();
  reposition: RepositionConfig = DEFAULT_REPOSITION;
  /** The clock the model runs on: real time, or the simulation's virtual time while it runs. */
  clock: () => number = () => Date.now();
  sim?: SimClock;
  /** Commute Pass pickups due soon: known demand (not a forecast), added to the planner's zones with high confidence. */
  demandHints?: () => (LatLng & { count: number })[];

  private active = new Map<string, Active>();        // driverId -> open suggestion
  private pre = new Map<string, { zone: ZoneId; until: number }>();
  private lastEnd = new Map<string, number>();       // driverId -> when they last finished moving/serving (for cooldown)
  private minuteCount = new Map<ZoneId, number>();   // requests this minute per zone
  private lastMinute = -1; private lastPlan = 0;
  private windowCount = 0; private pendingPred: { dueAt: number; predicted: number; startedAt: number } | null = null; private windowStartCount = 0;
  private accuracy: { t: number; predicted: number; actual: number }[] = [];
  private guaranteeTimers = new Map<string, NodeJS.Timeout>();
  private timer?: NodeJS.Timeout;
  private started = false;

  constructor(private d: { loc: LocationService; dispatch: DispatchService; rides: RideService; payments: PaymentService; io?: Server }) {}

  async load() {
    const row = await prisma.config.findUnique({ where: { key: KEY } }).catch(() => null);
    if (row) { const p = pulseConfigSchema.safeParse(JSON.parse(row.valueJson)); if (p.success) this.cfg = p.data; }
    seedFromDemand(this.model, new Rng(7), 6); // warm start: a prior week of history from the demand profile
    return this.cfg;
  }

  async setConfig(next: PulseConfig, adminId?: string) {
    this.cfg = next;
    const valueJson = JSON.stringify(next);
    await prisma.config.upsert({ where: { key: KEY }, create: { key: KEY, valueJson, updatedBy: adminId }, update: { valueJson, updatedBy: adminId } });
    if (!next.enabled) await this.cancelAll("RAAHA Predict was turned off");
    return this.cfg;
  }

  start() {
    if (this.started) return; this.started = true;
    this.d.rides.events.on("created", (r: Ride) => this.onCreated(r));
    this.d.rides.events.on("status", (r: Ride) => void this.onStatus(r).catch((e) => console.error("pulse status", e)));
    this.d.dispatch.events.on("offer", ({ driverId }: { driverId: string }) => void this.onOffer(driverId));
    this.d.loc.addUpdateListener((pos) => { if (this.active.get(pos.id)?.status === "accepted") void this.checkArrival(pos.id, pos).catch(() => {}); });
    this.d.dispatch.repositionFeature = (id, pickup) => this.bonusFeature(id, pickup);
    this.timer = setInterval(() => { if (!this.sim?.isRunning) void this.step().catch((e) => console.error("pulse step", e)); }, 10_000);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.guaranteeTimers.forEach((t) => clearTimeout(t)); this.guaranteeTimers.clear(); this.started = false; }

  // ------------------------------------------------------------------------------ learning
  private onCreated(r: Ride) {
    if (r.scheduledAt) return;
    const z = zoneOf({ lat: r.pickupLat, lng: r.pickupLng });
    this.model.observe(z, this.clock());
    this.minuteCount.set(z, (this.minuteCount.get(z) ?? 0) + 1);
    this.windowCount++;
    if (r.guaranteeEta) this.armGuarantee(r);
  }

  /** Advance the model's clock; call often (idempotent per minute). Plans repositions when Pulse is on. */
  /** Re-learn from a prior at `perMin` requests/min (the simulation calls this with its own demand level). */
  reseed(perMin: number) { this.model = new ForecastModel(); seedFromDemand(this.model, new Rng(7), perMin); this.lastMinute = -1; this.lastPlan = 0; this.accuracy = []; this.pendingPred = null; this.windowCount = 0; this.windowStartCount = 0; this.minuteCount.clear(); }

  private stepping = false;
  async step() {
    if (this.stepping) return;
    this.stepping = true;
    try { await this.stepInner(); } finally { this.stepping = false; }
  }
  private async stepInner() {
    const now = this.clock(), minute = Math.floor(now / 60_000);
    if (this.lastMinute < 0) this.lastMinute = minute - 1;
    for (let m = this.lastMinute + 1, n = 0; m <= minute && n < 240; m++, n++) { await this.minuteTick(m * 60_000); }
    this.lastMinute = minute;
    this.expireOld(now);
    if (this.cfg.enabled && now - this.lastPlan >= PLAN_EVERY_MS) { this.lastPlan = now; await this.plan(now); }
  }

  private async minuteTick(ts: number) {
    const supply = this.supplyByZone();
    const rows = [...this.minuteCount].slice(0, 80).map(([zoneId, requests]) => ({ zoneId, requests, idleSupply: supply.get(zoneId) ?? 0 }));
    this.model.tickMinute(ts);
    this.minuteCount.clear();
    if (rows.length) await prisma.zoneDemandLog.createMany({ data: rows }).catch(() => {});
    // forecast vs actual: every 5 minutes compare what we predicted for the last window with what happened
    if (this.pendingPred && ts >= this.pendingPred.dueAt) {
      this.accuracy.push({ t: ts, predicted: Math.round(this.pendingPred.predicted * 10) / 10, actual: this.windowCount - this.windowStartCount });
      if (this.accuracy.length > 96) this.accuracy.shift();
      this.pendingPred = null;
    }
    if (!this.pendingPred) {
      const predicted = this.model.predictAll(ts, 5).reduce((s, f) => s + f.predicted, 0);
      this.pendingPred = { dueAt: ts + 5 * 60_000, predicted, startedAt: ts }; this.windowStartCount = this.windowCount;
    }
  }

  private idleDrivers() {
    return this.d.loc.index.all().filter((p) => this.d.loc.isOnline(p.id) && !this.d.dispatch.isBusy(p.id));
  }
  private supplyByZone() {
    const m = new Map<ZoneId, number>();
    for (const p of this.idleDrivers()) { const z = zoneOf(p); m.set(z, (m.get(z) ?? 0) + 1); }
    return m;
  }

  // ------------------------------------------------------------------------------ suggestions
  private async plan(now: number) {
    const zones = this.model.predictAll(now, HORIZON_MIN).map((f) => ({ zone: f.zone, predicted: f.predicted, confidence: f.confidence }));
    for (const h of this.demandHints?.() ?? []) {
      const z = zoneOf(h), f = zones.find((x) => x.zone === z);
      if (f) { f.predicted += h.count; f.confidence = Math.max(f.confidence, 0.9); } else zones.push({ zone: z, predicted: h.count, confidence: 0.9 });
    }
    const idle = this.idleDrivers()
      .filter((p) => !this.active.has(p.id) && now - (this.lastEnd.get(p.id) ?? 0) >= COOLDOWN_MS)
      .map((p) => ({ id: p.id, pos: { lat: p.lat, lng: p.lng } as LatLng }));
    const inbound = new Map<ZoneId, number>();
    for (const a of this.active.values()) inbound.set(a.zone, (inbound.get(a.zone) ?? 0) + 1);
    const moves = planRepositions(zones, idle, inbound, this.reposition);
    if (!moves.length) return;
    const rows = moves.map((m) => ({ id: randomUUID(), driverId: m.driverId, zoneId: m.zone, toLat: m.to.lat, toLng: m.to.lng, distanceKm: m.distanceKm, expectedRides: m.expectedRides, bonus: m.bonus, status: "suggested" }));
    await prisma.repositionSuggestion.createMany({ data: rows });
    for (const r of rows) {
      const a: Active = { id: r.id, driverId: r.driverId, zone: r.zoneId, to: { lat: r.toLat, lng: r.toLng }, distanceKm: r.distanceKm, expectedRides: r.expectedRides, bonus: r.bonus, status: "suggested", createdAt: now, expiresAt: now + SUGGESTION_TTL_MS };
      this.active.set(r.driverId, a);
      this.d.io?.to(`user:${r.driverId}`).emit(PULSE_EVENTS.suggest, this.dto(a));
      this.events.emit("suggest", { driverId: r.driverId, suggestion: this.dto(a) });
    }
  }

  dto(a: Active): RepositionDto {
    return { id: a.id, zone: a.zone, to: a.to, distanceKm: a.distanceKm, expectedRides: a.expectedRides, bonus: a.bonus, expiresAt: new Date(a.expiresAt).toISOString(), status: a.status };
  }
  openFor(driverId: string): RepositionDto | null { const a = this.active.get(driverId); return a ? this.dto(a) : null; }
  isRepositioning(driverId: string) { return this.active.get(driverId)?.status === "accepted"; }

  /** Driver accepts or ignores a suggestion. Idempotent. */
  async respond(driverId: string, id: string, accept: boolean): Promise<RepositionDto | null> {
    const a = this.active.get(driverId);
    if (!a || a.id !== id) return null;
    if (!accept) {
      this.active.delete(driverId); this.lastEnd.set(driverId, this.clock());
      await prisma.repositionSuggestion.update({ where: { id }, data: { status: "ignored", respondedAt: new Date() } }).catch(() => {});
      return null;
    }
    if (a.status === "suggested") {
      a.status = "accepted";
      await prisma.repositionSuggestion.update({ where: { id }, data: { status: "accepted", respondedAt: new Date() } }).catch(() => {});
    }
    return this.dto(a);
  }

  private async checkArrival(driverId: string, pos: LatLng) {
    const a = this.active.get(driverId);
    if (!a || a.status !== "accepted" || haversineKm(pos, a.to) > ARRIVE_KM) return;
    this.active.delete(driverId);
    const now = this.clock();
    this.pre.set(driverId, { zone: a.zone, until: now + PRE_WINDOW_MS }); this.lastEnd.set(driverId, now);
    await prisma.repositionSuggestion.update({ where: { id: a.id }, data: { status: "arrived", arrivedAt: new Date() } }).catch(() => {});
    await this.d.payments.creditBonus(driverId, a.bonus, a.id).catch((e) => console.error("bonus failed", e));
    this.d.io?.to(`user:${driverId}`).emit(PULSE_EVENTS.arrived, { id: a.id, zone: a.zone, bonus: a.bonus });
    this.events.emit("arrived", { driverId, id: a.id, bonus: a.bonus });
  }

  /** A driver who gets matched mid-move no longer needs the suggestion. */
  private async onOffer(driverId: string) {
    const a = this.active.get(driverId);
    if (!a) return;
    this.active.delete(driverId); this.lastEnd.set(driverId, this.clock());
    await prisma.repositionSuggestion.update({ where: { id: a.id }, data: { status: "cancelled" } }).catch(() => {});
    this.d.io?.to(`user:${driverId}`).emit(PULSE_EVENTS.cancelled, { id: a.id });
  }

  private expireOld(now: number) {
    for (const [driverId, a] of this.active) if (a.expiresAt <= now) {
      this.active.delete(driverId); this.lastEnd.set(driverId, now);
      void prisma.repositionSuggestion.update({ where: { id: a.id }, data: { status: "expired" } }).catch(() => {});
      this.d.io?.to(`user:${driverId}`).emit(PULSE_EVENTS.cancelled, { id: a.id });
    }
    for (const [id, p] of this.pre) if (p.until <= now) this.pre.delete(id);
  }

  private async cancelAll(_why: string) {
    const ids = [...this.active.values()].map((a) => a.id);
    for (const a of this.active.values()) this.d.io?.to(`user:${a.driverId}`).emit(PULSE_EVENTS.cancelled, { id: a.id });
    this.active.clear(); this.pre.clear();
    if (ids.length) await prisma.repositionSuggestion.updateMany({ where: { id: { in: ids } }, data: { status: "cancelled" } }).catch(() => {});
  }

  /** Dispatch scoring feature: 1 if this driver was pre-positioned into the pickup's zone, else 0. */
  bonusFeature(driverId: string, pickup: LatLng): number {
    if (!this.cfg.enabled) return 0;
    const p = this.pre.get(driverId);
    return p && p.until > this.clock() && p.zone === zoneOf(pickup) ? 1 : 0;
  }

  // ------------------------------------------------------------------------------ guarantee
  /** Called while quoting: should this vehicle show a "Guaranteed pickup" badge? */
  async guaranteeFor(pickup: LatLng, vt: VehicleType): Promise<GuaranteeOffer | undefined> {
    if (!this.cfg.enabled || !this.cfg.guarantee) return undefined;
    const near = this.d.loc.availableNearby(pickup, 5, vt).slice(0, 6);
    const z = zoneOf(pickup);
    const queued = await prisma.ride.count({ where: { status: { in: ["searching", "offered"] }, vehicleType: vt, pickupLat: { gte: pickup.lat - 0.01, lte: pickup.lat + 0.01 }, pickupLng: { gte: pickup.lng - 0.01, lte: pickup.lng + 0.01 } } });
    const pressure = Math.min(1, (queued + this.model.predict(z, this.clock(), HORIZON_MIN).predicted * 0.5 + 1) / (near.length + 1) / 3);
    const p = promiseFor(near.map((x) => fallbackEtaSec(x.distanceKm)), pressure);
    return { guaranteed: p.guaranteed, promisedMin: p.promisedMin, confidence: p.confidence };
  }

  private scale(riderId: string) { return this.sim?.isRunning ? this.sim.timeScaleFor(riderId) : 1; }

  private armGuarantee(r: Ride) {
    const ms = ((r.guaranteeEta! + GUARANTEE.graceMin * 60) * 1000) / Math.max(1, this.scale(r.riderId));
    const t = setTimeout(() => { this.guaranteeTimers.delete(r.id); void this.breach(r.id).catch(() => {}); }, ms);
    t.unref?.();
    this.guaranteeTimers.set(r.id, t);
  }
  private disarm(id: string) { const t = this.guaranteeTimers.get(id); if (t) { clearTimeout(t); this.guaranteeTimers.delete(id); } }

  private async onStatus(r: Ride) {
    if (!r.guaranteeEta) return;
    if (r.status === "arrived" && r.guaranteeMet == null && r.arrivedAt) {
      this.disarm(r.id);
      const waitSec = ((r.arrivedAt.getTime() - r.requestedAt.getTime()) / 1000) * this.scale(r.riderId);
      const breached = isBreach(r.guaranteeEta, waitSec);
      if (breached) await this.breach(r.id); else await prisma.ride.updateMany({ where: { id: r.id, guaranteeMet: null }, data: { guaranteeMet: true } });
    } else if (isTerminal(r.status as never) && r.guaranteeMet == null) {
      this.disarm(r.id);
      if (r.status !== "cancelled_by_rider" && r.status !== "completed") await this.breach(r.id); // promised but never delivered
    }
  }

  /** Mark the promise broken exactly once, credit the rider, and tell them. */
  private async breach(rideId: string) {
    const r = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!r || r.guaranteeEta == null || r.guaranteeMet != null) return;
    if (["cancelled_by_rider", "completed"].includes(r.status) || r.arrivedAt) return;
    const credit = creditFor(r.estFare ?? 80);
    const { count } = await prisma.ride.updateMany({ where: { id: rideId, guaranteeMet: null }, data: { guaranteeMet: false, guaranteeCredit: credit } });
    if (!count) return; // someone else resolved it first
    await this.d.payments.creditGuarantee(rideId, r.riderId, credit);
    this.d.io?.to(`user:${r.riderId}`).emit(PULSE_EVENTS.breach, { rideId, credit, promisedMin: Math.round(r.guaranteeEta / 60) });
    this.events.emit("breach", { rideId, riderId: r.riderId, credit });
  }

  // ------------------------------------------------------------------------------ reporting
  forecastView(horizonMin = HORIZON_MIN): ForecastView {
    const now = this.clock(), supply = this.supplyByZone();
    const zones = this.model.predictAll(now, horizonMin).filter((f) => f.predicted >= 0.05).sort((a, b) => b.predicted - a.predicted).slice(0, 300).map((f) => {
      const s = supply.get(f.zone) ?? 0;
      return { id: f.zone, center: zoneCenter(f.zone), bounds: zoneBounds(f.zone), predicted: Math.round(f.predicted * 100) / 100, confidence: Math.round(f.confidence * 100) / 100, supply: s, gap: Math.round((f.predicted * Math.min(1, f.confidence + 0.2) - s) * 100) / 100 };
    });
    return { at: now, horizonMin, enabled: this.cfg.enabled, zones, accuracy: this.accuracy };
  }

  async pulseScore(driverId: string): Promise<PulseScoreDto | null> {
    const d = await prisma.driver.findUnique({ where: { userId: driverId }, include: { user: true } });
    if (!d) return null;
    const since = new Date(Date.now() - 7 * 86_400_000);
    const rows = await prisma.repositionSuggestion.findMany({ where: { driverId, createdAt: { gte: since } }, select: { status: true, bonus: true } });
    const accepted = rows.filter((r) => ["accepted", "arrived", "cancelled"].includes(r.status)).length, arrived = rows.filter((r) => r.status === "arrived");
    const compliance = rows.length ? accepted / rows.length : 0.5;
    const idleMin = d.idleSince ? Math.max(0, (Date.now() - d.idleSince.getTime()) / 60_000) : 0;
    const parts = [
      { key: "acceptance", label: "Ride acceptance", value: d.acceptanceRate, weight: 0.35 },
      { key: "rating", label: "Rider rating", value: Math.max(0, (d.user.rating - 1) / 4), weight: 0.3 },
      { key: "reliability", label: "Reliability (few cancellations)", value: 1 - Math.min(1, d.cancelRate * 5), weight: 0.2 },
      { key: "positioning", label: "Follows pre-position tips", value: compliance, weight: 0.15 },
    ];
    const score = Math.round(parts.reduce((s, p) => s + p.value * p.weight, 0) * 100);
    await prisma.driver.update({ where: { userId: driverId }, data: { pulseScore: score } }).catch(() => {});
    return {
      score, idleMin: Math.round(idleMin), fairnessBoost: Math.min(1, Math.round((idleMin / 20) * 100) / 100), parts,
      suggestions: { total: rows.length, accepted, arrived: arrived.length, bonusEarned: arrived.reduce((s, r) => s + r.bonus, 0) },
    };
  }

  async status(): Promise<PulseStatus> {
    const since = new Date(Date.now() - 24 * 3_600_000);
    const [rows, g] = await Promise.all([
      prisma.repositionSuggestion.findMany({ where: { createdAt: { gte: since } }, select: { status: true, bonus: true } }),
      prisma.ride.findMany({ where: { guaranteeEta: { not: null }, requestedAt: { gte: since } }, select: { guaranteeMet: true, guaranteeCredit: true } }),
    ]);
    const n = (s: string) => rows.filter((r) => r.status === s).length;
    const kept = g.filter((x) => x.guaranteeMet === true).length, breached = g.filter((x) => x.guaranteeMet === false).length;
    return {
      config: this.cfg,
      suggestions: { total: rows.length, accepted: rows.filter((r) => ["accepted", "arrived", "cancelled"].includes(r.status)).length, arrived: n("arrived"), ignored: n("ignored"), expired: n("expired"), bonusPaid: rows.filter((r) => r.status === "arrived").reduce((s, r) => s + r.bonus, 0) },
      guarantee: { promised: g.length, kept, breached, credits: g.reduce((s, x) => s + x.guaranteeCredit, 0), keptRate: kept + breached ? Math.round((kept / (kept + breached)) * 1000) / 10 : null },
    };
  }

  /** Virtual epoch helper for the simulation clock. */
  static virtualMs(startHour: number, virtualMs: number) { return EPOCH + startHour * 3_600_000 + virtualMs; }
}
export type { Active };
