import type { Payment, Prisma, Ride } from "@prisma/client";
import { PLATFORM_FEE_RATE, type EarningsPeriod, type EarningsView, type LedgerItem, type WalletView } from "@raaha/shared";
import { prisma } from "./db";

const r2 = (n: number) => Math.round(n * 100) / 100;
type Tx = Prisma.TransactionClient;

interface EntryInput { userId: string | null; rideId?: string; kind: string; amount: number; method?: string; note?: string; affectsBalance?: boolean }

/** Write a ledger line and, if it moves real wallet money, update the account balance in the same transaction. */
async function entry(tx: Tx, e: EntryInput) {
  const affects = e.affectsBalance ?? true;
  await tx.ledgerEntry.create({ data: { userId: e.userId, rideId: e.rideId, kind: e.kind, amount: r2(e.amount), method: e.method, note: e.note, affectsBalance: affects } });
  if (affects && e.userId) await tx.user.update({ where: { id: e.userId }, data: { walletBalance: { increment: r2(e.amount) } } });
}

export const toLedgerItem = (l: { id: string; at: Date; kind: string; amount: number; method: string | null; note: string | null; rideId: string | null; affectsBalance: boolean }): LedgerItem =>
  ({ id: l.id, at: l.at.toISOString(), kind: l.kind, amount: l.amount, method: l.method, note: l.note, rideId: l.rideId, affectsBalance: l.affectsBalance });

/**
 * Settles money for finished rides. All methods are idempotent: Payment.rideId is unique,
 * so settling twice can never double-charge or double-credit.
 *
 *  cash   – driver holds the cash; platform fee is debited from the driver's balance.
 *  wallet – rider wallet debited, driver credited (fare − fee), platform credited (fee).
 *  upi/card – simulated gateway: charge is recorded but doesn't touch the wallet; driver credited as for wallet.
 */
export class PaymentService {
  async settleRide(rideId: string): Promise<Payment | null> {
    const existing = await prisma.payment.findUnique({ where: { rideId } });
    if (existing) return existing;
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.status !== "completed" || !ride.driverId || ride.finalFare == null) return null;

    const fare = r2(ride.finalFare);
    const fee = r2(fare * PLATFORM_FEE_RATE);
    const earn = r2(fare - fee);
    const method = ride.paymentMethod;
    try {
      return await prisma.$transaction(async (tx) => {
        const p = await tx.payment.create({ data: { rideId, userId: ride.riderId, driverId: ride.driverId, method, amount: fare, status: "paid", platformFee: fee, driverEarning: earn } });
        const base = { rideId, method };
        if (method === "pass") {
          // Driver is paid exactly what a normal ride on this fare pays. RAAHA absorbs the rider's pass discount as a subsidy.
          const pass = ride.passId ? await tx.commutePass.findUnique({ where: { id: ride.passId } }) : null;
          const subsidy = r2((fare * (pass?.discountPercent ?? 0)) / 100);
          await tx.payment.update({ where: { rideId }, data: { subsidy } });
          await entry(tx, { ...base, userId: ride.riderId, kind: "ride_payment", amount: -r2(fare - subsidy), affectsBalance: false, note: "Covered by your Commute Pass" });
          await entry(tx, { ...base, userId: ride.driverId, kind: "driver_earning", amount: earn, note: "Commute Pass ride, paid at the normal rate" });
          await entry(tx, { ...base, userId: null, kind: "platform_fee", amount: fee, affectsBalance: false });
          if (subsidy > 0) await entry(tx, { ...base, userId: null, kind: "pass_subsidy", amount: -subsidy, affectsBalance: false, note: "Pass discount absorbed by RAAHA" });
          return p;
        }
        if (method === "cash") {
          await entry(tx, { ...base, userId: ride.riderId, kind: "ride_payment", amount: -fare, affectsBalance: false, note: "Paid in cash" });
          await entry(tx, { ...base, userId: ride.driverId, kind: "driver_earning", amount: earn, affectsBalance: false, note: "Cash collected from rider" });
          await entry(tx, { ...base, userId: ride.driverId, kind: "platform_fee", amount: -fee, note: "Platform fee on cash trip" });
        } else {
          await entry(tx, { ...base, userId: ride.riderId, kind: "ride_payment", amount: -fare, affectsBalance: method === "wallet", note: method === "wallet" ? "Paid from wallet" : `Paid via ${method} (simulated)` });
          await entry(tx, { ...base, userId: ride.driverId, kind: "driver_earning", amount: earn });
        }
        await entry(tx, { ...base, userId: null, kind: "platform_fee", amount: fee, note: method === "cash" ? "Owed by driver (cash trip)" : undefined, affectsBalance: false });
        return p;
      });
    } catch (e) {
      const again = await prisma.payment.findUnique({ where: { rideId } }); // lost a race → already settled
      if (again) return again;
      throw e;
    }
  }

  /** Charge the rider's cancellation fee (wallet may go negative = "amount due") and credit the driver. */
  async settleCancel(rideId: string): Promise<void> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.status !== "cancelled_by_rider" || ride.cancelFee <= 0 || !ride.driverId) return;
    const done = await prisma.ledgerEntry.findFirst({ where: { rideId, kind: "cancel_fee" } });
    if (done) return;
    const fee = r2(ride.cancelFee), earn = r2(fee * (1 - PLATFORM_FEE_RATE));
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: ride.riderId, rideId, kind: "cancel_fee", amount: -fee, note: "Late cancellation fee" });
      await entry(tx, { userId: ride.driverId, rideId, kind: "cancel_fee_earning", amount: earn, note: "Compensation for rider cancellation" });
      await entry(tx, { userId: null, rideId, kind: "platform_fee", amount: r2(fee - earn), affectsBalance: false });
    });
  }

  /** Boot-time safety net: settle any completed ride that is missing its payment. */
  async reconcile(): Promise<number> {
    const rides = await prisma.ride.findMany({ where: { status: "completed", payment: null }, select: { id: true } });
    let n = 0;
    for (const r of rides) if (await this.settleRide(r.id).catch(() => null)) n++;
    return n;
  }

  /** Commute Pass purchase. Wallet is debited; UPI/card is a simulated gateway (recorded, wallet untouched). */
  async chargePass(riderId: string, passId: string, price: number, method: "wallet" | "upi" | "card") {
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: riderId, kind: "pass_purchase", amount: -price, method, affectsBalance: method === "wallet", note: `Commute Pass ${passId.slice(-6)}${method === "wallet" ? "" : ` via ${method} (simulated)`}` });
      await entry(tx, { userId: null, kind: "pass_purchase", amount: price, method, affectsBalance: false, note: `Pass ${passId.slice(-6)}` });
    });
  }
  /** Refund for the unused rides of a cancelled pass. */
  async refundPass(riderId: string, passId: string, amount: number) {
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: riderId, kind: "pass_refund", amount, note: `Unused rides, pass ${passId.slice(-6)}` });
      await entry(tx, { userId: null, kind: "pass_refund", amount: -amount, affectsBalance: false });
    });
  }

  /** Pulse: bonus for a driver who arrives at a suggested zone. The platform pays. */
  async creditBonus(driverId: string, amount: number, suggestionId: string) {
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: driverId, kind: "reposition_bonus", amount, note: `Pre-positioning bonus (${suggestionId.slice(-6)})` });
      await entry(tx, { userId: null, kind: "reposition_bonus", amount: -amount, affectsBalance: false });
    });
  }

  /** Pulse: wait-time guarantee credit to the rider's wallet. */
  async creditGuarantee(rideId: string, riderId: string, amount: number) {
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: riderId, rideId, kind: "guarantee_credit", amount, note: "Wait-time guarantee credit" });
      await entry(tx, { userId: null, rideId, kind: "guarantee_credit", amount: -amount, affectsBalance: false });
    });
  }

  /** Admin-approved refund: credit the rider's wallet; the platform absorbs it. */
  async refund(rideId: string, riderId: string, amount: number, note?: string) {
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: riderId, rideId, kind: "refund", amount, note: note ? `Refund: ${note}` : "Refund after review" });
      await entry(tx, { userId: null, rideId, kind: "refund", amount: -amount, affectsBalance: false });
    });
  }

  async topup(userId: string, amount: number, method: "upi" | "card") {
    await prisma.$transaction((tx) => entry(tx, { userId, kind: "wallet_topup", amount, method, note: `Top-up via ${method} (simulated gateway)` }));
    return (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).walletBalance;
  }

  async wallet(userId: string, take = 50): Promise<WalletView> {
    const [u, rows] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: userId } }),
      prisma.ledgerEntry.findMany({ where: { userId }, orderBy: { at: "desc" }, take }),
    ]);
    return { balance: r2(u.walletBalance), entries: rows.map(toLedgerItem) };
  }

  async earnings(driverId: string, now = new Date()): Promise<EarningsView> {
    const start = new Date(now); start.setHours(0, 0, 0, 0);
    const week = new Date(start.getTime() - 6 * 86_400_000);
    const pays = await prisma.payment.findMany({ where: { driverId }, include: { ride: { select: { tip: true, endedAt: true } } } });
    const agg = (list: typeof pays): EarningsPeriod => ({
      passRides: list.filter((p) => p.method === "pass").length, subsidy: r2(list.reduce((s, p) => s + p.subsidy, 0)),
      trips: list.length, gross: r2(list.reduce((s, p) => s + p.amount, 0)), fees: r2(list.reduce((s, p) => s + p.platformFee, 0)),
      net: r2(list.reduce((s, p) => s + p.driverEarning, 0)), tips: r2(list.reduce((s, p) => s + p.ride.tip, 0)),
    });
    const at = (p: (typeof pays)[number]) => (p.ride.endedAt ?? p.createdAt).getTime();
    const w = await this.wallet(driverId);
    return { today: agg(pays.filter((p) => at(p) >= start.getTime())), week: agg(pays.filter((p) => at(p) >= week.getTime())), total: agg(pays), balance: w.balance, entries: w.entries };
  }

  /** Tip from rider to driver. Same channel as the fare: cash tips are informational only. */
  async tip(ride: Ride, amount: number) {
    const method = ride.paymentMethod;
    const moves = method === "wallet";
    await prisma.$transaction(async (tx) => {
      await entry(tx, { userId: ride.riderId, rideId: ride.id, kind: "tip", amount: -amount, method, affectsBalance: moves, note: method === "cash" ? "Tip paid in cash" : "Tip" });
      await entry(tx, { userId: ride.driverId!, rideId: ride.id, kind: "tip_received", amount, method, affectsBalance: method !== "cash", note: method === "cash" ? "Cash tip" : "Tip from rider" });
      await tx.ride.update({ where: { id: ride.id }, data: { tip: amount } });
    });
  }
}
