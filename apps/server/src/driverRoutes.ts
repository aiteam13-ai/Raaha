import type { Express } from "express";
import { z } from "zod";
import { reasonSchema, startRideSchema, type VehicleType } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import type { DispatchService } from "./dispatch";
import type { LocationService } from "./location";
import type { PulseService } from "./pulse/service";
import { HttpError, sendError, type RideService } from "./rides";

export function registerDriverRoutes(app: Express, rides: RideService, loc?: LocationService, dispatch?: DispatchService, pulse?: PulseService) {
  const guard = [requireAuth, requireRole("driver")] as const;

  // Presence + full resync state (works after reload / reconnect).
  app.get("/driver/me", ...guard, async (req, res) => {
    const d = await prisma.driver.findUnique({ where: { userId: req.auth!.sub } });
    if (!d) return void res.status(404).json({ error: "Driver profile not found" });
    const a = dispatch?.assignmentOf(d.userId);
    const ride = a ? await prisma.ride.findUnique({ where: { id: a.rideId } }) : null;
    res.json({
      online: loc?.isOnline(d.userId) ?? false, approved: d.approved, approvalStatus: d.approvalStatus, rejectReason: d.rejectReason, vehicleType: d.vehicleType, lat: d.lat, lng: d.lng,
      activeRide: ride ? await rides.dto(ride, "driver") : null,
      pendingOffer: dispatch?.pendingOffer(d.userId) ?? null,
      reposition: pulse?.openFor(d.userId) ?? null,
    });
  });

  app.post("/driver/status", ...guard, async (req, res) => {
    const parsed = z.object({ online: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: "online must be a boolean" });
    const d = await prisma.driver.findUnique({ where: { userId: req.auth!.sub } });
    if (!d) return void res.status(404).json({ error: "Driver profile not found" });
    if (parsed.data.online) {
      if (!d.approved) return void res.status(403).json({ error: d.approvalStatus === "rejected" ? `Your application was declined: ${d.rejectReason ?? "contact support"}` : "Your account is awaiting admin approval" });
      loc?.setOnline(d.userId, d.vehicleType as VehicleType);
      if (!dispatch?.assignmentOf(d.userId)) await prisma.driver.update({ where: { userId: d.userId }, data: { status: "online", idleSince: new Date() } });
    } else {
      if (dispatch?.isBusy(d.userId)) return void res.status(409).json({ error: "Finish or cancel your current ride before going offline" });
      loc?.setOffline(d.userId);
      await prisma.driver.update({ where: { userId: d.userId }, data: { status: "offline" } });
    }
    res.json({ online: parsed.data.online });
  });

  const handle = (fn: (req: import("express").Request) => Promise<unknown>) => async (req: import("express").Request, res: import("express").Response) => {
    try { res.json(await fn(req)); } catch (e) { if (!sendError(res, e)) throw e; }
  };
  const driverId = (req: import("express").Request) => req.auth!.sub;
  const rideId = (req: import("express").Request) => String(req.params.id);
  const out = async (ride: Parameters<RideService["dto"]>[0]) => ({ ride: await rides.dto(ride, "driver") });
  const noDispatch = (): never => { throw new HttpError(503, "Dispatch unavailable"); };

  app.post("/driver/offers/:id/accept", ...guard, handle(async (req) => {
    const ride = await (dispatch ?? noDispatch()).respond(String(req.params.id), driverId(req), true);
    return out(ride!);
  }));
  app.post("/driver/offers/:id/decline", ...guard, handle(async (req) => {
    await (dispatch ?? noDispatch()).respond(String(req.params.id), driverId(req), false);
    return { ok: true };
  }));
  app.post("/driver/rides/:id/arrived", ...guard, handle(async (req) => out(await rides.markArrived(rideId(req), driverId(req)))));
  app.post("/driver/rides/:id/start", ...guard, handle(async (req) => {
    const b = startRideSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, "OTP must be 4 digits");
    return out(await rides.startTrip(rideId(req), driverId(req), b.data.otp));
  }));
  app.post("/driver/rides/:id/end", ...guard, handle(async (req) => out(await rides.completeTrip(rideId(req), driverId(req), dispatch?.meterKm(driverId(req)) ?? 0, dispatch?.traceOf(driverId(req)) ?? []))));
  app.post("/driver/rides/:id/cancel", ...guard, handle(async (req) => {
    const b = reasonSchema.safeParse(req.body ?? {});
    return out(await rides.cancelByDriver(rideId(req), driverId(req), b.success ? b.data.reason : undefined));
  }));
}
