import type { Ride } from "@prisma/client";
import type { Server } from "socket.io";
import { COMMUTE, legRoute, pickupAtOf, slotsBetween, type LatLng, type Slot } from "@raaha/shared";
import { prisma } from "../db";
import type { DispatchService } from "../dispatch";
import type { LocationService } from "../location";
import type { RideService } from "../rides";
import { placesOf, shapeOf, type CommutePassService } from "./service";

const TERMINAL_BAD = ["no_drivers", "expired"];
export interface UpcomingPickup { passId: string; at: Date; pickup: LatLng }

/**
 * Runs the pass: books each trip shortly before its window, escalates when no driver is assigned 5 minutes before
 * pickup, tells the rider who is coming, logs every guarantee miss, and tells the matcher what's coming up.
 * `tick(now)` is pure of wall-clock time, so tests drive it directly.
 */
export class CommuteScheduler {
  private timer?: NodeJS.Timeout;
  private upcoming: UpcomingPickup[] = [];
  constructor(private d: { service: CommutePassService; rides: RideService; dispatch: DispatchService; loc?: LocationService; io?: Server; now?: () => Date }) {}
  private now() { return this.d.now?.() ?? new Date(); }
  private notify(riderId: string, ev: string, payload: object) { this.d.io?.to(`user:${riderId}`).emit(ev, payload); this.d.service.events.emit(ev, { riderId, ...payload }); }

  start(everyMs = 30_000) {
    if (this.timer) return;
    this.d.rides.events.on("status", (r: Ride) => { if (r.passId) void this.onStatus(r).catch((e) => console.error("pass status", e)); });
    this.d.rides.events.on("terminal", (r: Ride) => { if (r.passId) void this.onTerminal(r).catch((e) => console.error("pass terminal", e)); });
    this.d.dispatch.reserveHint = (pos) => this.reservePenalty(pos);
    this.timer = setInterval(() => void this.tick().catch((e) => console.error("pass tick", e)), everyMs);
    this.timer.unref?.();
    void this.tick().catch(() => {});
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }

  async tick(now = this.now()) {
    await this.d.service.expireDue();
    const passes = await prisma.commutePass.findMany({ where: { status: "ACTIVE" } });
    await this.autoBook(passes, now);
    await this.guarantee(now);
    this.upcoming = this.computeUpcoming(passes, now);
  }

  // ---------------------------------------------------------------- 1. auto-booking
  private async autoBook(passes: Awaited<ReturnType<typeof prisma.commutePass.findMany>>, now: Date) {
    for (const p of passes) {
      const shape = shapeOf(p), places = placesOf(p);
      // (now − 10 min, now + lead]: a restart that missed a tick by a few minutes still books the trip
      const slots = slotsBetween(shape, new Date(now.getTime() - 10 * 60_000), new Date(now.getTime() + COMMUTE.bookLeadMin * 60_000));
      for (const s of slots) {
        const key = { passId_date_leg: { passId: p.id, date: s.date, leg: s.leg } };
        const row = await prisma.passRide.findUnique({ where: key });
        if (row && !["paused", "cancelled"].includes(row.status)) continue; // already booked / done: never book a slot twice
        const route = legRoute(s.leg, places.home, places.office);
        try {
          const claimed = row
            ? await prisma.passRide.update({ where: key, data: { status: "booked", rideId: null, escalatedAt: null } })
            : await prisma.passRide.create({ data: { passId: p.id, date: s.date, leg: s.leg, pickupAt: s.pickupAt, status: "booked" } });
          const ride = await this.d.rides.createFixed(p.riderId, {
            passId: p.id, pickup: { lat: route.from.lat, lng: route.from.lng, address: route.from.label }, drop: { lat: route.to.lat, lng: route.to.lng, address: route.to.label },
            vehicleType: p.vehicleType as never, fare: s.leg === "MORNING" ? p.fareHomeToOffice : p.fareOfficeToHome, scheduledAt: s.pickupAt, idempotencyKey: `pass:${p.id}:${s.date}:${s.leg}${row ? `:r${Date.now()}` : ""}`,
          }, now);
          await prisma.passRide.update({ where: { id: claimed.id }, data: { rideId: ride.id } });
          await this.d.service.log(p.id, "booked", `${s.date} ${s.leg}`, { passRideId: claimed.id, rideId: ride.id });
          this.notify(p.riderId, "pass:booked", { passId: p.id, rideId: ride.id, date: s.date, leg: s.leg, pickupAt: s.pickupAt.toISOString(), from: route.from.label, to: route.to.label });
        } catch (e) {
          if ((e as { code?: string }).code === "P2002") continue; // another tick got there first
          console.error("pass auto-book failed", e);
        }
      }
    }
  }

  // ---------------------------------------------------------------- 2. the guarantee
  private async guarantee(now: Date) {
    const rows = await prisma.passRide.findMany({ where: { status: "booked", pickupAt: { lte: new Date(now.getTime() + COMMUTE.guaranteeEscalateMin * 60_000), gte: new Date(now.getTime() - 60 * 60_000) } }, include: { pass: true } });
    for (const row of rows) {
      const ride = row.rideId ? await prisma.ride.findUnique({ where: { id: row.rideId } }) : null;
      const unassigned = !ride || ["requested", "searching", "offered"].includes(ride.status);
      if (!unassigned) continue;
      if (!row.escalatedAt) {
        // 5 minutes to pickup and nobody assigned: widen the radius, boost priority, tell the rider, and log the miss.
        await prisma.passRide.update({ where: { id: row.id }, data: { escalatedAt: now } });
        if (ride) {
          this.d.dispatch.escalate(ride.id);
          if (ride.status === "requested") await this.d.rides.transition(ride.id, "searching", null).catch(() => {});
        }
        await this.d.service.log(row.passId, "guarantee_escalated", `no driver assigned ${COMMUTE.guaranteeEscalateMin} min before pickup (${row.date} ${row.leg})`, { passRideId: row.id, rideId: row.rideId });
        this.notify(row.pass.riderId, "pass:escalated", { passId: row.passId, rideId: row.rideId, pickupAt: row.pickupAt.toISOString(), message: "We're widening the search for your driver — hang tight, your ride is a priority." });
      }
      if (row.pickupAt.getTime() <= now.getTime() && !(await prisma.passEvent.findFirst({ where: { passRideId: row.id, kind: "guarantee_missed" } }))) {
        await this.d.service.log(row.passId, "guarantee_missed", `no driver assigned at pickup time (${row.date} ${row.leg})`, { passRideId: row.id, rideId: row.rideId });
        this.notify(row.pass.riderId, "pass:late", { passId: row.passId, rideId: row.rideId, message: "Sorry, we're running late finding your driver. We're still on it." });
      }
    }
  }

  // ---------------------------------------------------------------- 3. ride lifecycle → pass bookkeeping
  private async onStatus(r: Ride) {
    if (r.status !== "driver_arriving") return;
    const row = await prisma.passRide.findFirst({ where: { rideId: r.id } });
    if (!row || (await prisma.passEvent.findFirst({ where: { rideId: r.id, kind: "driver_assigned" } }))) return;
    const dr = r.driverId ? await prisma.driver.findUnique({ where: { userId: r.driverId }, include: { user: true } }) : null;
    await this.d.service.log(row.passId, "driver_assigned", dr ? `${dr.user.name} · ${dr.plate}` : undefined, { passRideId: row.id, rideId: r.id });
    // The rider never searched or booked: this notification is how they find out who is coming.
    this.notify(r.riderId, "pass:driver_assigned", {
      passId: row.passId, rideId: r.id, pickupAt: row.pickupAt.toISOString(), from: r.pickupAddress, to: r.dropAddress,
      driver: dr ? { name: dr.user.name, plate: dr.plate, rating: dr.user.rating, vehicleType: dr.vehicleType } : null, otp: r.otp,
    });
  }

  private async onTerminal(r: Ride) {
    const row = await prisma.passRide.findFirst({ where: { rideId: r.id }, include: { pass: true } });
    if (!row) return;
    if (r.status === "completed") { await prisma.passRide.update({ where: { id: row.id }, data: { status: "completed" } }); return; }
    if (row.status !== "booked") return; // already handled by skip / pause / cancel
    if (r.status === "cancelled_by_rider") { await prisma.passRide.update({ where: { id: row.id }, data: { status: "cancelled" } }); await this.d.service.log(row.passId, "ride_cancelled", "cancelled by rider", { passRideId: row.id, rideId: r.id }); return; }
    // The driver dropped out, or nobody could be found: with time left, book a replacement straight away at priority.
    if (r.status === "cancelled_by_driver" && row.pickupAt.getTime() + 15 * 60_000 > this.now().getTime() && row.pass.status === "ACTIVE") {
      const places = placesOf(row.pass), route = legRoute(row.leg as "MORNING" | "EVENING", places.home, places.office);
      const next = await this.d.rides.createFixed(r.riderId, { passId: row.passId, pickup: { lat: route.from.lat, lng: route.from.lng, address: route.from.label }, drop: { lat: route.to.lat, lng: route.to.lng, address: route.to.label }, vehicleType: row.pass.vehicleType as never, fare: r.estFare ?? 0, scheduledAt: row.pickupAt, idempotencyKey: `pass:${row.passId}:${row.date}:${row.leg}:retry:${r.id}` }, this.now());
      this.d.dispatch.escalate(next.id);
      await prisma.passRide.update({ where: { id: row.id }, data: { rideId: next.id, escalatedAt: this.now() } });
      await this.d.service.log(row.passId, "rebooked", "driver cancelled, replacement booked at priority", { passRideId: row.id, rideId: next.id });
      this.notify(r.riderId, "pass:escalated", { passId: row.passId, rideId: next.id, pickupAt: row.pickupAt.toISOString(), message: "Your driver had to cancel. We're finding you another one right now." });
      return;
    }
    if (TERMINAL_BAD.includes(r.status) || r.status === "cancelled_by_driver") {
      await prisma.passRide.update({ where: { id: row.id }, data: { status: "missed" } });
      if (!(await prisma.passEvent.findFirst({ where: { passRideId: row.id, kind: "guarantee_missed" } }))) await this.d.service.log(row.passId, "guarantee_missed", `ride ended ${r.status} (${row.date} ${row.leg})`, { passRideId: row.id, rideId: r.id });
      this.notify(r.riderId, "pass:missed", { passId: row.passId, rideId: r.id, message: "We couldn't find a driver for this ride. It won't count against your pass." });
    }
  }

  // ---------------------------------------------------------------- 4. hints for the matcher
  private computeUpcoming(passes: { id: string; homeLat: number; homeLng: number; officeLat: number; officeLng: number }[] & Parameters<typeof shapeOf>[0][], now: Date): UpcomingPickup[] {
    const out: UpcomingPickup[] = [];
    for (const p of passes) {
      const shape = shapeOf(p), places = placesOf(p);
      for (const s of slotsBetween(shape, now, new Date(now.getTime() + COMMUTE.hints.lookaheadMin * 60_000)) as Slot[]) {
        const r = legRoute(s.leg, places.home, places.office);
        out.push({ passId: p.id, at: pickupAtOf(shape, s.date, s.leg), pickup: { lat: r.from.lat, lng: r.from.lng } });
      }
    }
    return out;
  }
  /** Pickups due in the next 15 minutes (consumed by the matcher and by RAAHA Predict). */
  upcomingPickups(): UpcomingPickup[] { return this.upcoming; }

  /** Keep idle drivers near a pass pickup available for it: penalise using them on ordinary rides while they're scarce. */
  reservePenalty(driverPos: LatLng): number {
    if (!this.upcoming.length || !this.d.loc) return 0;
    const h = COMMUTE.hints;
    for (const u of this.upcoming) {
      const dLat = (driverPos.lat - u.pickup.lat) * 111, dLng = (driverPos.lng - u.pickup.lng) * 108;
      if (Math.hypot(dLat, dLng) > h.radiusKm) continue;
      if (this.d.loc.availableNearby(u.pickup, h.radiusKm).length <= h.scarcityDrivers) return h.reservePenalty;
    }
    return 0;
  }
}
