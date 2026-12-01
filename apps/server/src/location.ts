import type { Server } from "socket.io";
import { RIDE_EVENTS, SOCKET_EVENTS, type DriverPosition, type LatLng, type LocationUpdate, type VehicleType } from "@raaha/shared";
import { prisma } from "./db";
import { GeoIndex } from "./geoIndex";

export const STALE_MS = 30_000;
const DB_FLUSH_MS = 10_000;

/** Tracks online drivers' live positions. The only writer of driver presence. */
export class LocationService {
  readonly index = new GeoIndex();
  private online = new Map<string, VehicleType>(); // driverId -> vehicle, set when going online
  private lastFlush = new Map<string, number>();
  private busy = new Map<string, string>(); // driverId -> riderId while assigned to a ride
  /** Drivers whose position must not be persisted (simulated drivers). */
  readonly noPersist = new Set<string>();
  private sweeper?: NodeJS.Timeout;
  private updateListeners: ((pos: DriverPosition) => void)[] = [];
  /** Subscribe to every accepted position (trip metering, reposition arrival detection, …). */
  addUpdateListener(fn: (pos: DriverPosition) => void) { this.updateListeners.push(fn); }

  constructor(private io?: Server) {}

  isOnline(id: string) { return this.online.has(id); }

  setOnline(id: string, vehicleType: VehicleType) { this.online.set(id, vehicleType); }

  isBusy(id: string) { return this.busy.has(id); }

  /** Driver is now serving a rider: hide from everyone else's map, stream only to that rider. */
  assign(driverId: string, riderId: string) {
    this.busy.set(driverId, riderId);
  }
  release(driverId: string) { this.busy.delete(driverId); }

  /** Idle (unassigned) drivers near a point, nearest first. */
  availableNearby(center: LatLng, radiusKm: number, vehicleType?: VehicleType) {
    return this.index.nearby(center, radiusKm, vehicleType).filter((d) => !this.busy.has(d.id));
  }

  setOffline(id: string): boolean {
    this.online.delete(id);
    this.lastFlush.delete(id);
    this.noPersist.delete(id);
    const had = this.index.remove(id);
    return had;
  }

  /** Returns the stored position, or null if the driver isn't online (update ignored). */
  update(id: string, u: LocationUpdate, now = Date.now()): DriverPosition | null {
    const vehicleType = this.online.get(id);
    if (!vehicleType) return null;
    const prev = this.index.get(id);
    const pos: DriverPosition = {
      id, lat: u.lat, lng: u.lng, vehicleType, ts: now,
      heading: u.heading ?? prev?.heading ?? 0,
      speed: u.speed ?? 0,
    };
    this.index.upsert(pos);
    // Matched rider gets their driver's position immediately; everyone else sees batched snapshots (FleetHub).
    const riderId = this.busy.get(id);
    if (riderId) this.io?.to(`user:${riderId}`).emit(RIDE_EVENTS.driverPosition, { lat: pos.lat, lng: pos.lng, heading: pos.heading, ts: pos.ts });
    for (const fn of this.updateListeners) fn(pos);
    if (!this.noPersist.has(id)) this.maybeFlush(pos);
    return pos;
  }

  /** Drop drivers who stopped reporting (closed tab, lost signal). Returns removed ids. */
  sweep(now = Date.now()): string[] {
    // Drivers serving a ride are never swept: a signal drop must not abandon a rider mid-trip.
    const gone = this.index.all().filter((d) => now - d.ts > STALE_MS && !this.busy.has(d.id)).map((d) => d.id);
    for (const id of gone) {
      this.setOffline(id);
      void prisma.driver.update({ where: { userId: id }, data: { status: "offline" } }).catch(() => {});
    }
    return gone;
  }

  startSweeper() { this.sweeper = setInterval(() => this.sweep(), 10_000); this.sweeper.unref(); }
  stop() { if (this.sweeper) clearInterval(this.sweeper); }

  private maybeFlush(p: DriverPosition) {
    const now = Date.now(); // throttle on wall-clock time even when a simulation feeds virtual timestamps
    if (now - (this.lastFlush.get(p.id) ?? 0) < DB_FLUSH_MS) return;
    this.lastFlush.set(p.id, now);
    void prisma.driver.update({
      where: { userId: p.id },
      data: { lat: p.lat, lng: p.lng, heading: p.heading, lastSeen: new Date(now) },
    }).catch(() => {});
  }
}
