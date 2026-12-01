import type { Server, Socket } from "socket.io";
import { FLEET_EVENTS, FLEET_STATES, VEHICLE_TYPES, viewportSchema, type FleetBatch, type FleetCluster, type FleetState, type FleetTuple, type Viewport } from "@raaha/shared";
import type { LocationService } from "./location";

const MAX_INDIVIDUAL = 200;   // above this many drivers in view, admins get clusters instead of markers
const MAX_PASSENGER = 60;     // riders only ever need the nearest few
const VEHICLE_INDEX = new Map(VEHICLE_TYPES.map((v, i) => [v, i]));

interface Sub { socket: Socket; role: "admin" | "passenger"; view: Viewport }

/**
 * Viewport-filtered, batched fleet broadcasts.
 *
 * Instead of one socket message per driver location update (250/s for 500 drivers), each subscriber
 * declares the map area they're looking at and gets ONE snapshot per interval containing only the
 * drivers in that area (clustered for admins when zoomed out). With no subscribers the hub does nothing.
 */
export class FleetHub {
  private subs = new Map<string, Sub>();
  private timer?: NodeJS.Timeout;
  stats = { flushes: 0, messages: 0, tuples: 0, lastFlushMs: 0 };

  constructor(private io: Server | undefined, private loc: LocationService, private stateOf: (id: string) => FleetState, private intervalMs = 1000) {}

  get subscribers() { return this.subs.size; }

  subscribe(socket: Socket, role: "admin" | "passenger") {
    socket.on(FLEET_EVENTS.viewport, (payload: unknown) => {
      const v = viewportSchema.safeParse(payload);
      if (v.success) this.subs.set(socket.id, { socket, role, view: v.data });
    });
    socket.on("disconnect", () => { this.subs.delete(socket.id); });
  }
  /** Test/helper hook. */
  setViewport(socketId: string, socket: Socket, role: "admin" | "passenger", view: Viewport) { this.subs.set(socketId, { socket, role, view }); }

  start() { if (!this.timer) { this.timer = setInterval(() => this.flush(), this.intervalMs); this.timer.unref?.(); } }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.subs.clear(); }

  flush() {
    if (!this.subs.size) return;
    const t0 = performance.now();
    for (const sub of this.subs.values()) {
      const batch = this.build(sub);
      sub.socket.emit(FLEET_EVENTS.batch, batch);
      this.stats.messages++; this.stats.tuples += batch.drivers.length + (batch.clusters?.length ?? 0);
    }
    this.stats.flushes++; this.stats.lastFlushMs = performance.now() - t0;
  }

  /** Exposed for tests. */
  build(sub: Pick<Sub, "role" | "view">): FleetBatch {
    const { view } = sub;
    const inView = this.loc.index.inBounds(view);
    const admin = sub.role === "admin";
    // Riders never see drivers who are already serving someone.
    let list = admin ? inView : inView.filter((d) => !this.loc.isBusy(d.id));
    const total = list.length;
    if (!admin && list.length > MAX_PASSENGER) {
      const cx = (view.minLat + view.maxLat) / 2, cy = (view.minLng + view.maxLng) / 2;
      list = list.sort((a, b) => (a.lat - cx) ** 2 + (a.lng - cy) ** 2 - ((b.lat - cx) ** 2 + (b.lng - cy) ** 2)).slice(0, MAX_PASSENGER);
    }
    const state = (id: string) => (admin ? this.stateOf(id) : "idle");
    if (admin && list.length > MAX_INDIVIDUAL) return { t: Date.now(), total, drivers: [], clusters: this.cluster(list, view.zoom) };
    const drivers: FleetTuple[] = list.map((d) => [d.id, round(d.lat), round(d.lng), Math.round(d.heading), FLEET_STATES.indexOf(state(d.id)), VEHICLE_INDEX.get(d.vehicleType) ?? 0]);
    return { t: Date.now(), total, drivers };
  }

  private cluster(list: { id: string; lat: number; lng: number }[], zoom: number): FleetCluster[] {
    const cell = 0.5 / 2 ** Math.max(0, zoom - 8); // degrees; shrinks as the admin zooms in
    const buckets = new Map<string, { sLat: number; sLng: number; n: number; by: Record<FleetState, number> }>();
    for (const d of list) {
      const k = `${Math.floor(d.lat / cell)}:${Math.floor(d.lng / cell)}`;
      let b = buckets.get(k);
      if (!b) buckets.set(k, (b = { sLat: 0, sLng: 0, n: 0, by: { idle: 0, offered: 0, pickup: 0, trip: 0, reposition: 0 } }));
      b.sLat += d.lat; b.sLng += d.lng; b.n++; b.by[this.stateOf(d.id)]++;
    }
    return [...buckets.values()].map((b) => ({ lat: round(b.sLat / b.n), lng: round(b.sLng / b.n), n: b.n, by: b.by }));
  }
}
const round = (n: number) => Math.round(n * 1e5) / 1e5;
export type { Viewport };
