import type { Ride } from "@prisma/client";
import type { z } from "zod";
import { RATING_TAGS, RATING_WINDOW_DAYS, type rateSchema } from "@raaha/shared";
import { prisma } from "./db";
import type { PaymentService } from "./payments";
import { HttpError } from "./rides";

/** Weight of the prior average, so one 1★ can't wreck a long-standing 4.8. */
const PRIOR_WEIGHT = 5;
export const rollingAverage = (current: number, count: number, stars: number) => {
  const n = count + PRIOR_WEIGHT;
  return Math.round(((current * n + stars) / (n + 1)) * 100) / 100;
};

export class FeedbackService {
  constructor(private payments: PaymentService) {}

  /** Rate the other party of a completed ride; riders may also tip. One rating per side per ride. */
  async rate(rideId: string, userId: string, input: z.infer<typeof rateSchema>, now = new Date()) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || (ride.riderId !== userId && ride.driverId !== userId)) throw new HttpError(404, "Ride not found");
    if (ride.status !== "completed" || !ride.driverId) throw new HttpError(409, "You can rate a ride once it is completed");
    if (now.getTime() - (ride.endedAt ?? ride.requestedAt).getTime() > RATING_WINDOW_DAYS * 86_400_000) throw new HttpError(409, "The rating window for this ride has closed");

    const isRider = ride.riderId === userId;
    const allowed: readonly string[] = isRider ? RATING_TAGS.toDriver : RATING_TAGS.toRider;
    if (input.tags.some((t) => !allowed.includes(t))) throw new HttpError(400, "Unknown tag");
    if (!isRider && input.tip) throw new HttpError(400, "Only riders can tip");
    const toId = isRider ? ride.driverId : ride.riderId;

    if (await prisma.rating.findUnique({ where: { rideId_fromId: { rideId, fromId: userId } } })) throw new HttpError(409, "You already rated this ride");
    if (input.tip && ride.tip > 0) throw new HttpError(409, "You already tipped for this ride");

    await prisma.$transaction(async (tx) => {
      await tx.rating.create({ data: { rideId, fromId: userId, toId, stars: input.stars, tags: JSON.stringify(input.tags), comment: input.comment ?? null } });
      const target = await tx.user.findUniqueOrThrow({ where: { id: toId } });
      await tx.user.update({ where: { id: toId }, data: { rating: rollingAverage(target.rating, target.ratingCount, input.stars), ratingCount: { increment: 1 } } });
    });
    if (isRider && input.tip && input.tip > 0) await this.payments.tip(ride as Ride, input.tip);
    return { ok: true };
  }
}
