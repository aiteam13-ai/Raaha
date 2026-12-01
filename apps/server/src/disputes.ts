import type { Server } from "socket.io";
import type { z } from "zod";
import { DISPUTE_CATEGORIES, type DisputeDto, type RideStatus, type Role, type disputeSchema, type resolveDisputeSchema } from "@raaha/shared";
import { prisma } from "./db";
import type { PaymentService } from "./payments";
import { HttpError } from "./rides";
import { isTerminal } from "./rideState";

const WINDOW_MS = 7 * 86_400_000;

export class DisputeService {
  constructor(private payments: PaymentService, private io?: Server) {}

  private async dto(d: { id: string; rideId: string; userId: string; role: string; category: string; message: string; status: string; createdAt: Date; resolution: string | null; refund: number }): Promise<DisputeDto> {
    const [u, ride] = await Promise.all([prisma.user.findUnique({ where: { id: d.userId } }), prisma.ride.findUnique({ where: { id: d.rideId } })]);
    return {
      id: d.id, rideId: d.rideId, status: d.status as DisputeDto["status"], category: d.category, message: d.message, createdAt: d.createdAt.toISOString(),
      raisedBy: { id: d.userId, name: u?.name ?? "Unknown", role: d.role as Role }, trip: { pickup: ride?.pickupAddress ?? null, drop: ride?.dropAddress ?? null, fare: ride?.finalFare ?? ride?.cancelFee ?? null },
      resolution: d.resolution, refund: d.refund,
    };
  }

  /** A rider or driver reports a problem with a finished trip (within 7 days; one open dispute per ride and person). */
  async create(userId: string, role: Role, rideId: string, input: z.infer<typeof disputeSchema>): Promise<DisputeDto> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || (ride.riderId !== userId && ride.driverId !== userId)) throw new HttpError(404, "Ride not found");
    if (!isTerminal(ride.status as RideStatus) || !ride.driverId) throw new HttpError(409, "You can report an issue once the trip has ended");
    if (Date.now() - (ride.endedAt ?? ride.requestedAt).getTime() > WINDOW_MS) throw new HttpError(409, "The reporting window for this trip has closed");
    if (!DISPUTE_CATEGORIES.includes(input.category)) throw new HttpError(400, "Unknown category");
    if (await prisma.dispute.findFirst({ where: { rideId, userId, status: "open" } })) throw new HttpError(409, "You already have an open report for this trip");
    const row = await prisma.dispute.create({ data: { rideId, userId, role, category: input.category, message: input.message } });
    const out = await this.dto(row);
    this.io?.to("role:admin").emit("dispute:new", out);
    return out;
  }

  async list(status?: string): Promise<DisputeDto[]> {
    const rows = await prisma.dispute.findMany({ where: status && status !== "all" ? { status } : {}, orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 100 });
    return Promise.all(rows.map((r) => this.dto(r)));
  }

  /** Refunds go to the rider's wallet (capped at what they paid); a dispute can only be resolved once. */
  async resolve(id: string, adminId: string, input: z.infer<typeof resolveDisputeSchema>): Promise<DisputeDto> {
    const d = await prisma.dispute.findUnique({ where: { id } });
    if (!d) throw new HttpError(404, "Dispute not found");
    if (d.status !== "open") throw new HttpError(409, "This dispute has already been resolved");
    const ride = await prisma.ride.findUnique({ where: { id: d.rideId } });
    let refund = 0;
    if (input.action === "refund") {
      if (d.role !== "passenger") throw new HttpError(400, "Only riders can be refunded");
      const paid = ride?.finalFare ?? ride?.cancelFee ?? 0;
      refund = Math.min(input.amount ?? paid, paid);
      if (refund <= 0) throw new HttpError(400, "Nothing to refund");
    }
    const { count } = await prisma.dispute.updateMany({ where: { id, status: "open" }, data: { status: input.action === "refund" ? "resolved" : "dismissed", resolution: input.note ?? null, refund, resolvedBy: adminId, resolvedAt: new Date() } });
    if (!count) throw new HttpError(409, "This dispute has already been resolved");
    if (refund > 0) await this.payments.refund(d.rideId, ride!.riderId, refund, input.note);
    const out = await this.dto((await prisma.dispute.findUnique({ where: { id } }))!);
    this.io?.to("role:admin").emit("dispute:resolved", out);
    this.io?.to(`user:${d.userId}`).emit("dispute:resolved", { id, status: out.status, refund });
    return out;
  }
}
