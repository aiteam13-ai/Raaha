import { EventEmitter } from "node:events";
import type { Prisma, Ride } from "@prisma/client";
import type { Response } from "express";
import type { Server } from "socket.io";
import {
  ACTIVE_RIDE_STATUSES, CANCEL_POLICY, MIN_SCHEDULE_AHEAD_MIN, RIDE_EVENTS, SEARCH_LEAD_MIN, computeFare, findPromo, haversineKm,
  type CreateRideInput, type PaymentMethod, type RideDto, type RideStatus, type VehicleType,
} from "@raaha/shared";
import { prisma } from "./db";
import { getRoute } from "./geoProxy";
import type { LocationService } from "./location";
import type { PaymentService } from "./payments";
import type { PulseService } from "./pulse/service";
import { pricing } from "./pricing";
import { quote, tooClose } from "./quote";
import { TransitionError, assertTransition, isTerminal } from "./rideState";

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
/** Map known domain errors to HTTP responses. Returns false if the error isn't ours. */
export function sendError(res: Response, e: unknown): boolean {
  if (e instanceof HttpError) { res.status(e.status).json({ error: e.message }); return true; }
  if (e instanceof TransitionError) { res.status(409).json({ error: "That isn't possible at this stage of the ride" }); return true; }
  return false;
}

export function toRideDto(r: Ride, includeOtp = false): RideDto {
  return {
    id: r.id, status: r.status as RideStatus, vehicleType: r.vehicleType as VehicleType,
    pickup: { lat: r.pickupLat, lng: r.pickupLng, address: r.pickupAddress },
    drop: { lat: r.dropLat, lng: r.dropLng, address: r.dropAddress },
    estFare: r.estFare, paymentMethod: r.paymentMethod as PaymentMethod, promoCode: r.promoCode,
    scheduledAt: r.scheduledAt?.toISOString() ?? null, requestedAt: r.requestedAt.toISOString(),
    finalFare: r.finalFare, cancelFee: r.cancelFee, tip: r.tip,
    guarantee: r.guaranteeEta ? { promisedMin: Math.round(r.guaranteeEta / 60), met: r.guaranteeMet, credit: r.guaranteeCredit } : null,
    acceptedAt: r.acceptedAt?.toISOString() ?? null, startedAt: r.startedAt?.toISOString() ?? null, endedAt: r.endedAt?.toISOString() ?? null,
    ...(includeOtp ? { otp: r.otp } : {}),
  };
}

const ACTIVE = [...ACTIVE_RIDE_STATUSES];
export type Audience = "rider" | "driver" | "admin";
export interface RideOptions { geofenceM?: number }

export class RideService {
  /** Events: "status" (ride), "searching" (rideId), "terminal" (ride). */
  readonly events = new EventEmitter();
  private timer?: NodeJS.Timeout;
  private otpAttempts = new Map<string, number>();
  /** Settles money when a ride completes / is cancelled with a fee. Set by the app wiring. */
  payments?: PaymentService;
  /** Pulse (wait-time guarantee + demand learning). Optional so the core app works without it. */
  pulse?: PulseService;
  constructor(private io?: Server, private loc?: LocationService, private opts: RideOptions = {}) {}

  /** Full DTO for an audience: driver details for the rider, rider name for driver/admin, OTP for the rider only. */
  async dto(r: Ride, audience: Audience): Promise<RideDto> {
    const out = toRideDto(r, audience === "rider");
    if (r.driverId) {
      const d = await prisma.driver.findUnique({ where: { userId: r.driverId }, include: { user: true } });
      if (d) out.driver = { id: d.userId, name: d.user.name, rating: d.user.rating, plate: d.plate, vehicleType: d.vehicleType as VehicleType };
      if (audience === "rider") {
        const offer = await prisma.rideOffer.findFirst({ where: { rideId: r.id, driverId: r.driverId, response: "accepted" }, orderBy: { sentAt: "desc" } });
        if (offer) {
          try {
            const f = JSON.parse(offer.factorsJson) as { etaMin?: number; reasons?: string[]; factors?: { key: string; label: string; value: number; contribution: number }[]; bonus?: number };
            out.match = { score: offer.score, etaMin: f.etaMin ?? 0, reasons: f.reasons ?? [], factors: f.factors ?? [], ...(f.bonus ? { bonus: f.bonus } : {}) };
          } catch { /* ignore malformed */ }
        }
      }
      const pos = this.loc?.index.get(r.driverId);
      if (pos && !isTerminal(r.status as RideStatus)) out.driverPosition = { lat: pos.lat, lng: pos.lng, heading: pos.heading, ts: pos.ts };
    }
    if (audience !== "rider") out.riderName = (await prisma.user.findUnique({ where: { id: r.riderId }, select: { name: true } }))?.name;
    return out;
  }

  async create(riderId: string, input: CreateRideInput, now = new Date()): Promise<{ ride: Ride; created: boolean }> {
    const existing = await prisma.ride.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) {
      if (existing.riderId !== riderId) throw new HttpError(409, "Idempotency key already used");
      return { ride: existing, created: false };
    }
    if (tooClose(input.pickup, input.drop)) throw new HttpError(400, "Pickup and drop are too close together");

    let scheduledAt: Date | null = null;
    if (input.scheduledAt) {
      scheduledAt = new Date(input.scheduledAt);
      const mins = (scheduledAt.getTime() - now.getTime()) / 60_000;
      if (mins < MIN_SCHEDULE_AHEAD_MIN) throw new HttpError(400, `Schedule at least ${MIN_SCHEDULE_AHEAD_MIN} minutes ahead`);
      if (mins > 7 * 24 * 60) throw new HttpError(400, "Rides can be scheduled up to 7 days ahead");
    }

    // A Commute Pass ride that is merely booked ahead (not yet searching) must not stop the rider booking something else.
    const busy = await prisma.ride.findFirst({ where: { riderId, status: { in: ACTIVE }, NOT: { status: "requested", passId: { not: null } } } });
    if (busy) {
      // A concurrent duplicate submit (same key) must get the original ride back, not a conflict.
      const dup = await prisma.ride.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (dup && dup.riderId === riderId) return { ride: dup, created: false };
      throw new HttpError(409, "You already have an active ride");
    }

    const q = await quote(input.pickup, input.drop, input.promoCode, this.loc, this.pulse);
    const opt = q.options.find((o) => o.vehicleType === input.vehicleType)!;
    if (input.promoCode?.trim() && q.promo && !q.promo.valid) throw new HttpError(400, q.promo.message);

    if (input.paymentMethod === "wallet") {
      const u = await prisma.user.findUnique({ where: { id: riderId } });
      if (!u || u.walletBalance < opt.fare.total) throw new HttpError(400, "Insufficient wallet balance");
    }

    const otp = String(Math.floor(1000 + Math.random() * 9000));
    let ride: Ride;
    try {
      ride = await prisma.ride.create({
        data: {
          riderId, vehicleType: input.vehicleType, status: "requested",
          pickupLat: input.pickup.lat, pickupLng: input.pickup.lng, pickupAddress: input.pickup.address ?? null,
          dropLat: input.drop.lat, dropLng: input.drop.lng, dropAddress: input.drop.address ?? null,
          estFare: opt.fare.total, surgeMult: opt.fare.surgeMult,
          paymentMethod: input.paymentMethod, promoCode: opt.fare.promoApplied ? opt.fare.promoCode : null,
          otp, idempotencyKey: input.idempotencyKey, scheduledAt,
          // Promise a pickup time only for immediate rides, and only when Pulse is confident (decided server-side).
          guaranteeEta: !scheduledAt && opt.guarantee?.guaranteed && opt.guarantee.promisedMin ? opt.guarantee.promisedMin * 60 : null,
        },
      });
    } catch (e) {
      const winner = await prisma.ride.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (winner && winner.riderId === riderId) return { ride: winner, created: false };
      throw e;
    }
    await this.audit(riderId, "ride.created", ride.id, { vehicleType: ride.vehicleType, estFare: ride.estFare, scheduledAt });
    void this.emit(ride);
    this.events.emit("created", ride);

    const leadMs = SEARCH_LEAD_MIN * 60_000;
    if (!scheduledAt || scheduledAt.getTime() - now.getTime() <= leadMs) {
      ride = await this.transition(ride.id, "searching", riderId);
    }
    return { ride, created: true };
  }

  /**
   * Auto-booked Commute Pass ride: fixed fare, no quote, no surge, no payment step (the pass is prepaid).
   * Starts "requested"; the scheduler moves it into matching shortly before pickup, like any scheduled ride.
   */
  async createFixed(riderId: string, i: { passId: string; pickup: { lat: number; lng: number; address: string }; drop: { lat: number; lng: number; address: string }; vehicleType: VehicleType; fare: number; scheduledAt: Date; idempotencyKey: string }, now = new Date()): Promise<Ride> {
    const existing = await prisma.ride.findUnique({ where: { idempotencyKey: i.idempotencyKey } });
    if (existing) return existing;
    let ride = await prisma.ride.create({
      data: {
        riderId, vehicleType: i.vehicleType, status: "requested", passId: i.passId, paymentMethod: "pass", estFare: i.fare, surgeMult: 1, scheduledAt: i.scheduledAt,
        pickupLat: i.pickup.lat, pickupLng: i.pickup.lng, pickupAddress: i.pickup.address, dropLat: i.drop.lat, dropLng: i.drop.lng, dropAddress: i.drop.address,
        otp: String(Math.floor(1000 + Math.random() * 9000)), idempotencyKey: i.idempotencyKey,
      },
    });
    await this.audit(riderId, "ride.created", ride.id, { passId: i.passId, fixedFare: i.fare, scheduledAt: i.scheduledAt });
    void this.emit(ride);
    this.events.emit("created", ride);
    if (i.scheduledAt.getTime() - now.getTime() <= SEARCH_LEAD_MIN * 60_000) ride = await this.transition(ride.id, "searching", riderId);
    return ride;
  }

  /** The single place ride status changes. Validates, applies atomically, audits, notifies. */
  async transition(rideId: string, to: RideStatus, actorId: string | null, data: Prisma.RideUncheckedUpdateManyInput = {}): Promise<Ride> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride) throw new HttpError(404, "Ride not found");
    const from = ride.status as RideStatus;
    assertTransition(from, to);
    const { count } = await prisma.ride.updateMany({ where: { id: rideId, status: from }, data: { ...data, status: to } });
    if (count === 0) throw new HttpError(409, "Ride changed, please retry");
    await this.audit(actorId, "ride.status", rideId, { from, to });
    const updated = (await prisma.ride.findUnique({ where: { id: rideId } }))!;
    void this.emit(updated);
    this.events.emit("status", updated);
    if (to === "searching") this.events.emit("searching", rideId);
    if (isTerminal(to)) this.events.emit("terminal", updated);
    return updated;
  }

  async cancelByRider(rideId: string, riderId: string, reason?: string, now = new Date()): Promise<Ride> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.riderId !== riderId) throw new HttpError(404, "Ride not found");
    const fee = this.cancelFee(ride, now);
    try {
      const r = await this.transition(rideId, "cancelled_by_rider", riderId, { endedAt: now, cancelFee: fee });
      if (reason) await this.audit(riderId, "ride.cancel_reason", rideId, { reason });
      if (fee > 0) await this.payments?.settleCancel(rideId).catch((e) => console.error("cancel-fee settlement failed", e));
      return r;
    } catch (e) {
      if (e instanceof TransitionError) throw new HttpError(409, "This ride can no longer be cancelled here");
      throw e;
    }
  }

  /** Free before a driver is assigned and within the grace window after acceptance; fee afterwards. */
  cancelFee(ride: Ride, now: Date): number {
    if (ride.passId) return 0; // pass rides never carry a cancellation fee
    const s = ride.status as RideStatus;
    if (!["accepted", "driver_arriving", "arrived"].includes(s)) return 0;
    if (s === "arrived") return CANCEL_POLICY.arrived;
    const sinceAccept = ride.acceptedAt ? (now.getTime() - ride.acceptedAt.getTime()) / 1000 : 0;
    return sinceAccept <= CANCEL_POLICY.graceSec ? 0 : CANCEL_POLICY.driverArriving;
  }

  private async ownedByDriver(rideId: string, driverId: string): Promise<Ride> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.driverId !== driverId) throw new HttpError(404, "Ride not found");
    return ride;
  }

  async cancelByDriver(rideId: string, driverId: string, reason?: string): Promise<Ride> {
    await this.ownedByDriver(rideId, driverId);
    const r = await this.transition(rideId, "cancelled_by_driver", driverId, { endedAt: new Date() });
    if (reason) await this.audit(driverId, "ride.cancel_reason", rideId, { reason });
    return r;
  }

  async markArrived(rideId: string, driverId: string): Promise<Ride> {
    const ride = await this.ownedByDriver(rideId, driverId);
    const g = this.opts.geofenceM ?? 0;
    if (g > 0) {
      const pos = this.loc?.index.get(driverId);
      if (!pos || haversineKm(pos, { lat: ride.pickupLat, lng: ride.pickupLng }) * 1000 > g) throw new HttpError(400, `You must be within ${g} m of the pickup`);
    }
    return this.transition(rideId, "arrived", driverId, { arrivedAt: new Date() });
  }

  async startTrip(rideId: string, driverId: string, otp: string): Promise<Ride> {
    const ride = await this.ownedByDriver(rideId, driverId);
    if (ride.status !== "arrived") throw new HttpError(409, "Mark yourself as arrived first");
    const tries = this.otpAttempts.get(rideId) ?? 0;
    if (tries >= 5) throw new HttpError(429, "Too many wrong OTP attempts");
    if (ride.otp !== otp) { this.otpAttempts.set(rideId, tries + 1); throw new HttpError(400, "Incorrect OTP — ask the rider again"); }
    this.otpAttempts.delete(rideId);
    return this.transition(rideId, "in_progress", driverId, { startedAt: new Date() });
  }

  /** Final fare from actual trip distance/time (falls back to the quoted route if the meter has too little data). */
  async completeTrip(rideId: string, driverId: string, meterKm = 0, trace: [number, number, number][] = [], now = new Date()): Promise<Ride> {
    const ride = await this.ownedByDriver(rideId, driverId);
    if (ride.status !== "in_progress") throw new HttpError(409, "Trip hasn't started");
    if (ride.passId) { // Commute Pass: the fare is fixed, whatever the distance driven, the time taken or the demand
      const fare = ride.estFare ?? 0;
      const done = await this.transition(rideId, "completed", driverId, {
        endedAt: now, finalFare: fare, traceJson: trace.length ? JSON.stringify(trace) : null,
        fareJson: JSON.stringify({ explain: [{ label: "Commute Pass fixed fare", amount: fare, note: "No booking fee, no surge" }] }),
      });
      await this.payments?.settleRide(done.id).catch((e) => console.error("settlement failed (will reconcile on boot)", e));
      return done;
    }
    const route = await getRoute({ lat: ride.pickupLat, lng: ride.pickupLng }, { lat: ride.dropLat, lng: ride.dropLng });
    const actualKm = meterKm >= 0.2 ? meterKm : route.distanceKm;
    const actualMin = Math.max(1, (now.getTime() - (ride.startedAt ?? now).getTime()) / 60_000);
    const breakdown = computeFare(ride.vehicleType as VehicleType, actualKm, actualMin, { surge: ride.surgeMult, promo: findPromo(ride.promoCode), rates: pricing.rates(ride.vehicleType as VehicleType), maxSurge: pricing.cfg.maxSurge });
    const finalFare = Math.min(breakdown.total, Math.round((ride.estFare ?? breakdown.total) * 1.5)); // guard against GPS noise
    const lines = [...breakdown.explain];
    if (finalFare !== breakdown.total) lines.push({ label: "Fare cap adjustment", amount: finalFare - breakdown.total, note: "Fare is capped at 1.5× the quote" });
    await this.audit(driverId, "ride.fare_final", rideId, { actualKm, actualMin, fare: breakdown.total, finalFare });
    const done = await this.transition(rideId, "completed", driverId, {
      endedAt: now, finalFare, fareJson: JSON.stringify({ explain: lines, actualKm, actualMin }), traceJson: trace.length ? JSON.stringify(trace) : null,
    });
    await this.payments?.settleRide(done.id).catch((e) => console.error("settlement failed (will reconcile on boot)", e));
    return done;
  }

  async activateDue(now = new Date()): Promise<number> {
    const due = await prisma.ride.findMany({
      where: { status: "requested", scheduledAt: { lte: new Date(now.getTime() + SEARCH_LEAD_MIN * 60_000) } },
    });
    let n = 0;
    for (const r of due) {
      try { await this.transition(r.id, "searching", null); n++; } catch { /* cancelled concurrently */ }
    }
    return n;
  }

  startScheduler(everyMs = 30_000) {
    this.timer = setInterval(() => void this.activateDue().catch(console.error), everyMs);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); }

  /** Status events are serialized per ride so clients never see them out of order. */
  private emitChains = new Map<string, Promise<void>>();
  private emit(r: Ride): Promise<void> {
    const prev = this.emitChains.get(r.id) ?? Promise.resolve();
    const next = prev.then(() => this.doEmit(r));
    this.emitChains.set(r.id, next);
    void next.finally(() => { if (this.emitChains.get(r.id) === next) this.emitChains.delete(r.id); });
    return next;
  }
  private async doEmit(r: Ride) {
    try {
      this.io?.to(`user:${r.riderId}`).emit(RIDE_EVENTS.status, await this.dto(r, "rider"));
      if (r.driverId) this.io?.to(`user:${r.driverId}`).emit(RIDE_EVENTS.status, await this.dto(r, "driver"));
      this.io?.to("role:admin").emit(RIDE_EVENTS.status, await this.dto(r, "admin"));
    } catch (e) { console.error("emit failed", e); }
  }
  private audit(actorId: string | null, action: string, rideId: string, data: object) {
    return prisma.auditLog.create({ data: { actorId, action, entity: "ride", entityId: rideId, dataJson: JSON.stringify(data) } });
  }
}
