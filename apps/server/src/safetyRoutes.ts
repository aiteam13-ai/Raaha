import type { Express } from "express";
import { rateLimit } from "express-rate-limit";
import { contactSchema, sosSchema } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { env } from "./env";
import type { SafetyService } from "./safety";
import { sendError } from "./rides";

export function registerSafetyRoutes(app: Express, safety: SafetyService) {
  const wrap = (fn: (req: import("express").Request, res: import("express").Response) => Promise<unknown>) =>
    async (req: import("express").Request, res: import("express").Response) => { try { await fn(req, res); } catch (e) { if (!sendError(res, e)) throw e; } };
  const both = [requireAuth, requireRole("passenger", "driver")] as const;

  // Trusted contacts (riders)
  app.get("/contacts", requireAuth, requireRole("passenger"), wrap(async (req, res) => res.json({ contacts: await safety.contacts(req.auth!.sub) })));
  app.post("/contacts", requireAuth, requireRole("passenger"), wrap(async (req, res) => {
    const b = contactSchema.safeParse(req.body);
    if (!b.success) return void res.status(400).json({ error: b.error.issues[0]?.message ?? "Invalid contact" });
    res.status(201).json({ contact: await safety.addContact(req.auth!.sub, b.data.name, b.data.phone) });
  }));
  app.delete("/contacts/:id", requireAuth, requireRole("passenger"), wrap(async (req, res) => { await safety.removeContact(req.auth!.sub, String(req.params.id)); res.json({ ok: true }); }));

  // SOS (rider or driver on an active ride) + admin handling
  app.post("/rides/:id/sos", ...both, wrap(async (req, res) => {
    const b = sosSchema.safeParse(req.body ?? {});
    if (!b.success) return void res.status(400).json({ error: "Invalid SOS details" });
    res.status(201).json({ sos: await safety.raiseSos({ id: req.auth!.sub, role: req.auth!.role }, String(req.params.id), b.data) });
  }));
  app.get("/admin/sos", requireAuth, requireRole("admin"), wrap(async (_req, res) => res.json({ sos: await safety.listSos() })));
  app.post("/admin/sos/:id/resolve", requireAuth, requireRole("admin"), wrap(async (req, res) => res.json({ sos: await safety.resolveSos(String(req.params.id), req.auth!.sub) })));

  // Share trip: rider creates/revokes; anyone with the unguessable token can read a minimal live view.
  app.post("/rides/:id/share", requireAuth, requireRole("passenger"), wrap(async (req, res) => res.status(201).json(await safety.createShare(req.auth!.sub, String(req.params.id)))));
  app.delete("/rides/:id/share", requireAuth, requireRole("passenger"), wrap(async (req, res) => { await safety.revokeShare(req.auth!.sub, String(req.params.id)); res.json({ ok: true }); }));
  const publicLimiter = rateLimit({ windowMs: 60_000, limit: env.NODE_ENV === "test" ? 1000 : 90, standardHeaders: true, legacyHeaders: false });
  app.get("/share/:token", publicLimiter, wrap(async (req, res) => { res.set("Cache-Control", "no-store"); res.json(await safety.publicView(String(req.params.token))); }));

  // Chat history (sending is over the socket)
  app.get("/rides/:id/chat", ...both, wrap(async (req, res) => res.json({ messages: await safety.chatHistory(req.auth!.sub, String(req.params.id)) })));
}
