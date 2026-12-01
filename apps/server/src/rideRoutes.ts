import type { Express } from "express";
import { z } from "zod";
import { ACTIVE_RIDE_STATUSES, createRideSchema, estimateQuerySchema } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import type { LocationService } from "./location";
import { quote } from "./quote";
import { sendError, toRideDto, type RideService } from "./rides";

export function registerRideRoutes(app: Express, rides: RideService, loc?: LocationService) {
  app.get("/fare/estimate", requireAuth, requireRole("passenger"), async (req, res) => {
    const q = estimateQuerySchema.safeParse(req.query);
    if (!q.success) return void res.status(400).json({ error: "Invalid pickup/drop coordinates" });
    const { pickupLat, pickupLng, dropLat, dropLng, promo } = q.data;
    res.json(await quote({ lat: pickupLat, lng: pickupLng }, { lat: dropLat, lng: dropLng }, promo, loc, rides.pulse));
  });

  app.post("/rides", requireAuth, requireRole("passenger"), async (req, res) => {
    const parsed = createRideSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid ride request" });
    try {
      const { ride, created } = await rides.create(req.auth!.sub, parsed.data);
      res.status(created ? 201 : 200).json({ ride: await rides.dto(ride, "rider") });
    } catch (e) { if (!sendError(res, e)) throw e; }
  });

  app.get("/rides/active", requireAuth, requireRole("passenger"), async (req, res) => {
    const ride = await prisma.ride.findFirst({
      where: { riderId: req.auth!.sub, status: { in: [...ACTIVE_RIDE_STATUSES] } }, orderBy: { requestedAt: "desc" },
    });
    res.json({ ride: ride ? await rides.dto(ride, "rider") : null });
  });

  app.get("/rides/:id", requireAuth, async (req, res) => {
    const ride = await prisma.ride.findUnique({ where: { id: String(req.params.id) } });
    const { sub, role } = req.auth!;
    if (!ride || (role === "passenger" && ride.riderId !== sub) || role === "driver") return void res.status(404).json({ error: "Ride not found" });
    res.json({ ride: await rides.dto(ride, role === "passenger" ? "rider" : "admin") });
  });

  app.post("/rides/:id/cancel", requireAuth, requireRole("passenger"), async (req, res) => {
    const body = z.object({ reason: z.string().max(200).optional() }).safeParse(req.body ?? {});
    if (!body.success) return void res.status(400).json({ error: "Invalid reason" });
    try {
      const ride = await rides.cancelByRider(String(req.params.id), req.auth!.sub, body.data.reason);
      res.json({ ride: await rides.dto(ride, "rider") });
    } catch (e) { if (!sendError(res, e)) throw e; }
  });

  app.get("/admin/rides", requireAuth, requireRole("admin"), async (_req, res) => {
    const list = await prisma.ride.findMany({ orderBy: { requestedAt: "desc" }, take: 50, include: { rider: { select: { name: true } } } });
    res.json({ rides: list.map((r) => ({ ...toRideDto(r), riderName: r.rider.name })) });
  });
}
