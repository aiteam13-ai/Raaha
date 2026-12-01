import type { Express, Request, Response } from "express";
import { compareRequestSchema, pulseConfigSchema } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import type { CompareService } from "./pulse/compareService";
import type { PulseService } from "./pulse/service";
import { HttpError, sendError } from "./rides";

export function registerPulseRoutes(app: Express, pulse: PulseService, compare: CompareService) {
  const driver = [requireAuth, requireRole("driver")] as const, admin = [requireAuth, requireRole("admin")] as const;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => { try { await fn(req, res); } catch (e) { if (!sendError(res, e)) throw e; } };

  // ---- drivers: pre-position suggestions and the Pulse score
  app.get("/driver/reposition", ...driver, wrap(async (req, res) => res.json({ suggestion: pulse.openFor(req.auth!.sub) })));
  app.post("/driver/reposition/:id/accept", ...driver, wrap(async (req, res) => {
    const s = await pulse.respond(req.auth!.sub, String(req.params.id), true);
    if (!s) throw new HttpError(410, "This suggestion has expired");
    res.json({ suggestion: s });
  }));
  app.post("/driver/reposition/:id/ignore", ...driver, wrap(async (req, res) => { await pulse.respond(req.auth!.sub, String(req.params.id), false); res.json({ ok: true }); }));
  app.get("/driver/pulse", ...driver, wrap(async (req, res) => {
    const s = await pulse.pulseScore(req.auth!.sub);
    if (!s) throw new HttpError(404, "Driver profile not found");
    res.json({ pulse: s, enabled: pulse.cfg.enabled });
  }));

  // ---- admin: forecast map, controls, A/B comparison
  app.get("/forecast/zones", ...admin, wrap(async (req, res) => res.json(pulse.forecastView(Math.min(30, Math.max(5, Number(req.query.horizon) || 10))))));
  app.get("/admin/pulse", ...admin, wrap(async (_req, res) => res.json(await pulse.status())));
  app.put("/admin/pulse", ...admin, wrap(async (req, res) => {
    const b = pulseConfigSchema.safeParse(req.body);
    if (!b.success) throw new HttpError(400, "enabled and guarantee must be true/false");
    await pulse.setConfig(b.data, req.auth!.sub);
    await prisma.auditLog.create({ data: { actorId: req.auth!.sub, action: "config.pulse", entity: "config", entityId: "pulse", dataJson: JSON.stringify(b.data) } });
    res.json(await pulse.status());
  }));
  app.post("/admin/compare/run", ...admin, wrap(async (req, res) => {
    const b = compareRequestSchema.safeParse(req.body ?? {});
    if (!b.success) throw new HttpError(400, b.error.issues[0]?.message ?? "Invalid comparison settings");
    res.status(202).json({ result: await compare.start(b.data) });
  }));
  app.get("/admin/compare/latest", ...admin, wrap(async (_req, res) => res.json({ result: await compare.latest() })));
  app.get("/admin/compare/:id", ...admin, wrap(async (req, res) => { const r = compare.get(String(req.params.id)); if (!r) throw new HttpError(404, "Comparison not found"); res.json({ result: r }); }));
}
