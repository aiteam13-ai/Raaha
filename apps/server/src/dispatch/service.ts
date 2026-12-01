import { EventEmitter } from "node:events";
import type { Ride } from "@prisma/client";
import type { Server } from "socket.io";
import { COMMUTE, RIDE_EVENTS, haversineKm, type FleetState, type LatLng, type OfferDto, type RideStatus, type VehicleType } from "@raaha/shared";
import { prisma } from "../db";
import type { LocationService } from "../location";
import { etaMinutes } from "../quote";
import { HttpError, type RideService } from "../rides";
import { assignBatch, assignNearest, type BatchRequest, type ScoredCandidate } from "./batch";
import { generateCandidates } from "./candidates";
import { DECLINE_COOLDOWN_MS, ESCALATED_RADIUS_KM, RADII_KM } from "./config";
import { EtaService } from "./eta";
import { OfferBook } from "./offers";
import { scoreDriver } from "./scoring";

export interface DispatchOptions {
  offerMs: number;          // how long a driver has to answer
  searchTimeoutMs: number;  // give up → no_drivers
  batchMs: number;          // collection window for batch matching
  escalateAfterMs: number;  // widen radius + add a bonus after this long unmatched
  bonus: number;            // ₹ added to escalated offers
  policy: "intelligent" | "nearest"; // "nearest" is the v1 baseline (kept for A/B comparison)
}
const DEFAULTS: DispatchOptions = { offerMs: 15_000, searchTimeoutMs: 60_000, batchMs: 2_000, escalateAfterMs: 30_000, bonus: 25, policy: "intelligent" };

interface Search { tried: Set<string>; startedAt: number; forced?: boolean }
interface Assignment { rideId: string; riderId: string; status: RideStatus; meterKm: number; last?: LatLng; lastTs?: number; trace: [number, number, number][]; lastTraceAt?: number }

/**
 * Dispatch v2. Requests are collected in a short window, candidates are scored (road ETA, rating,
 * acceptance, heading, fairness, cancel risk) and all concurrent requests are matched at once with the
 * Hungarian algorithm. Offers cascade on decline/timeout and escalate (wider radius + bonus) if unmatched.
 */
export class DispatchService {
  private searches = new Map<string, Search>();
  private pending = new Set<string>();   // rides waiting for the next batch
  private offers = new OfferBook();
  private assignments = new Map<string, Assignment>(); // driverId -> active ride
  private declinedAt = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private running = false;
  /** In-process events: "offer" ({ driverId, offer }) so simulated drivers can answer without a socket. */
  readonly events = new EventEmitter();
  /** "Pre-positioned for this zone" feature (0–1), supplied by Pulse. */
  repositionFeature?: (driverId: string, pickup: LatLng) => number;
  /** Score penalty for NON-pass rides on drivers who are about to be needed for a Commute Pass pickup (0 = none). */
  reserveHint?: (driverPos: LatLng) => number;
  private forced = new Set<string>();
  readonly eta: EtaService;
  readonly opts: DispatchOptions;

  constructor(private rides: RideService, private loc: LocationService, private io?: Server, opts: Partial<DispatchOptions> = {}, eta = new EtaService()) {
    this.opts = { ...DEFAULTS, ...opts };
    this.eta = eta;
  }

  start() {
    this.rides.events.on("searching", (id: string) => this.begin(id));
    this.rides.events.on("status", (r: Ride) => this.onStatus(r));
    this.rides.events.on("terminal", (r: Ride) => void this.onTerminal(r));
    this.loc.addUpdateListener((pos) => {
      const a = this.assignments.get(pos.id);
      if (a?.status === "in_progress") {
        // Drop GPS teleports: allow ≥0.5 km, or up to ~216 km/h of elapsed (possibly simulated) time.
        if (a.last) { const d = haversineKm(a.last, pos); const dt = a.lastTs ? Math.max(0, pos.ts - a.lastTs) / 1000 : 0; if (d < Math.max(0.5, dt * 0.06)) a.meterKm += d; }
        a.last = { lat: pos.lat, lng: pos.lng }; a.lastTs = pos.ts;
        const lastPt = a.trace[a.trace.length - 1]; // sample every 5 s or 25 m, whichever comes first
        if (!lastPt || pos.ts - (a.lastTraceAt ?? 0) >= 5000 || haversineKm({ lat: lastPt[0], lng: lastPt[1] }, pos) >= 0.025) { a.trace.push([Math.round(pos.lat * 1e6) / 1e6, Math.round(pos.lng * 1e6) / 1e6, pos.ts]); a.lastTraceAt = pos.ts; }
      }
    });
  }

  isBusy(driverId: string) { return this.offers.isHeld(driverId) || this.assignments.has(driverId); }
  assignmentOf(driverId: string) { return this.assignments.get(driverId); }
  /** Coarse state for the live fleet map. */
  driverState(driverId: string): FleetState {
    const a = this.assignments.get(driverId);
    if (a) return a.status === "in_progress" ? "trip" : "pickup";
    return this.offers.isHeld(driverId) ? "offered" : "idle";
  }
  searchingCount() { return this.searches.size; }

  /** Forget simulated drivers/rides (used by simulation reset). */
  purge(driverIds: Set<string>, rideIds: Set<string>) {
    for (const id of rideIds) { this.offers.takeForRide(id); this.searches.delete(id); this.pending.delete(id); }
    for (const id of driverIds) { this.assignments.delete(id); this.offers.release(id); this.loc.release(id); }
  }
  pendingOffer(driverId: string): OfferDto | null { return this.offers.pendingFor(driverId); }
  meterKm(driverId: string) { return this.assignments.get(driverId)?.meterKm ?? 0; }
  /** Driver path recorded during the trip, downsampled to ≤300 points (for route replay). */
  traceOf(driverId: string): [number, number, number][] {
    const t = this.assignments.get(driverId)?.trace ?? [];
    if (t.length <= 300) return t;
    const step = Math.ceil(t.length / 300);
    return t.filter((_, i) => i % step === 0 || i === t.length - 1);
  }

  /** Restore in-memory state after a server restart. */
  async rehydrate() {
    const rides = await prisma.ride.findMany({ where: { status: { in: ["searching", "offered", "accepted", "driver_arriving", "arrived", "in_progress"] } } });
    for (const r of rides) {
      const st = r.status as RideStatus;
      if (st === "offered") { await this.rides.transition(r.id, "searching", null).catch(() => {}); continue; }
      if (st === "searching") { this.begin(r.id); continue; }
      if (r.driverId) {
        const d = await prisma.driver.findUnique({ where: { userId: r.driverId } });
        if (d) this.loc.setOnline(d.userId, d.vehicleType as VehicleType);
        this.assignments.set(r.driverId, { rideId: r.id, riderId: r.riderId, status: st, meterKm: 0, trace: [] });
        this.loc.assign(r.driverId, r.riderId);
      }
    }
  }

  // ---- search + batching -------------------------------------------------------------------

  /** Guarantee escalation: widen the search radius and give this ride matching priority. Works before or after matching starts. */
  escalate(rideId: string) {
    this.forced.add(rideId);
    const s = this.searches.get(rideId);
    if (s) { s.forced = true; this.queue(rideId); }
  }

  private begin(rideId: string) {
    if (this.searches.has(rideId)) return;
    this.searches.set(rideId, { tried: new Set(), startedAt: Date.now(), forced: this.forced.has(rideId) });
    this.queue(rideId);
  }

  private queue(rideId: string) {
    this.pending.add(rideId);
    this.schedule();
  }

  private schedule() {
    if (this.timer) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.runBatch(); }, this.opts.batchMs);
    this.timer.unref?.();
  }

  private async runBatch() {
    if (this.running) return void this.schedule();
    this.running = true;
    try {
      const ids = [...this.pending];
      this.pending.clear();
      if (!ids.length) return;
      const rides = await prisma.ride.findMany({ where: { id: { in: ids }, status: "searching" } });
      const now = Date.now();
      const nearestPolicy = this.opts.policy === "nearest";

      // 1) Candidates + road ETAs + scores for every waiting request.
      const prepared = await Promise.all(rides.filter((r) => this.searches.has(r.id)).map(async (ride) => {
        const s = this.searches.get(ride.id)!;
        const escalated = !!s.forced || now - s.startedAt >= this.opts.escalateAfterMs;
        const radii = nearestPolicy ? [5] : escalated ? [...RADII_KM, ESCALATED_RADIUS_KM] : RADII_KM;
        const pickup = { lat: ride.pickupLat, lng: ride.pickupLng };
        const cands = generateCandidates(
          (c, r, vt) => this.loc.availableNearby(c, r, vt), pickup, ride.vehicleType as VehicleType,
          {
            radiiKm: radii, exclude: s.tried, isBusy: (id) => this.isBusy(id),
            recentlyDeclined: (id) => now - (this.declinedAt.get(id) ?? 0) < DECLINE_COOLDOWN_MS,
            minCount: nearestPolicy ? 1 : undefined,
          },
        );
        const etas = await this.eta.etas(cands.map((c) => c.pos), pickup);
        return { ride, s, escalated, pickup, cands, etas };
      }));

      const driverIds = [...new Set(prepared.flatMap((p) => p.cands.map((c) => c.id)))];
      const rows = driverIds.length ? await prisma.driver.findMany({ where: { userId: { in: driverIds } }, include: { user: { select: { rating: true } } } }) : [];
      const byId = new Map(rows.map((d) => [d.userId, d]));

      const reqs: BatchRequest[] = prepared.map((p) => ({
        id: p.ride.id,
        candidates: p.cands.flatMap((c, i): ScoredCandidate[] => {
          const d = byId.get(c.id);
          if (!d) return [];
          const etaMin = (p.etas[i] ?? 0) / 60;
          const result = scoreDriver({
            etaMin, rating: d.user.rating, acceptanceRate: d.acceptanceRate, cancelRate: d.cancelRate,
            position: c.pos, heading: c.pos.heading, speedMps: c.pos.speed, idleSince: d.idleSince,
            repositionBonus: this.repositionFeature?.(c.id, p.pickup) ?? 0,
          }, p.pickup, now);
          // Priority: an escalated pass ride wins conflicts for scarce drivers. Everyone else leaves the drivers a pass pickup needs.
          const adj = p.s.forced ? COMMUTE.escalation.priorityBoost : p.ride.passId ? 0 : -(this.reserveHint?.(c.pos) ?? 0);
          if (adj) { result.score += adj; }
          return [{ driverId: c.id, distanceKm: c.distanceKm, etaMin, score: result.score, result }];
        }),
      }));

      // 2) Drivers may have been reserved while we awaited: drop them, then match globally.
      for (const r of reqs) r.candidates = r.candidates.filter((c) => !this.isBusy(c.driverId));
      const assigned = nearestPolicy ? assignNearest(reqs) : assignBatch(reqs);

      // 3) Reserve synchronously, then send offers; unmatched requests wait for the next window.
      const sends: Promise<void>[] = [];
      for (const p of prepared) {
        const pick = assigned.get(p.ride.id);
        if (pick && this.offers.hold(pick.driverId, p.ride.id)) {
          sends.push(this.sendOffer(p.ride, p.s, pick, p.escalated));
        } else if (now - p.s.startedAt > (p.ride.passId ? COMMUTE.escalation.searchTimeoutMin * 60_000 : this.opts.searchTimeoutMs)) {
          this.clearSearch(p.ride.id);
          sends.push(this.rides.transition(p.ride.id, "no_drivers", null, { endedAt: new Date() }).then(() => undefined).catch(() => {}));
        } else this.queue(p.ride.id);
      }
      await Promise.all(sends);
    } catch (e) {
      console.error("dispatch batch error", e);
    } finally {
      this.running = false;
      if (this.pending.size) this.schedule();
    }
  }

  // ---- offers -------------------------------------------------------------------------------

  private async sendOffer(ride: Ride, s: Search, c: ScoredCandidate, escalated: boolean) {
    const driverId = c.driverId;
    try {
      const rider = await prisma.user.findUnique({ where: { id: ride.riderId }, select: { name: true } });
      const bonus = escalated ? this.opts.bonus : 0;
      const row = await prisma.rideOffer.create({
        data: {
          rideId: ride.id, driverId, score: c.score,
          factorsJson: JSON.stringify({
            policy: this.opts.policy, etaMin: Math.round(c.etaMin * 10) / 10, distanceKm: Math.round(c.distanceKm * 100) / 100,
            reasons: c.result.reasons, factors: c.result.factors.map((f) => ({ key: f.key, label: f.label, value: f.value, contribution: f.contribution })), bonus,
          }),
        },
      });
      await this.rides.transition(ride.id, "offered", null);
      const expiresAt = Date.now() + this.opts.offerMs;
      const payload: OfferDto = {
        offerId: row.id, rideId: ride.id, vehicleType: ride.vehicleType as VehicleType, riderName: rider?.name ?? "Rider",
        pickup: { lat: ride.pickupLat, lng: ride.pickupLng, address: ride.pickupAddress },
        drop: { lat: ride.dropLat, lng: ride.dropLng, address: ride.dropAddress },
        pickupDistanceKm: Math.round(c.distanceKm * 10) / 10, pickupEtaMin: Math.max(1, Math.round(c.etaMin) || etaMinutes(c.distanceKm)),
        estFare: ride.estFare ?? 0, expiresAt: new Date(expiresAt).toISOString(), ...(bonus ? { bonus } : {}),
      };
      this.offers.add({ id: row.id, rideId: ride.id, driverId, payload }, this.opts.offerMs, (id) => void this.expire(id));
      this.io?.to(`user:${driverId}`).emit(RIDE_EVENTS.offer, payload);
      this.events.emit("offer", { driverId, offer: payload });
    } catch (e) {
      this.offers.release(driverId); // ride was cancelled mid-offer, etc.
      if (this.searches.has(ride.id)) this.queue(ride.id);
      void s;
    }
  }

  private async expire(offerId: string) {
    const o = this.offers.take(offerId);
    if (!o) return;
    this.offers.release(o.driverId);
    this.searches.get(o.rideId)?.tried.add(o.driverId);
    await prisma.rideOffer.updateMany({ where: { id: offerId, response: null }, data: { response: "timeout", respondedAt: new Date() } });
    this.io?.to(`user:${o.driverId}`).emit(RIDE_EVENTS.offerExpired, { offerId });
    await this.rides.transition(o.rideId, "searching", null).catch(() => {});
    if (this.searches.has(o.rideId)) this.queue(o.rideId);
  }

  /** Driver answers an offer. Claiming it synchronously makes accept/decline/timeout mutually exclusive. */
  async respond(offerId: string, driverId: string, accept: boolean): Promise<Ride | null> {
    const o = this.offers.claim(offerId, driverId);
    if (!o) throw new HttpError(410, "This offer has expired");
    const rideId = o.rideId;

    const { count } = await prisma.rideOffer.updateMany({ where: { id: offerId, response: null }, data: { response: accept ? "accepted" : "declined", respondedAt: new Date() } });
    if (count === 0) { this.offers.release(driverId); throw new HttpError(410, "This offer has expired"); }

    if (!accept) {
      this.offers.release(driverId);
      this.declinedAt.set(driverId, Date.now());
      this.searches.get(rideId)?.tried.add(driverId);
      await this.rides.transition(rideId, "searching", driverId).catch(() => {});
      if (this.searches.has(rideId)) this.queue(rideId);
      return null;
    }
    try {
      await this.rides.transition(rideId, "accepted", driverId, { driverId, acceptedAt: new Date() });
    } catch {
      this.offers.release(driverId);
      await prisma.rideOffer.update({ where: { id: offerId }, data: { response: "cancelled" } }).catch(() => {});
      throw new HttpError(409, "The rider cancelled this request");
    }
    const ride = (await prisma.ride.findUnique({ where: { id: rideId } }))!;
    this.assignments.set(driverId, { rideId, riderId: ride.riderId, status: "accepted", meterKm: 0, trace: [] });
    this.offers.release(driverId);
    this.clearSearch(rideId);
    this.loc.assign(driverId, ride.riderId);
    await prisma.driver.update({ where: { userId: driverId }, data: { status: "on_trip" } });
    return this.rides.transition(rideId, "driver_arriving", driverId); // driver heads to pickup immediately
  }

  // ---- lifecycle hooks ----------------------------------------------------------------------

  private onStatus(r: Ride) {
    const a = r.driverId ? this.assignments.get(r.driverId) : undefined;
    if (a && a.rideId === r.id) {
      a.status = r.status as RideStatus;
      if (a.status === "in_progress") { a.meterKm = 0; a.trace = []; a.last = this.loc.index.get(r.driverId!); }
    }
  }

  private async onTerminal(r: Ride) {
    const o = this.offers.takeForRide(r.id);
    if (o) {
      this.io?.to(`user:${o.driverId}`).emit(RIDE_EVENTS.offerExpired, { offerId: o.id });
      this.offers.release(o.driverId);
      await prisma.rideOffer.updateMany({ where: { id: o.id, response: null }, data: { response: "cancelled", respondedAt: new Date() } });
    }
    this.clearSearch(r.id);
    const driverId = r.driverId;
    if (driverId && this.assignments.get(driverId)?.rideId === r.id) {
      this.assignments.delete(driverId);
      this.loc.release(driverId);
      const data: { status: string; idleSince: Date; cancelRate?: number } = { status: "online", idleSince: new Date() };
      if (r.status === "cancelled_by_driver") {
        const d = await prisma.driver.findUnique({ where: { userId: driverId } });
        if (d) data.cancelRate = Math.min(1, d.cancelRate * 0.9 + 0.1);
      }
      await prisma.driver.update({ where: { userId: driverId }, data }).catch(() => {});
      if (this.pending.size || this.searches.size) this.schedule(); // a freed driver may unblock waiting requests
    }
  }

  private clearSearch(rideId: string) {
    this.searches.delete(rideId);
    this.pending.delete(rideId);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.offers.stop(); this.searches.clear(); this.pending.clear();
  }
}
