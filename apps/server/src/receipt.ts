import PDFDocument from "pdfkit";
import type { Ride } from "@prisma/client";
import { VEHICLES, type VehicleType } from "@raaha/shared";
import { prisma } from "./db";

export interface ReceiptData {
  id: string; shortId: string; date: string; riderName: string; driverName: string; plate: string; vehicle: string;
  pickup: string; drop: string; lines: { label: string; amount: number; note?: string }[];
  fare: number; tip: number; total: number; method: string;
}

export async function loadReceipt(ride: Ride): Promise<ReceiptData | null> {
  if (ride.status !== "completed" || ride.finalFare == null) return null;
  const [rider, driver] = await Promise.all([
    prisma.user.findUnique({ where: { id: ride.riderId } }),
    ride.driverId ? prisma.driver.findUnique({ where: { userId: ride.driverId }, include: { user: true } }) : null,
  ]);
  let lines: ReceiptData["lines"] = [];
  try { lines = (JSON.parse(ride.fareJson ?? "{}") as { explain?: ReceiptData["lines"] }).explain ?? []; } catch { /* old rides */ }
  return {
    id: ride.id, shortId: ride.id.slice(-8).toUpperCase(), date: (ride.endedAt ?? ride.requestedAt).toISOString(),
    riderName: rider?.name ?? "Rider", driverName: driver?.user.name ?? "Driver", plate: driver?.plate ?? "—",
    vehicle: VEHICLES[ride.vehicleType as VehicleType]?.label ?? ride.vehicleType,
    pickup: ride.pickupAddress ?? "Pickup", drop: ride.dropAddress ?? "Drop", lines,
    fare: ride.finalFare, tip: ride.tip, total: Math.round((ride.finalFare + ride.tip) * 100) / 100, method: ride.paymentMethod,
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const money = (n: number) => `${n < 0 ? "−" : ""}₹${Math.abs(n).toFixed(2)}`;

export function receiptHtml(r: ReceiptData): string {
  const rows = r.lines.map((l) => `<tr><td>${esc(l.label)}${l.note ? `<br><small>${esc(l.note)}</small>` : ""}</td><td class="n">${money(l.amount)}</td></tr>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RAAHA receipt ${esc(r.shortId)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:520px;margin:24px auto;padding:0 16px;color:#0f172a}h1{margin:0}small{color:#64748b}table{width:100%;border-collapse:collapse;margin:12px 0}td{padding:6px 0;border-bottom:1px solid #e2e8f0}.n{text-align:right;white-space:nowrap}.total td{font-weight:700;font-size:1.1em;border-bottom:0}.badge{display:inline-block;background:#C2512E;color:#fff;border-radius:8px;padding:2px 10px;font-weight:700}</style></head><body>
<p><span class="badge">RAAHA</span></p><h1>Trip receipt</h1><p><small>#${esc(r.shortId)} · ${esc(new Date(r.date).toLocaleString("en-IN"))}</small></p>
<p><b>${esc(r.riderName)}</b><br>🟢 ${esc(r.pickup)}<br>🔴 ${esc(r.drop)}</p>
<p>${esc(r.vehicle)} · ${esc(r.driverName)} · ${esc(r.plate)}</p>
<table>${rows}<tr class="total"><td>Fare</td><td class="n">${money(r.fare)}</td></tr>${r.tip ? `<tr><td>Tip</td><td class="n">${money(r.tip)}</td></tr>` : ""}<tr class="total"><td>Total (${esc(r.method)})</td><td class="n">${money(r.total)}</td></tr></table>
<p><small>Thank you for riding with RAAHA. Fare is based on actual distance and time.</small></p></body></html>`;
}

export function receiptPdf(r: ReceiptData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A5", margin: 36 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c)).on("end", () => resolve(Buffer.concat(chunks))).on("error", reject);
    // pdfkit's built-in fonts have no ₹ glyph, so amounts are printed as "Rs."
    const m = (n: number) => `${n < 0 ? "-" : ""}Rs. ${Math.abs(n).toFixed(2)}`;
    doc.fontSize(20).fillColor("#C2512E").text("RAAHA", { continued: true }).fillColor("#0f172a").text("  Trip receipt");
    doc.moveDown(0.3).fontSize(9).fillColor("#64748b").text(`#${r.shortId}  |  ${new Date(r.date).toLocaleString("en-IN")}`);
    doc.moveDown().fontSize(11).fillColor("#0f172a").text(r.riderName, { underline: false });
    doc.fontSize(9).fillColor("#334155").text(`From: ${r.pickup}`).text(`To:   ${r.drop}`);
    doc.moveDown(0.5).text(`${r.vehicle}  |  ${r.driverName}  |  ${r.plate}`).moveDown();
    const line = (label: string, amount: number, bold = false) => {
      const y = doc.y;
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 10).fillColor("#0f172a").text(label, 36, y, { width: 240 });
      doc.text(m(amount), 280, y, { width: 100, align: "right" });
      doc.moveDown(0.4);
    };
    for (const l of r.lines) line(l.label, l.amount);
    doc.moveTo(36, doc.y).lineTo(380, doc.y).strokeColor("#cbd5e1").stroke().moveDown(0.4);
    line("Fare", r.fare, true);
    if (r.tip) line("Tip", r.tip);
    line(`Total (${r.method})`, r.total, true);
    doc.moveDown().font("Helvetica").fontSize(8).fillColor("#64748b").text("Thank you for riding with RAAHA. Fare is based on actual distance and time.");
    doc.end();
  });
}
