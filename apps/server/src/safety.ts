import { randomBytes } from "node:crypto";
import type { Ride } from "@prisma/client";
import type { Server } from "socket.io";
import { CHAT_EVENTS, SAFETY_EVENTS, type ChatMsg, type RideStatus, type Role, type ShareView, type SosDto, type TrustedContactDto, type VehicleType } from "@raaha/shared";
import { prisma } from "./db";
import type { LocationService } from "./location";
import { HttpError } from "./rides";
import { isTerminal } from "./rideState";

const LIVE: RideStatus[] = ["accepted", "driver_arriving", "arrived", "in_progress"];
export const SHARE_TTL_MS = 6 * 60 * 60_000;      // a link lives at most 6 h …
export const SHARE_GRACE_MS = 30 * 60_000;         // … or 30 min after the ride ends
export const MAX_CONTACTS = 5;
const CHAT_LIMIT = { perMinute: 20 };

/** Hide anything that looks like a phone number so riders and drivers can't swap numbers through chat. */
export const maskNumbers = (s: string) => s.replace(/\+?\d[\d\s().-]{6,}\d/g, "•••• (number hidden)");
const firstName = (n: string) => n.split(/\s+/)[0] ?? n;

export class SafetyService {
  private chatHits = new Map<string, number[]>();
  constructor(private io?: Server, private loc?: LocationService) {}

  // ------------------------------------------------------------------ trusted contacts
  async contacts(userId: string): Promise<TrustedContactDto[]> {
    return (await prisma.trustedContact.findMany({ where: { userId }, orderBy: { createdAt: "asc" } })).map((c) => ({ id: c.id, name: c.name, phone: c.phone }));
  }
  async addContact(userId: string, name: string, phone: string): Promise<TrustedContactDto> {
    if ((await prisma.trustedContact.count({ where: { userId } })) >= MAX_CONTACTS) throw new HttpError(400, `You can add up to ${MAX_CONTACTS} trusted contacts`);
    const c = await prisma.trustedContact.create({ data: { userId, name, phone } });
    return { id: c.id, name: c.name, phone: c.phone };
  }
  async removeContact(userId: string, id: string) {
    const { count } = await prisma.trustedContact.deleteMany({ where: { id, userId } });
    if (!count) throw new HttpError(404, "Contact not found");
  }

  // ------------------------------------------------------------------ share link
  private async liveRide(rideId: string, userId: string): Promise<Ride> {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || (ride.riderId !== userId && ride.driverId !== userId)) throw new HttpError(404, "Ride not found");
    return ride;
  }

  /** Rider creates (or re-uses) a public, read-only tracking link for an active ride. */
  async createShare(riderId: string, rideId: string, now = new Date()) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.riderId !== riderId) throw new HttpError(404, "Ride not found");
    if (!LIVE.includes(ride.status as RideStatus)) throw new HttpError(409, "You can share a trip once a driver is on the way");
    const existing = await prisma.shareLink.findFirst({ where: { rideId, revokedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" } });
    if (existing) return { token: existing.token, expiresAt: existing.expiresAt.toISOString() };
    const link = await prisma.shareLink.create({ data: { token: randomBytes(18).toString("base64url"), rideId, createdBy: riderId, expiresAt: new Date(now.getTime() + SHARE_TTL_MS) } });
    return { token: link.token, expiresAt: link.expiresAt.toISOString() };
  }
  async revokeShare(riderId: string, rideId: string) {
    const ride = await prisma.ride.findUnique({ where: { id: rideId } });
    if (!ride || ride.riderId !== riderId) throw new HttpError(404, "Ride not found");
    await prisma.shareLink.updateMany({ where: { rideId, revokedAt: null }, data: { revokedAt: new Date() } });
  }

  /** Public view: no auth, no OTP, no rider identity, no phone numbers. */
  async publicView(token: string, now = new Date()): Promise<ShareView> {
    const link = await prisma.shareLink.findUnique({ where: { token } });
    if (!link || link.revokedAt) throw new HttpError(404, "This tracking link isn't valid");
    const ride = await prisma.ride.findUnique({ where: { id: link.rideId } });
    if (!ride) throw new HttpError(404, "This tracking link isn't valid");
    const endedAt = ride.endedAt?.getTime();
    if (now > link.expiresAt || (isTerminal(ride.status as RideStatus) && endedAt && now.getTime() > endedAt + SHARE_GRACE_MS)) throw new HttpError(410, "This tracking link has expired");
    const d = ride.driverId ? await prisma.driver.findUnique({ where: { userId: ride.driverId }, include: { user: true } }) : null;
    const pos = ride.driverId && !isTerminal(ride.status as RideStatus) ? this.loc?.index.get(ride.driverId) : undefined;
    return {
      status: ride.status as RideStatus, vehicleType: ride.vehicleType as VehicleType,
      driver: d ? { firstName: firstName(d.user.name), rating: d.user.rating, plate: d.plate } : null,
      pickup: { lat: ride.pickupLat, lng: ride.pickupLng, address: ride.pickupAddress }, drop: { lat: ride.dropLat, lng: ride.dropLng, address: ride.dropAddress },
      driverPosition: pos ? { lat: pos.lat, lng: pos.lng, heading: pos.heading, ts: pos.ts } : null, expiresAt: link.expiresAt.toISOString(),
    };
  }

  // ------------------------------------------------------------------ SOS
  private async toSosDto(s: { id: string; rideId: string; status: string; createdAt: Date; userId: string; role: string; lat: number | null; lng: number | null; note: string | null; notifiedJson: string }): Promise<SosDto> {
    const [user, ride] = await Promise.all([prisma.user.findUnique({ where: { id: s.userId } }), prisma.ride.findUnique({ where: { id: s.rideId } })]);
    const [rider, drv] = await Promise.all([
      ride ? prisma.user.findUnique({ where: { id: ride.riderId } }) : null,
      ride?.driverId ? prisma.driver.findUnique({ where: { userId: ride.driverId }, include: { user: true } }) : null,
    ]);
    return {
      id: s.id, rideId: s.rideId, status: s.status as "open" | "resolved", createdAt: s.createdAt.toISOString(),
      raisedBy: { id: s.userId, name: user?.name ?? "Unknown", role: s.role as Role }, lat: s.lat, lng: s.lng, note: s.note,
      notified: JSON.parse(s.notifiedJson) as string[],
      trip: { pickup: ride?.pickupAddress ?? null, drop: ride?.dropAddress ?? null, driver: drv?.user.name ?? null, rider: rider?.name ?? null, plate: drv?.plate ?? null, status: (ride?.status ?? "completed") as RideStatus },
    };
  }

  /**
   * Raise an emergency alert. The admin console is notified FIRST (immediately after the row is saved);
   * contacts are notified afterwards, so a slow step can never delay the alert to ops.
   */
  async raiseSos(user: { id: string; role: Role }, rideId: string, input: { lat?: number; lng?: number; note?: string }): Promise<SosDto> {
    const ride = await this.liveRide(rideId, user.id);
    if (!LIVE.includes(ride.status as RideStatus)) throw new HttpError(409, "SOS is available during an active ride");
    const pos = ride.driverId ? this.loc?.index.get(ride.driverId) : undefined;
    const row = await prisma.sosEvent.create({ data: { rideId, userId: user.id, role: user.role, lat: input.lat ?? pos?.lat ?? null, lng: input.lng ?? pos?.lng ?? null, note: input.note ?? null } });
    const dto = await this.toSosDto(row);
    this.io?.to("role:admin").emit(SAFETY_EVENTS.sos, dto);

    // Simulated contact notification (a real build would send SMS). Riders' contacts also get a live tracking link.
    const notified: string[] = [];
    if (user.role === "passenger") {
      const contacts = await prisma.trustedContact.findMany({ where: { userId: user.id } });
      let link = "";
      try { link = ` Track live: /track/${(await this.createShare(user.id, rideId)).token}`; } catch { /* ride just ended */ }
      for (const c of contacts) { notified.push(c.name); console.log(`[SMS→${c.phone}] ${dto.raisedBy.name} raised an SOS on a RAAHA ride.${link}`); }
      if (notified.length) {
        await prisma.sosEvent.update({ where: { id: row.id }, data: { notifiedJson: JSON.stringify(notified) } });
        dto.notified = notified;
      }
    }
    return dto;
  }
  async listSos(): Promise<SosDto[]> {
    const rows = await prisma.sosEvent.findMany({ orderBy: [{ status: "asc" }, { createdAt: "desc" }], take: 50 });
    return Promise.all(rows.map((r) => this.toSosDto(r)));
  }
  async resolveSos(id: string, adminId: string): Promise<SosDto> {
    const { count } = await prisma.sosEvent.updateMany({ where: { id, status: "open" }, data: { status: "resolved", resolvedAt: new Date(), resolvedBy: adminId } });
    const row = await prisma.sosEvent.findUnique({ where: { id } });
    if (!row) throw new HttpError(404, "SOS not found");
    if (!count && row.status !== "resolved") throw new HttpError(409, "Could not resolve");
    const dto = await this.toSosDto(row);
    this.io?.to("role:admin").emit(SAFETY_EVENTS.sosResolved, dto);
    return dto;
  }

  // ------------------------------------------------------------------ in-ride chat
  private rateLimited(userId: string, now: number): boolean {
    const hits = (this.chatHits.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (hits.length >= CHAT_LIMIT.perMinute) { this.chatHits.set(userId, hits); return true; }
    hits.push(now); this.chatHits.set(userId, hits);
    return false;
  }
  private toMsg(m: { id: string; rideId: string; fromId: string; body: string; createdAt: Date }, ride: Ride): ChatMsg {
    return { id: m.id, rideId: m.rideId, fromId: m.fromId, fromRole: m.fromId === ride.riderId ? "passenger" : "driver", body: m.body, at: m.createdAt.toISOString() };
  }

  /** Only the rider and driver of an active ride may chat. Phone numbers in messages are masked. */
  async sendChat(userId: string, rideId: string, body: string, now = Date.now()): Promise<ChatMsg> {
    const ride = await this.liveRide(rideId, userId);
    if (!LIVE.includes(ride.status as RideStatus)) throw new HttpError(409, "Chat is available during an active ride");
    if (this.rateLimited(userId, now)) throw new HttpError(429, "You're sending messages too fast");
    const row = await prisma.chatMessage.create({ data: { rideId, fromId: userId, body: maskNumbers(body.trim()) } });
    const msg = this.toMsg(row, ride);
    for (const id of [ride.riderId, ride.driverId]) if (id) this.io?.to(`user:${id}`).emit(CHAT_EVENTS.message, msg);
    return msg;
  }
  async chatHistory(userId: string, rideId: string): Promise<ChatMsg[]> {
    const ride = await this.liveRide(rideId, userId);
    return (await prisma.chatMessage.findMany({ where: { rideId }, orderBy: { createdAt: "asc" }, take: 200 })).map((m) => this.toMsg(m, ride));
  }
}
