import type { Express } from "express";
import type { Prisma } from "@prisma/client";
import { historyQuerySchema, type HistoryItem, type HistoryPage, type RideDetail, type RideStatus, type VehicleType } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import { getRoute } from "./geoProxy";
import { RATING_WINDOW_DAYS } from "@raaha/shared";
import { HttpError, sendError, type RideService } from "./rides";

const TERMINAL_CANCELLED = ["cancelled_by_rider", "cancelled_by_driver", "no_drivers", "expired"];
const RANGE_MS = { "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;

export function registerHistoryRoutes(app: Express, rides: RideService) {
  async function history(userId: string, side: "rider" | "driver", rawQuery: unknown): Promise<HistoryPage> {
    const q = historyQuerySchema.parse(rawQuery);
    const where: Prisma.RideWhereInput = { [side === "rider" ? "riderId" : "driverId"]: userId };
    where.status = q.status === "completed" ? "completed" : q.status === "cancelled" ? { in: TERMINAL_CANCELLED } : { in: ["completed", ...TERMINAL_CANCELLED] };
    if (side === "driver" && q.status === "all") where.status = { in: ["completed", "cancelled_by_rider", "cancelled_by_driver"] }; // drivers never saw no_drivers/expired rides
    const and: Prisma.RideWhereInput[] = [];
    if (q.range !== "all") and.push({ requestedAt: { gte: new Date(Date.now() - RANGE_MS[q.range]) } });
    if (q.before) { const d = new Date(q.before); if (!Number.isNaN(d.getTime())) and.push({ requestedAt: { lt: d } }); }
    if (q.q) and.push({ OR: [{ pickupAddress: { contains: q.q } }, { dropAddress: { contains: q.q } }] });
    if (and.length) where.AND = and;

    const rows = await prisma.ride.findMany({ where, orderBy: { requestedAt: "desc" }, take: q.limit + 1 });
    const page = rows.slice(0, q.limit);
    const ids = page.map((r) => r.id);
    const [mine, people] = await Promise.all([
      prisma.rating.findMany({ where: { rideId: { in: ids }, fromId: userId }, select: { rideId: true } }),
      prisma.user.findMany({ where: { id: { in: page.map((r) => (side === "rider" ? r.driverId : r.riderId)).filter((x): x is string => !!x) } }, select: { id: true, name: true, rating: true } }),
    ]);
    const rated = new Set(mine.map((m) => m.rideId)), byId = new Map(people.map((p) => [p.id, p]));
    const items: HistoryItem[] = page.map((r) => {
      const other = byId.get((side === "rider" ? r.driverId : r.riderId) ?? "");
      return {
        id: r.id, status: r.status as RideStatus, vehicleType: r.vehicleType as VehicleType, at: r.requestedAt.toISOString(),
        pickup: r.pickupAddress, drop: r.dropAddress, amount: r.status === "completed" ? r.finalFare : r.cancelFee > 0 ? r.cancelFee : null,
        cancelFee: r.cancelFee, tip: r.tip, counterpart: other ? { name: other.name, rating: other.rating } : null, rated: rated.has(r.id),
      };
    });
    return { items, nextBefore: rows.length > q.limit ? page[page.length - 1]!.requestedAt.toISOString() : null };
  }

  app.get("/rides/history", requireAuth, requireRole("passenger"), async (req, res) => res.json(await history(req.auth!.sub, "rider", req.query)));
  app.get("/driver/rides/history", requireAuth, requireRole("driver"), async (req, res) => res.json(await history(req.auth!.sub, "driver", req.query)));

  /** Full detail for one past ride: itemised fare, payment, my rating, and the recorded path for route replay. */
  app.get("/rides/:id/detail", requireAuth, async (req, res) => {
    try {
      const { sub, role } = req.auth!;
      const ride = await prisma.ride.findUnique({ where: { id: String(req.params.id) } });
      const isRider = ride?.riderId === sub, isDriver = ride?.driverId === sub;
      if (!ride || (!isRider && !isDriver && role !== "admin")) throw new HttpError(404, "Ride not found");
      const audience = isDriver ? "driver" : isRider ? "rider" : "admin";
      const [dto, payment, mine] = await Promise.all([
        rides.dto(ride, audience),
        prisma.payment.findUnique({ where: { rideId: ride.id } }),
        prisma.rating.findUnique({ where: { rideId_fromId: { rideId: ride.id, fromId: sub } } }),
      ]);
      let trace: [number, number, number][] = [];
      try { trace = ride.traceJson ? (JSON.parse(ride.traceJson) as [number, number, number][]) : []; } catch { /* ignore */ }
      if (!trace.length && ride.status === "completed") { // no recorded path (e.g. device GPS gaps): replay the planned route instead
        const route = await getRoute({ lat: ride.pickupLat, lng: ride.pickupLng }, { lat: ride.dropLat, lng: ride.dropLng });
        trace = route.geometry.map((p, i) => [p.lat, p.lng, i] as [number, number, number]);
      }
      let fare: RideDetail["fare"] = null;
      try { fare = ride.fareJson ? (JSON.parse(ride.fareJson) as { explain: RideDetail["fare"] }).explain : null; } catch { /* ignore */ }
      const withinWindow = Date.now() - (ride.endedAt ?? ride.requestedAt).getTime() <= RATING_WINDOW_DAYS * 86_400_000;
      const out: RideDetail = {
        ride: dto, fare, trace,
        myRating: mine ? { stars: mine.stars, tags: JSON.parse(mine.tags) as string[], comment: mine.comment } : null,
        payment: payment ? { method: payment.method as RideDetail["ride"]["paymentMethod"], amount: payment.amount, status: payment.status, ...(isDriver ? { platformFee: payment.platformFee, driverEarning: payment.driverEarning } : {}) } : null,
        canRate: ride.status === "completed" && !mine && withinWindow && (isRider || isDriver),
      };
      res.json(out);
    } catch (e) { if (!sendError(res, e)) throw e; }
  });
}
