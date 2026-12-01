import type { Express } from "express";
import { rateSchema, topupSchema } from "@raaha/shared";
import { requireAuth, requireRole } from "./auth";
import { prisma } from "./db";
import type { FeedbackService } from "./feedback";
import type { PaymentService } from "./payments";
import { loadReceipt, receiptHtml, receiptPdf } from "./receipt";
import { HttpError, sendError } from "./rides";

export function registerPaymentRoutes(app: Express, payments: PaymentService, feedback: FeedbackService) {
  app.get("/wallet", requireAuth, requireRole("passenger", "driver"), async (req, res) => res.json(await payments.wallet(req.auth!.sub)));

  app.post("/wallet/topup", requireAuth, requireRole("passenger"), async (req, res) => {
    const b = topupSchema.safeParse(req.body);
    if (!b.success) return void res.status(400).json({ error: "Top-ups are ₹50–₹5,000 via UPI or card" });
    await payments.topup(req.auth!.sub, b.data.amount, b.data.method);
    res.status(201).json(await payments.wallet(req.auth!.sub));
  });

  app.get("/driver/earnings", requireAuth, requireRole("driver"), async (req, res) => res.json(await payments.earnings(req.auth!.sub)));

  app.post("/rides/:id/rate", requireAuth, requireRole("passenger", "driver"), async (req, res) => {
    const b = rateSchema.safeParse(req.body);
    if (!b.success) return void res.status(400).json({ error: b.error.issues[0]?.message ?? "Invalid rating" });
    try { res.status(201).json(await feedback.rate(String(req.params.id), req.auth!.sub, b.data)); } catch (e) { if (!sendError(res, e)) throw e; }
  });

  /** Receipt as HTML or PDF. Only the rider (and admins) can download it. */
  app.get("/rides/:id/receipt", requireAuth, requireRole("passenger", "admin"), async (req, res) => {
    try {
      const ride = await prisma.ride.findUnique({ where: { id: String(req.params.id) } });
      if (!ride || (req.auth!.role === "passenger" && ride.riderId !== req.auth!.sub)) throw new HttpError(404, "Ride not found");
      const data = await loadReceipt(ride);
      if (!data) throw new HttpError(409, "A receipt is available once the trip is completed");
      if (req.query.format === "pdf") {
        res.type("application/pdf").set("Content-Disposition", `attachment; filename="raaha-receipt-${data.shortId}.pdf"`).send(await receiptPdf(data));
      } else res.type("html").send(receiptHtml(data));
    } catch (e) { if (!sendError(res, e)) throw e; }
  });
}
