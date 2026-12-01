import cors from "cors";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { nearbyQuerySchema, normalizeIdentifier, requestOtpSchema, verifyOtpSchema, type AuthResponse, type VehicleType } from "@raaha/shared";
import { z } from "zod";
import { getRoute, reversePlace, searchPlaces } from "./geoProxy";
import type { LocationService } from "./location";
import { registerDriverRoutes } from "./driverRoutes";
import { FeedbackService } from "./feedback";
import { registerHistoryRoutes } from "./historyRoutes";
import { PaymentService } from "./payments";
import { registerPaymentRoutes } from "./paymentRoutes";
import { SafetyService } from "./safety";
import { registerSafetyRoutes } from "./safetyRoutes";
import type { Server } from "socket.io";
import { registerAdminRoutes } from "./adminRoutes";
import { DisputeService } from "./disputes";
import { KpiService } from "./metrics";
import type { PerfMonitor } from "./perf";
import { CommutePassService } from "./commute/service";
import { registerCommuteRoutes } from "./commuteRoutes";
import { CompareService } from "./pulse/compareService";
import { PulseService } from "./pulse/service";
import { registerPulseRoutes } from "./pulseRoutes";
import type { SimEngine } from "./sim/engine";
import type { DispatchService } from "./dispatch";
import { registerRideRoutes } from "./rideRoutes";
import { RideService } from "./rides";
import { requireAuth, requireRole, signToken, toPublicUser } from "./auth";
import { prisma } from "./db";
import { env, isProd } from "./env";
import { checkOtp, issueOtp } from "./otp";

export interface Extras { commute?: CommutePassService; pulse?: PulseService; compare?: CompareService; payments?: PaymentService; safety?: SafetyService; sim?: SimEngine; kpis?: KpiService; disputes?: DisputeService; perf?: PerfMonitor; io?: Server }

export function createApp(loc?: LocationService, rides: RideService = new RideService(undefined, loc), dispatch?: DispatchService, extras: Extras = {}) {
  const payments = extras.payments ?? rides.payments ?? new PaymentService();
  rides.payments ??= payments;
  const feedback = new FeedbackService(payments);
  const pulse = extras.pulse ?? new PulseService({ loc: loc!, dispatch: dispatch!, rides, payments, io: extras.io });
  if (!rides.pulse) rides.pulse = pulse;
  const safety = extras.safety ?? new SafetyService(undefined, loc);
  const app = express();
  app.use(helmet());
  // Structured request log: one JSON line per request (method, path, status, ms). Quiet in tests.
  if (env.NODE_ENV !== "test") {
    app.use((req, res, next) => {
      const t0 = Date.now();
      res.on("finish", () => { if (req.path !== "/health") console.log(JSON.stringify({ t: new Date().toISOString(), lvl: res.statusCode >= 500 ? "error" : "info", msg: "http", method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - t0 })); });
      next();
    });
  }
  // Global ceiling per IP, on top of the tighter auth, geo and chat limits.
  app.use(rateLimit({ windowMs: 60_000, limit: env.NODE_ENV === "test" ? 100_000 : 600, standardHeaders: true, legacyHeaders: false, skip: (r) => r.path === "/health", message: { error: "Too many requests, slow down." } }));
  app.use(cors({ origin: env.CLIENT_ORIGIN, credentials: true }));
  app.use(express.json({ limit: "100kb" }));

  const authLimiter = rateLimit({
    windowMs: 60_000, limit: env.NODE_ENV === "test" ? 1000 : 30, standardHeaders: true, legacyHeaders: false,
    message: { error: "Too many attempts, slow down." },
  });

  app.get("/health", (_req, res) => res.json({ ok: true, ts: Date.now() }));
  /** Readiness: also proves the database answers (use this for host health checks). */
  app.get("/ready", async (_req, res) => {
    try { await prisma.$queryRaw`SELECT 1`; res.json({ ok: true, db: "up", uptimeSec: Math.round(process.uptime()) }); }
    catch { res.status(503).json({ ok: false, db: "down" }); }
  });

  app.post("/auth/otp", authLimiter, (req, res) => {
    const parsed = requestOtpSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const id = normalizeIdentifier(parsed.data.identifier);
    const otp = issueOtp(id);
    console.log(`[OTP] ${id} -> ${otp}`);
    // Mock OTP: in non-production the code is also returned so demos need no SMS gateway.
    res.json({ sent: true, ...(isProd ? {} : { devOtp: otp }) });
  });

  app.post("/auth/verify", authLimiter, async (req, res) => {
    const parsed = verifyOtpSchema.safeParse(req.body);
    if (!parsed.success) return void res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const d = parsed.data;
    const id = normalizeIdentifier(d.identifier);
    if (!checkOtp(id, d.otp)) return void res.status(401).json({ error: "Invalid or expired OTP" });

    const isEmail = id.includes("@");
    const where = isEmail ? { email: id } : { phone: id };
    let user = await prisma.user.findUnique({ where });
    if (!user) {
      if (!d.role || !d.name) return void res.status(404).json({ error: "New account: name and role are required", needsSignup: true });
      if (d.role === "driver" && (!d.vehicleType || !d.plate)) {
        return void res.status(400).json({ error: "Drivers must provide vehicle type and plate" });
      }
      user = await prisma.user.create({
        data: {
          role: d.role, name: d.name, ...where,
          ...(d.role === "driver" ? { driver: { create: { vehicleType: d.vehicleType!, plate: d.plate!, approved: false } } } : {}),
        },
      });
      await prisma.auditLog.create({ data: { actorId: user.id, action: "user.signup", entity: "user", entityId: user.id } });
    }
    const body: AuthResponse = { token: signToken(user), user: toPublicUser(user) };
    res.json(body);
  });

  app.get("/me", requireAuth, async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.auth!.sub } });
    if (!user) return void res.status(401).json({ error: "Unauthorized" });
    res.json({ user: toPublicUser(user) });
  });

  // Role-guard probes: each role has a protected ping (used by tests and UI shells).
  for (const role of ["passenger", "driver", "admin"] as const) {
    app.get(`/${role}/ping`, requireAuth, requireRole(role), (_req, res) => res.json({ ok: true, role }));
  }

  // ---- Passenger map data ----
  app.get("/drivers/nearby", requireAuth, requireRole("passenger", "admin"), (req, res) => {
    const q = nearbyQuerySchema.safeParse(req.query);
    if (!q.success) return void res.status(400).json({ error: "Invalid query" });
    res.json({ drivers: loc?.availableNearby(q.data, q.data.radiusKm, q.data.vehicleType) ?? [] });
  });

  // ---- Geo proxy (cached, rate-limited; keeps OSM usage-policy compliance) ----
  const geoLimiter = rateLimit({ windowMs: 60_000, limit: env.NODE_ENV === "test" ? 1000 : 120, standardHeaders: true, legacyHeaders: false });
  const num = z.coerce.number();
  const pt = z.object({ lat: num.min(-90).max(90), lng: num.min(-180).max(180) });
  app.get("/geo/search", requireAuth, geoLimiter, async (req, res) => {
    const q = z.object({ q: z.string().trim().min(3).max(120), lat: num.optional(), lng: num.optional() }).safeParse(req.query);
    if (!q.success) return void res.status(400).json({ error: "Invalid query" });
    const near = q.data.lat !== undefined && q.data.lng !== undefined ? { lat: q.data.lat, lng: q.data.lng } : undefined;
    res.json({ places: await searchPlaces(q.data.q, near) });
  });
  app.get("/geo/reverse", requireAuth, geoLimiter, async (req, res) => {
    const q = pt.safeParse(req.query);
    if (!q.success) return void res.status(400).json({ error: "Invalid coordinates" });
    res.json({ place: await reversePlace(q.data) });
  });
  app.get("/geo/route", requireAuth, geoLimiter, async (req, res) => {
    const q = z.object({ fromLat: num.min(-90).max(90), fromLng: num.min(-180).max(180), toLat: num.min(-90).max(90), toLng: num.min(-180).max(180) }).safeParse(req.query);
    if (!q.success) return void res.status(400).json({ error: "Invalid coordinates" });
    res.json(await getRoute({ lat: q.data.fromLat, lng: q.data.fromLng }, { lat: q.data.toLat, lng: q.data.toLng }));
  });

  registerDriverRoutes(app, rides, loc, dispatch, pulse);
  registerHistoryRoutes(app, rides); // before registerRideRoutes: /rides/history must win over /rides/:id
  registerRideRoutes(app, rides, loc);
  registerPaymentRoutes(app, payments, feedback);
  registerSafetyRoutes(app, safety);
  const commute = extras.commute ?? new CommutePassService({ rides, payments, io: extras.io, loc });
  registerCommuteRoutes(app, commute);
  registerPulseRoutes(app, pulse, extras.compare ?? new CompareService(extras.io));
  registerAdminRoutes(app, { commute, kpis: extras.kpis ?? new KpiService(loc, dispatch), disputes: extras.disputes ?? new DisputeService(payments, extras.io), sim: extras.sim, perf: extras.perf, io: extras.io });

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    // Body-parser problems are the client's fault: 413 for too large, 400 for malformed JSON (never a 500).
    const status = (err as { status?: number }).status;
    if (status === 413) return void res.status(413).json({ error: "Request body too large" });
    if (status === 400 && (err as { type?: string }).type === "entity.parse.failed") return void res.status(400).json({ error: "Malformed JSON" });
    console.error(JSON.stringify({ t: new Date().toISOString(), lvl: "error", msg: "unhandled", err: err instanceof Error ? err.message : String(err) }));
    res.status(500).json({ error: "Internal server error" });
  });
  return app;
}
