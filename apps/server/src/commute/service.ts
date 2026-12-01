import { EventEmitter } from "node:events";
import type { CommutePass, PassRide, Ride } from "@prisma/client";
import type { Server } from "socket.io";
import {
  COMMUTE, addDays, allSlots, commuteDates, computePassPrice, isEligible, legRoute, legsFor, parseWindow, passesOverlap, pickupAtOf, savingsVsPerRide, slotsBetween, validTo as validToOf, ymd,
  type CommutePassDto, type CommuteStats, type PassBreakdown, type PassPlace, type PassRequest, type PassRideDto, type PassRideState, type PassShape, type TodayDto, type VehicleType,
} from "@raaha/shared";
import { prisma } from "../db";
import type { LocationService } from "../location";
import type { PaymentService } from "../payments";
import { HttpError, type RideService } from "../rides";
import { legFares } from "./fares";

type PassRow = CommutePass;
const ASSIGNED = ["accepted", "driver_arriving", "arrived"];
const j = <T>(s: string, d: T): T => { try { return JSON.parse(s) as T; } catch { return d; } };

export const shapeOf = (p: PassRow): PassShape => ({
  id: p.id, status: p.status as PassShape["status"], validFrom: p.validFrom, validTo: p.validTo, daysOfWeek: j<number[]>(p.daysOfWeek, []), skippedDates: j<string[]>(p.skippedDates, []),
  direction: p.direction as PassShape["direction"], oneWayLeg: p.oneWayLeg as PassShape["oneWayLeg"], morningWindow: j(p.morningWindow, COMMUTE.windows.morning.default), eveningWindow: j(p.eveningWindow, COMMUTE.windows.evening.default),
});
export const placesOf = (p: PassRow): { home: PassPlace; office: PassPlace } => ({
  home: { lat: p.homeLat, lng: p.homeLng, label: p.homeLabel }, office: { lat: p.officeLat, lng: p.officeLng, label: p.officeLabel },
});

/** Purchase, lifecycle (skip / pause / resume / cancel / renew) and views of Commute Passes. */
export class CommutePassService {
  readonly events = new EventEmitter();
  constructor(private d: { rides: RideService; payments: PaymentService; io?: Server; loc?: LocationService; now?: () => Date }) {}
  private now() { return this.d.now?.() ?? new Date(); }
  private emit(riderId: string, ev: string, payload: unknown) { this.d.io?.to(`user:${riderId}`).emit(ev, payload); this.events.emit(ev, { riderId, ...(payload as object) }); }
  async log(passId: string, kind: string, note?: string, extra: { passRideId?: string; rideId?: string | null } = {}) {
    return prisma.passEvent.create({ data: { passId, kind, note, passRideId: extra.passRideId, rideId: extra.rideId ?? undefined } });
  }

  // ---------------------------------------------------------------- pricing
  /** Live breakdown. Recomputed from the route and the selected days every time either changes. */
  async quote(req: PassRequest): Promise<PassBreakdown> {
    const from = req.validFrom ?? addDays(ymd(this.now()), 1);
    if (from < ymd(this.now())) throw new HttpError(400, "The pass can't start in the past");
    const to = validToOf(from, req.periodDays);
    const days = commuteDates(from, to, req.daysOfWeek).length;
    if (days === 0) throw new HttpError(400, "None of your selected days fall inside this pass period");
    if (Math.hypot(req.home.lat - req.office.lat, req.home.lng - req.office.lng) * 111 < 0.5) throw new HttpError(400, "Home and office are too close together for a commute pass");
    const f = await legFares(req.home, req.office, req.vehicleType, this.d.loc);
    const price = computePassPrice({ fareHomeToOffice: f.fareHomeToOffice, fareOfficeToHome: f.fareOfficeToHome, days, direction: req.direction, oneWayLeg: req.oneWayLeg });
    const perDayPay = req.direction === "ROUND_TRIP" ? f.payHomeToOffice + f.payOfficeToHome : req.oneWayLeg === "MORNING" ? f.payHomeToOffice : f.payOfficeToHome;
    const payPerRideTotal = perDayPay * days;
    return { ...price, fareHomeToOffice: f.fareHomeToOffice, fareOfficeToHome: f.fareOfficeToHome, payPerRideTotal, savings: savingsVsPerRide(payPerRideTotal, price.price), validFrom: from, validTo: to, distanceKm: f.distanceKm, surgeNow: f.surgeNow };
  }

  // ---------------------------------------------------------------- purchase
  async create(riderId: string, req: PassRequest, method: "wallet" | "upi" | "card", renewedFromId?: string): Promise<CommutePassDto> {
    const q = await this.quote(req);
    const candidate: PassShape = { status: "ACTIVE", validFrom: q.validFrom, validTo: q.validTo, daysOfWeek: req.daysOfWeek, skippedDates: [], direction: req.direction, oneWayLeg: req.oneWayLeg, morningWindow: parseWindow(req.morningWindow), eveningWindow: parseWindow(req.eveningWindow) };
    const mine = await prisma.commutePass.findMany({ where: { riderId, status: { in: ["ACTIVE", "PAUSED"] } } });
    if (mine.some((p) => passesOverlap(shapeOf(p), candidate))) throw new HttpError(409, "You already have a pass covering these days and times");
    if (method === "wallet") {
      const u = await prisma.user.findUnique({ where: { id: riderId } });
      if (!u || u.walletBalance < q.price) throw new HttpError(400, "Insufficient wallet balance. Top up or pay with UPI/card.");
    }
    const pass = await prisma.commutePass.create({
      data: {
        riderId, homeLat: req.home.lat, homeLng: req.home.lng, homeLabel: req.home.label, officeLat: req.office.lat, officeLng: req.office.lng, officeLabel: req.office.label,
        daysOfWeek: JSON.stringify([...req.daysOfWeek].sort()), morningWindow: JSON.stringify(candidate.morningWindow), eveningWindow: JSON.stringify(candidate.eveningWindow),
        direction: req.direction, oneWayLeg: req.oneWayLeg, vehicleType: req.vehicleType, fareHomeToOffice: q.fareHomeToOffice, fareOfficeToHome: q.fareOfficeToHome,
        farePerRide: q.farePerRide, ridesPerDay: q.ridesPerDay, totalDays: q.days, totalRides: q.rides, subtotal: q.subtotal, discountPercent: q.discountPercent, discountAmount: q.discount,
        price: q.price, payPerRideValue: q.payPerRideTotal, validFrom: q.validFrom, validTo: q.validTo, paymentMethod: method, renewedFromId,
      },
    });
    await this.d.payments.chargePass(riderId, pass.id, q.price, method).catch(async (e) => { await prisma.commutePass.delete({ where: { id: pass.id } }); throw e; });
    await this.log(pass.id, renewedFromId ? "renewed" : "created", `₹${q.price} for ${q.rides} rides`);
    return this.dto(pass);
  }

  // ---------------------------------------------------------------- views
  private async stateOf(pass: PassRow, row: PassRide | undefined, ride: Ride | null, skipped: boolean): Promise<{ state: PassRideState; ride: Ride | null }> {
    if (skipped) return { state: "skipped", ride };
    if (!row) return { state: pass.status === "PAUSED" ? "paused" : "scheduled", ride };
    if (row.status === "completed" || row.status === "missed" || row.status === "cancelled" || row.status === "paused") return { state: row.status as PassRideState, ride };
    if (!ride) return { state: "booked", ride };
    if (ride.status === "in_progress") return { state: "in_progress", ride };
    if (ASSIGNED.includes(ride.status)) return { state: "driver_assigned", ride };
    return { state: "booked", ride };
  }

  async rideDto(pass: PassRow, date: string, leg: "MORNING" | "EVENING", row?: PassRide): Promise<PassRideDto> {
    const shape = shapeOf(pass), places = placesOf(pass), r = legRoute(leg, places.home, places.office);
    row ??= (await prisma.passRide.findUnique({ where: { passId_date_leg: { passId: pass.id, date, leg } } })) ?? undefined;
    const ride = row?.rideId ? await prisma.ride.findUnique({ where: { id: row.rideId } }) : null;
    const skipped = shape.skippedDates.includes(date);
    const { state } = await this.stateOf(pass, row, ride, skipped);
    let driver: PassRideDto["driver"] = null;
    if (ride?.driverId && ASSIGNED.concat("in_progress").includes(ride.status)) {
      const dr = await prisma.driver.findUnique({ where: { userId: ride.driverId }, include: { user: true } });
      if (dr) driver = { name: dr.user.name, plate: dr.plate, rating: dr.user.rating };
    }
    const pickupAt = pickupAtOf(shape, date, leg);
    const booked = ["scheduled", "booked", "paused"].includes(state);
    return {
      passId: pass.id, date, leg, pickupAt: pickupAt.toISOString(), state, rideId: ride?.id ?? null, from: r.from.label, to: r.to.label,
      fare: leg === "MORNING" ? pass.fareHomeToOffice : pass.fareOfficeToHome, escalated: !!row?.escalatedAt,
      canSkip: pass.status === "ACTIVE" && !skipped && booked && pickupAt.getTime() > this.now().getTime(), driver,
    };
  }

  /** The next pickup this pass will make (or is making now). */
  async nextRide(pass: PassRow): Promise<PassRideDto | null> {
    if (pass.status !== "ACTIVE" && pass.status !== "PAUSED") return null;
    const shape = { ...shapeOf(pass), status: "ACTIVE" as const }; // look ahead even when paused
    const now = this.now();
    // a ride that's still in progress or whose pickup was within the last 90 minutes counts as "now"
    const slots = slotsBetween(shape, new Date(now.getTime() - 90 * 60_000), new Date(now.getTime() + 14 * 86_400_000));
    for (const s of slots) {
      const dto = await this.rideDto(pass, s.date, s.leg);
      if (!["completed", "missed", "cancelled", "skipped"].includes(dto.state) && (s.pickupAt.getTime() > now.getTime() || ["driver_assigned", "in_progress", "booked"].includes(dto.state))) return dto;
    }
    return null;
  }

  async dto(pass: PassRow): Promise<CommutePassDto> {
    const shape = shapeOf(pass), now = this.now();
    const [used, missed, remainingSlots, next] = await Promise.all([
      prisma.passRide.count({ where: { passId: pass.id, status: "completed" } }),
      prisma.passRide.count({ where: { passId: pass.id, status: "missed" } }),
      Promise.resolve(slotsBetween({ ...shape, status: pass.status === "PAUSED" ? "ACTIVE" : shape.status }, now, new Date(istEnd(pass.validTo)))),
      this.nextRide(pass),
    ]);
    void missed;
    const places = placesOf(pass);
    const expiresSoon = addDays(ymd(now), 7) >= pass.validTo;
    return {
      id: pass.id, status: pass.status as CommutePassDto["status"], home: places.home, office: places.office, daysOfWeek: shape.daysOfWeek as number[], morningWindow: shape.morningWindow, eveningWindow: shape.eveningWindow,
      direction: shape.direction, oneWayLeg: shape.oneWayLeg ?? "MORNING", vehicleType: pass.vehicleType as VehicleType, farePerRide: pass.farePerRide, fareHomeToOffice: pass.fareHomeToOffice, fareOfficeToHome: pass.fareOfficeToHome,
      ridesPerDay: pass.ridesPerDay, totalDays: pass.totalDays, totalRides: pass.totalRides, ridesUsed: used, ridesRemaining: remainingSlots.length,
      subtotal: pass.subtotal, discountPercent: pass.discountPercent, discount: pass.discountAmount, price: pass.price, payPerRideValue: pass.payPerRideValue, savings: savingsVsPerRide(pass.payPerRideValue, pass.price),
      validFrom: pass.validFrom, validTo: pass.validTo, skippedDates: shape.skippedDates as string[], paymentMethod: pass.paymentMethod,
      renewable: (pass.status === "EXPIRED" || (pass.status === "ACTIVE" && expiresSoon)) && !(await prisma.commutePass.findFirst({ where: { renewedFromId: pass.id } })),
      nextRide: next, createdAt: pass.createdAt.toISOString(),
    };
  }

  async list(riderId: string): Promise<CommutePassDto[]> {
    const rows = await prisma.commutePass.findMany({ where: { riderId }, orderBy: { createdAt: "desc" }, take: 20 });
    return Promise.all(rows.map((p) => this.dto(p)));
  }

  /** Today's rides across the rider's passes, plus what's next. */
  async today(riderId: string): Promise<TodayDto> {
    const date = ymd(this.now());
    const passes = await prisma.commutePass.findMany({ where: { riderId, status: { in: ["ACTIVE", "PAUSED"] } } });
    const rides: PassRideDto[] = [];
    let next: PassRideDto | null = null;
    for (const p of passes) {
      const shape = { ...shapeOf(p), status: "ACTIVE" as const };
      for (const leg of legsFor(shape.direction, shape.oneWayLeg)) {
        const e = isEligible(shape, date, leg);
        if (e.eligible || e.reason === "skipped") rides.push(await this.rideDto(p, date, leg));
      }
      const n = await this.nextRide(p);
      if (n && (!next || n.pickupAt < next.pickupAt)) next = n;
    }
    rides.sort((a, b) => a.pickupAt.localeCompare(b.pickupAt));
    return { date, rides, next, passes: passes.length };
  }

  // ---------------------------------------------------------------- lifecycle
  private async owned(riderId: string, passId: string): Promise<PassRow> {
    const p = await prisma.commutePass.findUnique({ where: { id: passId } });
    if (!p || p.riderId !== riderId) throw new HttpError(404, "Pass not found");
    return p;
  }

  /** Cancel a booked ride that has no driver yet. Returns false if a driver is already assigned or the ride is under way. */
  private async releaseRide(row: PassRide, riderId: string, why: string): Promise<boolean> {
    if (!row.rideId) return true;
    const ride = await prisma.ride.findUnique({ where: { id: row.rideId } });
    if (!ride || ["completed", "cancelled_by_rider", "cancelled_by_driver", "no_drivers", "expired"].includes(ride.status)) return true;
    if (ASSIGNED.includes(ride.status) || ride.status === "in_progress") return false;
    // Mark the row first so the scheduler's terminal handler sees it as already handled (no race with the cancel event).
    await prisma.passRide.update({ where: { id: row.id }, data: { status: "paused" } });
    await this.d.rides.cancelByRider(ride.id, riderId, why);
    return true;
  }

  async skip(riderId: string, passId: string, date: string): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId), shape = shapeOf(p);
    if (p.status !== "ACTIVE") throw new HttpError(409, "Only an active pass can skip a day");
    if (!isEligible({ ...shape, skippedDates: [] }, date).eligible) throw new HttpError(400, "That isn't one of this pass's commute days");
    if (shape.skippedDates.includes(date)) throw new HttpError(409, "That day is already skipped");
    const legs = legsFor(shape.direction, shape.oneWayLeg);
    if (legs.every((leg) => pickupAtOf(shape, date, leg).getTime() <= this.now().getTime())) throw new HttpError(409, "That day's pickups have already passed");
    const rows = await prisma.passRide.findMany({ where: { passId, date } });
    for (const row of rows) if (!(await this.releaseRide(row, riderId, "Skipped day"))) throw new HttpError(409, "Your driver is already on the way. Cancel this ride from the Ride screen instead.");
    await prisma.passRide.deleteMany({ where: { passId, date, status: { in: ["booked", "paused", "cancelled"] } } });
    await prisma.commutePass.update({ where: { id: passId }, data: { skippedDates: JSON.stringify([...shape.skippedDates, date].sort()) } });
    await this.log(passId, "skipped", date);
    return this.dto((await prisma.commutePass.findUnique({ where: { id: passId } }))!);
  }

  async unskip(riderId: string, passId: string, date: string): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId), shape = shapeOf(p);
    if (!shape.skippedDates.includes(date)) throw new HttpError(409, "That day isn't skipped");
    await prisma.commutePass.update({ where: { id: passId }, data: { skippedDates: JSON.stringify(shape.skippedDates.filter((d) => d !== date)) } });
    await this.log(passId, "unskipped", date);
    return this.dto((await prisma.commutePass.findUnique({ where: { id: passId } }))!);
  }

  async pause(riderId: string, passId: string): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId);
    if (p.status !== "ACTIVE") throw new HttpError(409, "Only an active pass can be paused");
    const rows = await prisma.passRide.findMany({ where: { passId, status: "booked" } });
    let held = 0;
    for (const row of rows) { if (await this.releaseRide(row, riderId, "Pass paused")) await prisma.passRide.update({ where: { id: row.id }, data: { status: "paused" } }); else held++; }
    await prisma.commutePass.update({ where: { id: passId }, data: { status: "PAUSED" } });
    await this.log(passId, "paused", held ? `${held} ride(s) already had a driver and will still run` : undefined);
    return this.dto((await prisma.commutePass.findUnique({ where: { id: passId } }))!);
  }

  async resume(riderId: string, passId: string): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId);
    if (p.status !== "PAUSED") throw new HttpError(409, "Only a paused pass can be resumed");
    if (p.validTo < ymd(this.now())) throw new HttpError(409, "This pass has expired");
    await prisma.commutePass.update({ where: { id: passId }, data: { status: "ACTIVE" } });
    await this.log(passId, "resumed");
    return this.dto((await prisma.commutePass.findUnique({ where: { id: passId } }))!);
  }

  /** Cancel and refund the rides that were never used (skipped days are not refunded). */
  async cancel(riderId: string, passId: string): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId), shape = shapeOf(p);
    if (p.status === "CANCELLED" || p.status === "EXPIRED") throw new HttpError(409, "This pass has already ended");
    const rows = await prisma.passRide.findMany({ where: { passId, status: { in: ["booked", "paused"] } } });
    for (const row of rows) { await this.releaseRide(row, riderId, "Pass cancelled"); }
    const now = this.now();
    const remaining = slotsBetween({ ...shape, status: "ACTIVE" }, now, new Date(istEnd(p.validTo))).length;
    const missed = await prisma.passRide.count({ where: { passId, status: "missed" } });
    const perRide = p.totalRides ? p.price / p.totalRides : 0;
    const refund = COMMUTE.refundUnusedOnCancel ? Math.round(perRide * (remaining + missed)) : 0;
    await prisma.commutePass.update({ where: { id: passId }, data: { status: "CANCELLED", cancelledAt: now, refundAmount: refund } });
    await prisma.passRide.updateMany({ where: { passId, status: { in: ["booked", "paused"] } }, data: { status: "cancelled" } });
    if (refund > 0) await this.d.payments.refundPass(riderId, passId, refund);
    await this.log(passId, "cancelled", `refund ₹${refund}`);
    return this.dto((await prisma.commutePass.findUnique({ where: { id: passId } }))!);
  }

  /** Buy the next period with the same route and settings, starting the day after this one ends. */
  async renew(riderId: string, passId: string, method: "wallet" | "upi" | "card"): Promise<CommutePassDto> {
    const p = await this.owned(riderId, passId);
    const dto = await this.dto(p);
    if (!dto.renewable) throw new HttpError(409, "This pass can be renewed within a week of expiry, or after it expires");
    const start = p.validTo >= ymd(this.now()) ? addDays(p.validTo, 1) : addDays(ymd(this.now()), 1);
    const places = placesOf(p), shape = shapeOf(p);
    return this.create(riderId, {
      home: places.home, office: places.office, daysOfWeek: shape.daysOfWeek as number[], morningWindow: `${shape.morningWindow.start}-${shape.morningWindow.end}`, eveningWindow: `${shape.eveningWindow.start}-${shape.eveningWindow.end}`,
      direction: shape.direction, oneWayLeg: shape.oneWayLeg ?? "MORNING", vehicleType: p.vehicleType as VehicleType, validFrom: start,
      periodDays: (COMMUTE.periodOptionsDays as readonly number[]).includes(p.totalDays) ? COMMUTE.defaultPeriodDays : COMMUTE.defaultPeriodDays,
    }, method, p.id);
  }

  /** Admin: revenue vs the pay-per-ride equivalent, usage, retention, subsidy and guarantee misses. */
  async stats(): Promise<CommuteStats> {
    const [passes, rides, completed, subsidy, esc, miss, recent, renewed] = await Promise.all([
      prisma.commutePass.findMany({ select: { status: true, price: true, refundAmount: true, payPerRideValue: true } }),
      prisma.passRide.count(), prisma.passRide.count({ where: { status: "completed" } }),
      prisma.payment.aggregate({ _sum: { subsidy: true }, where: { method: "pass" } }),
      prisma.passEvent.count({ where: { kind: "guarantee_escalated" } }), prisma.passEvent.count({ where: { kind: "guarantee_missed" } }),
      prisma.passEvent.findMany({ where: { kind: { in: ["guarantee_escalated", "guarantee_missed"] } }, orderBy: { at: "desc" }, take: 10 }),
      prisma.commutePass.count({ where: { renewedFromId: { not: null } } }),
    ]);
    const by = (s: string) => passes.filter((p) => p.status === s).length;
    const revenue = passes.reduce((s, p) => s + p.price - p.refundAmount, 0), equiv = passes.reduce((s, p) => s + p.payPerRideValue, 0), n = passes.length;
    const expired = by("EXPIRED"), eligible = expired + renewed;
    return {
      passes: { total: n, active: by("ACTIVE"), paused: by("PAUSED"), expired, cancelled: by("CANCELLED") },
      revenue: Math.round(revenue), payPerRideEquivalent: Math.round(equiv), revenuePerPass: n ? Math.round(revenue / n) : 0, equivalentPerPass: n ? Math.round(equiv / n) : 0,
      rides: { booked: rides, completed, perPass: n ? Math.round((completed / n) * 10) / 10 : 0 },
      renewals: { renewed, eligible, rate: eligible ? Math.round((renewed / eligible) * 1000) / 10 : null },
      subsidySpent: Math.round((subsidy._sum.subsidy ?? 0) * 100) / 100,
      guarantee: { escalations: esc, misses: miss, recent: recent.map((e) => ({ at: e.at.toISOString(), kind: e.kind, passId: e.passId, note: e.note })) },
    };
  }

  /** Mark passes whose last day has passed as EXPIRED. */
  async expireDue(): Promise<number> {
    const today = ymd(this.now());
    const due = await prisma.commutePass.findMany({ where: { status: { in: ["ACTIVE", "PAUSED"] }, validTo: { lt: today } } });
    for (const p of due) { await prisma.commutePass.update({ where: { id: p.id }, data: { status: "EXPIRED" } }); await this.log(p.id, "expired"); }
    return due.length;
  }
}

/** The instant a YYYY-MM-DD ends (23:59 IST). */
export const istEnd = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y!, m! - 1, d!, 23, 59) - COMMUTE.tzOffsetMin * 60_000; };
export { allSlots };
