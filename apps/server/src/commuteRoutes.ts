import type { Express, Request, Response } from "express";
import { passPurchaseSchema, passRenewSchema, passRequestSchema, passSkipSchema } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import type { CommutePassService } from "./commute/service";
import { HttpError, sendError } from "./rides";

export function registerCommuteRoutes(app: Express, svc: CommutePassService) {
  const rider = [requireAuth, requireRole("passenger")] as const;
  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response) => { try { await fn(req, res); } catch (e) { if (!sendError(res, e)) throw e; } };
  const bad = (e: { issues: { message: string }[] }) => new HttpError(400, e.issues[0]?.message ?? "Invalid request");

  app.post("/commute/quote", ...rider, wrap(async (req, res) => {
    const b = passRequestSchema.safeParse(req.body);
    if (!b.success) throw bad(b.error);
    res.json({ breakdown: await svc.quote(b.data) });
  }));
  app.post("/commute/passes", ...rider, wrap(async (req, res) => {
    const b = passPurchaseSchema.safeParse(req.body);
    if (!b.success) throw bad(b.error);
    const { paymentMethod, ...rest } = b.data;
    res.status(201).json({ pass: await svc.create(req.auth!.sub, rest, paymentMethod) });
  }));
  app.get("/commute/passes", ...rider, wrap(async (req, res) => res.json({ passes: await svc.list(req.auth!.sub) })));
  app.get("/commute/today", ...rider, wrap(async (req, res) => res.json(await svc.today(req.auth!.sub))));
  const id = (req: Request) => String(req.params.id);
  app.post("/commute/passes/:id/skip", ...rider, wrap(async (req, res) => { const b = passSkipSchema.safeParse(req.body); if (!b.success) throw bad(b.error); res.json({ pass: await svc.skip(req.auth!.sub, id(req), b.data.date) }); }));
  app.post("/commute/passes/:id/unskip", ...rider, wrap(async (req, res) => { const b = passSkipSchema.safeParse(req.body); if (!b.success) throw bad(b.error); res.json({ pass: await svc.unskip(req.auth!.sub, id(req), b.data.date) }); }));
  app.post("/commute/passes/:id/pause", ...rider, wrap(async (req, res) => res.json({ pass: await svc.pause(req.auth!.sub, id(req)) })));
  app.post("/commute/passes/:id/resume", ...rider, wrap(async (req, res) => res.json({ pass: await svc.resume(req.auth!.sub, id(req)) })));
  app.post("/commute/passes/:id/cancel", ...rider, wrap(async (req, res) => res.json({ pass: await svc.cancel(req.auth!.sub, id(req)) })));
  app.post("/commute/passes/:id/renew", ...rider, wrap(async (req, res) => { const b = passRenewSchema.safeParse(req.body); if (!b.success) throw bad(b.error); res.status(201).json({ pass: await svc.renew(req.auth!.sub, id(req), b.data.paymentMethod) }); }));
}
