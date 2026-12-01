import type { Express, Request, Response } from "express";
import type { Server } from "socket.io";
import { z } from "zod";
import { disputeSchema, pricingConfigSchema, rejectDriverSchema, resolveDisputeSchema, simConfigSchema, type PendingDriverDto, type VehicleType } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import type { DisputeService } from "./disputes";
import type { KpiService } from "./metrics";
import type { PerfMonitor } from "./perf";
import { pricing } from "./pricing";
import { HttpError, sendError } from "./rides";
import type { SimEngine } from "./sim/engine";
import type { CommutePassService } from "./commute/service";

export interface AdminDeps { commute?: CommutePassService; kpis: KpiService; disputes: DisputeService; sim?: SimEngine; perf?: PerfMonitor; io?: Server }

export function registerAdminRoutes(app: Express, d: AdminDeps) {
  const admin = [requireAuth, requireRole("admin")] as const;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => {
    try { await fn(req, res); } catch (e) { if (e instanceof z.ZodError) return void res.status(400).json({ error: e.issues[0]?.message ?? "Invalid input" }); if (!sendError(res, e)) throw e; }
  };

  app.get("/admin/kpis", ...admin, wrap(async (req, res) => res.json(await d.kpis.compute(Math.min(240, Math.max(1, Number(req.query.windowMin) || 30))))));

  // ---- driver approvals (simulated drivers are excluded: they are auto-approved)
  app.get("/admin/drivers", ...admin, wrap(async (req, res) => {
    const status = z.enum(["pending", "approved", "rejected", "all"]).catch("pending").parse(req.query.status);
    const base = { user: { sim: false } };
    const rows = await prisma.driver.findMany({ where: { ...base, ...(status === "all" ? {} : { approvalStatus: status }) }, include: { user: true }, orderBy: { user: { createdAt: "desc" } }, take: 100 });
    const [pending, approved, rejected] = await Promise.all(["pending", "approved", "rejected"].map((s) => prisma.driver.count({ where: { ...base, approvalStatus: s } })));
    const drivers: PendingDriverDto[] = rows.map((r) => ({
      id: r.userId, name: r.user.name, phone: r.user.phone, email: r.user.email, vehicleType: r.vehicleType as VehicleType, plate: r.plate,
      createdAt: r.user.createdAt.toISOString(), approvalStatus: r.approvalStatus as PendingDriverDto["approvalStatus"], rejectReason: r.rejectReason,
    }));
    res.json({ drivers, counts: { pending, approved, rejected } });
  }));
  const decide = async (id: string, adminId: string, approve: boolean, reason?: string) => {
    const drv = await prisma.driver.findUnique({ where: { userId: id } });
    if (!drv) throw new HttpError(404, "Driver not found");
    await prisma.driver.update({ where: { userId: id }, data: approve ? { approved: true, approvalStatus: "approved", rejectReason: null } : { approved: false, approvalStatus: "rejected", rejectReason: reason ?? null } });
    await prisma.auditLog.create({ data: { actorId: adminId, action: approve ? "driver.approved" : "driver.rejected", entity: "driver", entityId: id, dataJson: JSON.stringify({ reason }) } });
    d.io?.to(`user:${id}`).emit("driver:approval", { approved: approve, reason: reason ?? null });
  };
  app.post("/admin/drivers/:id/approve", ...admin, wrap(async (req, res) => { await decide(String(req.params.id), req.auth!.sub, true); res.json({ ok: true }); }));
  app.post("/admin/drivers/:id/reject", ...admin, wrap(async (req, res) => {
    const b = rejectDriverSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, "Please give a reason (3–200 characters)");
    await decide(String(req.params.id), req.auth!.sub, false, b.data.reason); res.json({ ok: true });
  }));

  // ---- pricing / surge
  app.get("/admin/config/pricing", ...admin, wrap(async (_req, res) => res.json({ config: pricing.cfg, surge: pricing.describe() })));
  app.put("/admin/config/pricing", ...admin, wrap(async (req, res) => {
    const b = pricingConfigSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Invalid pricing configuration");
    if (b.data.manualSurge != null && b.data.manualSurge > b.data.maxSurge) throw new HttpError(400, "Manual surge can't exceed the surge cap");
    await pricing.save(b.data, req.auth!.sub);
    await prisma.auditLog.create({ data: { actorId: req.auth!.sub, action: "config.pricing", entity: "config", entityId: "pricing", dataJson: JSON.stringify(b.data) } });
    res.json({ config: pricing.cfg, surge: pricing.describe() });
  }));

  // ---- disputes
  app.post("/rides/:id/dispute", requireAuth, requireRole("passenger", "driver"), wrap(async (req, res) => {
    const b = disputeSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Please describe the problem (5–500 characters)");
    res.status(201).json({ dispute: await d.disputes.create(req.auth!.sub, req.auth!.role, String(req.params.id), b.data) });
  }));
  app.get("/admin/disputes", ...admin, wrap(async (req, res) => res.json({ disputes: await d.disputes.list(typeof req.query.status === "string" ? req.query.status : undefined) })));
  app.post("/admin/disputes/:id/resolve", ...admin, wrap(async (req, res) => {
    const b = resolveDisputeSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, "Invalid resolution");
    res.json({ dispute: await d.disputes.resolve(String(req.params.id), req.auth!.sub, b.data) });
  }));

  // ---- Commute Pass analytics
  app.get("/admin/commute/stats", ...admin, wrap(async (_req, res) => { if (!d.commute) throw new HttpError(503, "Commute Pass unavailable"); res.json(await d.commute.stats()); }));

  // ---- simulation
  const sim = () => { if (!d.sim) throw new HttpError(503, "Simulation is unavailable"); return d.sim; };
  app.get("/admin/sim", ...admin, wrap(async (_req, res) => res.json({ status: sim().status() })));
  app.post("/admin/sim/start", ...admin, wrap(async (req, res) => {
    const parsed = simConfigSchema.partial().safeParse(req.body ?? {});
    if (!parsed.success) throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid simulation settings");
    res.json({ status: await sim().start(parsed.data) });
  }));
  app.post("/admin/sim/stop", ...admin, wrap(async (_req, res) => res.json({ status: await sim().stop() })));
  app.post("/admin/sim/reset", ...admin, wrap(async (_req, res) => res.json({ status: await sim().reset() })));
  app.post("/admin/sim/speed", ...admin, wrap(async (req, res) => {
    const b = z.object({ speed: z.number().min(1).max(50) }).safeParse(req.body);
    if (!b.success) throw new HttpError(400, "Speed must be between 1× and 50×");
    res.json({ status: sim().setSpeed(b.data.speed) });
  }));
  app.get("/admin/sim/perf", ...admin, wrap(async (_req, res) => {
    if (!d.perf) throw new HttpError(503, "Performance monitor unavailable");
    res.json({ report: d.perf.report(sim().tickMs), status: sim().status() });
  }));
}
