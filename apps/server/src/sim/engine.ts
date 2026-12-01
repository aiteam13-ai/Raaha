import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import type { Ride } from "@prisma/client";
import { FLEET_STATES, haversineKm, pathLengthKm, pointAlong, simConfigSchema, type FleetState, type LatLng, type SimConfig, type SimStatus, type VehicleType } from "@raaha/shared";
import { prisma } from "../db";
import type { DispatchService } from "../dispatch";
import { ROAD_FACTOR } from "../dispatch/config";
import { getRoute, routing } from "../geoProxy";
import type { LocationService } from "../location";
import type { PerfMonitor } from "../perf";
import { PulseService } from "../pulse/service";
import type { RepositionDto } from "@raaha/shared";
import { TransitionError } from "../rideState";
import { HttpError, type RideService } from "../rides";
import { BASE_SPEED_KMH, FLEET_MIX, intensity, sampleDriverStart, sampleDrop, samplePayment, samplePickup, sampleVehicle } from "./demand";
import { Rng } from "./rng";

type DState = "idle" | "pickup" | "boarding" | "trip" | "reposition";
interface SimDriver {
  id: string; vt: VehicleType; speedKmh: number; pos: LatLng; heading: number; speed: number; state: DState;
  rideId?: string; riderId?: string; path?: LatLng[]; lenKm: number; travelled: number; factor: number;
  cancelAtFrac: number | null; boardUntil: number; busy: boolean; dest?: LatLng;
}
interface SimRider { id: string; rideId?: string; cooldownUntil: number; cancelAt: number | null; creating: boolean }

export interface SimDeps { loc: LocationService; rides: RideService; dispatch: DispatchService; perf?: PerfMonitor; tickMs?: number }
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Virtual drivers and riders that exercise the REAL services (RideService, DispatchService, payments).
 * Everything the agents decide comes from a seeded RNG, so a scenario can be replayed.
 * `speed` scales virtual time: at 20× a minute of traffic passes in 3 real seconds.
 */
export class SimEngine {
  readonly tickMs: number;
  private cfg: SimConfig | null = null;
  private rng = new Rng(1);
  private drivers: SimDriver[] = [];
  private riders: SimRider[] = [];
  private byDriver = new Map<string, SimDriver>();
  private byRider = new Map<string, SimRider>();
  private timer?: NodeJS.Timeout;
  private timers = new Set<NodeJS.Timeout>();
  private running = false;
  private prepared = false;
  private virtualMs = 0;
  private lastTickAt = 0;
  private baseTs = 0;
  private ticking = false;
  private inflight = 0;
  private routeQueue: (() => void)[] = [];
  private routeActive = 0;
  private tickDurations: number[] = [];
  private listeners: (() => void)[] = [];
  private loggedErrors = 0;
  counters = { requested: 0, completed: 0, cancelled: 0, noDrivers: 0, declined: 0, ignored: 0, errors: 0 };

  constructor(private d: SimDeps) { this.tickMs = d.tickMs ?? 2000; }

  /** Late-bound so the monitor can read engine state while the engine reports ticks to it. */
  attachPerf(p: PerfMonitor) { this.d.perf = p; }
  private pulse?: PulseService;
  /** Pulse runs on the simulation's virtual clock while the sim is running; virtual drivers follow its suggestions. */
  attachPulse(p: PulseService) { this.pulse = p; p.sim = this; }
  timeScaleFor(riderId: string) { return this.byRider.has(riderId) ? this.cfg?.speed ?? 1 : 1; }
  virtualClockMs() { return PulseService.virtualMs(this.cfg?.startHour ?? 8, this.virtualMs); }
  get isRunning() { return this.running; }
  config() { return this.cfg; }
  hour() { return ((this.cfg?.startHour ?? 8) + this.virtualMs / 3_600_000) % 24; }

  // ------------------------------------------------------------------------------ lifecycle
  async start(input: Partial<SimConfig> = {}): Promise<SimStatus> {
    if (this.running) throw new HttpError(409, "The simulation is already running");
    const cfg = simConfigSchema.parse({ ...(this.cfg ?? {}), ...input });
    const fresh = !this.prepared || !this.cfg || cfg.seed !== this.cfg.seed || cfg.drivers !== this.cfg.drivers || cfg.riders !== this.cfg.riders;
    this.cfg = cfg;
    if (fresh) { await this.prepare(cfg); } else await this.goOnline();
    // Large fleets never hit the public routing server; "osrm" is for small visual demos.
    routing.offline = cfg.routing === "fast";
    this.d.dispatch.eta.offline = cfg.routing === "fast";
    this.lastTickAt = performance.now();
    this.baseTs = Date.now();
    this.running = true;
    this.d.perf?.start();
    if (this.pulse) {
      this.pulse.clock = () => this.virtualClockMs();
      if (fresh) this.pulse.reseed(cfg.requestsPerMin);
    }
    this.timer = setInterval(() => void this.tick(), this.tickMs);
    this.listeners.push(
      this.on(this.d.dispatch.events, "offer", (e: { driverId: string; offer: { offerId: string } }) => this.onOffer(e.driverId, e.offer.offerId)),
      this.on(this.d.rides.events, "terminal", (r: Ride) => this.onTerminal(r)),
      ...(this.pulse ? [this.on(this.pulse.events, "suggest", (e: { driverId: string; suggestion: RepositionDto }) => this.onSuggestion(e.driverId, e.suggestion))] : []),
    );
    return this.status();
  }

  private on(em: EventEmitter, ev: string, fn: (...a: any[]) => void) { // eslint-disable-line @typescript-eslint/no-explicit-any
    em.on(ev, fn);
    return () => { em.off(ev, fn); };
  }

  /** Pause: stop the clock and take idle drivers offline. Active trips stay in place and resume on start(). */
  async stop(): Promise<SimStatus> {
    if (!this.running) return this.status();
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.listeners.forEach((off) => off()); this.listeners = [];
    if (this.pulse) this.pulse.clock = () => Date.now();
    for (const d of this.drivers) if (!this.d.dispatch.isBusy(d.id)) this.d.loc.setOffline(d.id);
    await prisma.driver.updateMany({ where: { user: { sim: true }, status: "online" }, data: { status: "offline" } }).catch(() => {});
    this.d.perf?.stop();
    return this.status();
  }

  /** Stop and delete every simulated user, driver, ride and payment. */
  async reset(): Promise<SimStatus> {
    await this.stop();
    const simUsers = "SELECT id FROM User WHERE sim = 1";
    const simRides = `SELECT id FROM Ride WHERE riderId IN (${simUsers}) OR driverId IN (${simUsers})`;
    this.d.dispatch.purge(new Set(this.drivers.map((x) => x.id)), new Set(this.riders.flatMap((r) => (r.rideId ? [r.rideId] : []))));
    for (const d of this.drivers) { this.d.loc.setOffline(d.id); }
    const simRideRows = await prisma.ride.findMany({ where: { OR: [{ rider: { sim: true } }, { driver: { user: { sim: true } } }] }, select: { id: true } });
    this.d.dispatch.purge(new Set(), new Set(simRideRows.map((r) => r.id)));
    const stmts = [
      `DELETE FROM AuditLog WHERE entity = 'ride' AND entityId IN (${simRides})`,
      `DELETE FROM LedgerEntry WHERE rideId IN (${simRides}) OR userId IN (${simUsers})`,
      `DELETE FROM Payment WHERE rideId IN (${simRides})`,
      `DELETE FROM Rating WHERE rideId IN (${simRides})`,
      `DELETE FROM ChatMessage WHERE rideId IN (${simRides})`,
      `DELETE FROM ShareLink WHERE rideId IN (${simRides})`,
      `DELETE FROM SosEvent WHERE rideId IN (${simRides})`,
      `DELETE FROM Dispute WHERE rideId IN (${simRides})`,
      `DELETE FROM RideOffer WHERE rideId IN (${simRides}) OR driverId IN (${simUsers})`,
      `DELETE FROM Ride WHERE id IN (${simRides})`,
      `DELETE FROM Driver WHERE userId IN (${simUsers})`,
      `DELETE FROM TrustedContact WHERE userId IN (${simUsers})`,
      `DELETE FROM User WHERE sim = 1`,
    ];
    await prisma.$transaction(stmts.map((s) => prisma.$executeRawUnsafe(s)));
    this.drivers = []; this.riders = []; this.byDriver.clear(); this.byRider.clear();
    this.prepared = false; this.virtualMs = 0; this.tickDurations = [];
    this.counters = { requested: 0, completed: 0, cancelled: 0, noDrivers: 0, declined: 0, ignored: 0, errors: 0 };
    routing.offline = false; this.d.dispatch.eta.offline = false;
    return this.status();
  }

  setSpeed(speed: number) {
    const v = clamp(speed, 1, 50);
    if (this.cfg) this.cfg = { ...this.cfg, speed: v };
    return this.status();
  }

  // ------------------------------------------------------------------------------ entities
  private async prepare(cfg: SimConfig) {
    this.rng = new Rng(cfg.seed);
    this.virtualMs = 0; this.counters = { requested: 0, completed: 0, cancelled: 0, noDrivers: 0, declined: 0, ignored: 0, errors: 0 };
    const existing = await prisma.user.findMany({ where: { sim: true }, include: { driver: true }, orderBy: { createdAt: "asc" } });
    const eDrivers = existing.filter((u) => u.role === "driver" && u.driver), eRiders = existing.filter((u) => u.role === "passenger");

    // Top up to the requested sizes (existing entities are reused so restarts are cheap).
    const needD = cfg.drivers - eDrivers.length, needR = cfg.riders - eRiders.length;
    const mk = new Rng(cfg.seed ^ 0x9e3779b9);
    if (needD > 0) {
      const base = eDrivers.length;
      const users = Array.from({ length: needD }, (_, i) => ({ id: randomUUID(), role: "driver", name: `SimDriver ${String(base + i + 1).padStart(3, "0")}`, phone: `+9177${String(base + i + 1).padStart(7, "0")}`, sim: true, rating: Math.round((3.8 + mk.next() * 1.2) * 10) / 10 }));
      await prisma.user.createMany({ data: users });
      await prisma.driver.createMany({
        data: users.map((u, i) => ({
          userId: u.id, vehicleType: FLEET_MIX[mk.weighted(FLEET_MIX.map((v) => v[1]))]![0], plate: `SIM-${String(base + i + 1).padStart(4, "0")}`,
          approved: true, approvalStatus: "approved", status: "offline", acceptanceRate: Math.round((0.7 + mk.next() * 0.28) * 100) / 100, cancelRate: Math.round(mk.next() * 0.06 * 100) / 100,
        })),
      });
    }
    if (needR > 0) {
      const base = eRiders.length;
      await prisma.user.createMany({ data: Array.from({ length: needR }, (_, i) => ({ id: randomUUID(), role: "passenger", name: `SimRider ${String(base + i + 1).padStart(3, "0")}`, phone: `+9178${String(base + i + 1).padStart(7, "0")}`, sim: true, walletBalance: 100_000 })) });
    }
    const users = await prisma.user.findMany({ where: { sim: true }, include: { driver: true }, orderBy: { createdAt: "asc" } });
    const dRows = users.filter((u) => u.role === "driver" && u.driver).slice(0, cfg.drivers);
    const rRows = users.filter((u) => u.role === "passenger").slice(0, cfg.riders);

    this.drivers = dRows.map((u) => {
      const vt = u.driver!.vehicleType as VehicleType;
      const pos = sampleDriverStart(this.rng, cfg.startHour);
      return { id: u.id, vt, speedKmh: BASE_SPEED_KMH[vt] * this.rng.float(0.85, 1.15), pos, heading: this.rng.float(0, 360), speed: 0, state: "idle" as DState, lenKm: 0, travelled: 0, factor: ROAD_FACTOR, cancelAtFrac: null, boardUntil: 0, busy: false };
    });
    this.riders = rRows.map((u) => ({ id: u.id, cooldownUntil: this.rng.int(0, 60_000), cancelAt: null, creating: false }));
    this.byDriver = new Map(this.drivers.map((x) => [x.id, x])); this.byRider = new Map(this.riders.map((x) => [x.id, x]));
    this.prepared = true;
    await this.goOnline();
  }

  private async goOnline() {
    const ts = Date.now();
    for (const d of this.drivers) {
      this.d.loc.noPersist.add(d.id);
      this.d.loc.setOnline(d.id, d.vt);
      this.d.loc.update(d.id, { lat: d.pos.lat, lng: d.pos.lng, heading: d.heading, speed: d.speed }, ts);
    }
    await prisma.driver.updateMany({ where: { userId: { in: this.drivers.map((d) => d.id) }, status: { not: "on_trip" } }, data: { status: "online", idleSince: new Date() } });
  }

  // ------------------------------------------------------------------------------ the clock
  private async tick() {
    if (this.ticking || !this.running || !this.cfg) return; // never overlap ticks
    this.ticking = true;
    const t0 = performance.now();
    try {
      const realDt = clamp(t0 - this.lastTickAt, 1, this.tickMs * 3);
      this.lastTickAt = t0;
      const dtV = realDt * this.cfg.speed;
      this.virtualMs += dtV;
      const simTs = this.baseTs + this.virtualMs;

      void this.pulse?.step().catch((e) => this.fail("pulse", e));
      this.generateRequests(dtV);
      this.riderCancels();
      for (const d of this.drivers) this.stepDriver(d, dtV, simTs);
    } catch (e) { this.fail("tick", e); }
    finally {
      const ms = performance.now() - t0;
      this.tickDurations.push(ms); if (this.tickDurations.length > 600) this.tickDurations.shift();
      this.d.perf?.recordTick(ms);
      this.ticking = false;
    }
  }

  // ------------------------------------------------------------------------------ riders
  private generateRequests(dtV: number) {
    const cfg = this.cfg!;
    const perMin = cfg.requestsPerMin * intensity(this.hour());
    const n = this.rng.poisson((perMin * dtV) / 60_000);
    for (let i = 0; i < n && this.inflight < 40; i++) {
      let r: SimRider | undefined;
      for (let tries = 0; tries < 10 && !r; tries++) {
        const c = this.riders[this.rng.int(0, this.riders.length - 1)];
        if (c && !c.rideId && !c.creating && c.cooldownUntil <= this.virtualMs) r = c;
      }
      if (r) void this.createRide(r);
    }
  }

  private async createRide(r: SimRider) {
    const hour = this.hour(), rng = this.rng;
    const p = samplePickup(rng, hour), dr = sampleDrop(rng, p.at);
    const vehicleType = sampleVehicle(rng), paymentMethod = samplePayment(rng);
    const cancelAt = rng.chance(this.cfg!.riderCancelRate) ? this.virtualMs + rng.int(20_000, 240_000) : null;
    r.creating = true; this.inflight++;
    try {
      const { ride } = await this.d.rides.create(r.id, {
        pickup: { lat: p.at.lat, lng: p.at.lng, address: p.name }, drop: { lat: dr.at.lat, lng: dr.at.lng, address: dr.name },
        vehicleType, paymentMethod, idempotencyKey: randomUUID(),
      });
      r.rideId = ride.id; r.cancelAt = cancelAt; this.counters.requested++;
    } catch (e) {
      r.cooldownUntil = this.virtualMs + 30_000;
      if (!(e instanceof HttpError)) this.fail("create ride", e); // e.g. "already have an active ride" is expected noise
    } finally { r.creating = false; this.inflight--; }
  }

  private riderCancels() {
    for (const r of this.riders) {
      if (!r.rideId || r.cancelAt == null || r.cancelAt > this.virtualMs) continue;
      const id = r.rideId; r.cancelAt = null;
      this.d.rides.cancelByRider(id, r.id, "sim").catch(() => { /* already in progress / finished */ });
    }
  }

  // ------------------------------------------------------------------------------ drivers
  private onOffer(driverId: string, offerId: string) {
    const d = this.byDriver.get(driverId);
    if (!d || !this.running) return;
    const cfg = this.cfg!, rng = this.rng;
    if (rng.chance(cfg.ignoreRate)) { this.counters.ignored++; return; }   // never answers: the offer times out
    const accept = !rng.chance(cfg.declineRate);
    if (!accept) this.counters.declined++;
    const delay = clamp((rng.int(2000, 8000)) / cfg.speed, 100, 4000);
    const cancelFrac = accept && rng.chance(cfg.driverCancelRate) ? rng.float(0.2, 0.8) : null;
    this.later(delay, async () => {
      try {
        const ride = await this.d.dispatch.respond(offerId, driverId, accept);
        if (!accept || !ride) return;
        d.state = "pickup"; d.rideId = ride.id; d.riderId = ride.riderId; d.cancelAtFrac = cancelFrac; d.path = undefined; d.busy = true;
        await this.route(d, { lat: ride.pickupLat, lng: ride.pickupLng });
        d.busy = false;
      } catch (e) { d.busy = false; if (!(e instanceof HttpError)) this.fail("respond", e); }   // 410/409: offer expired or rider cancelled
    });
  }

  /** Virtual drivers follow Pulse suggestions most of the time (like real drivers who see a good bonus). */
  private onSuggestion(driverId: string, s: RepositionDto) {
    const d = this.byDriver.get(driverId);
    if (!d || !this.running || !this.pulse) return;
    const accept = this.rng.chance(0.85), delay = clamp(this.rng.int(2000, 8000) / this.cfg!.speed, 100, 3000);
    this.later(delay, async () => {
      const ok = await this.pulse!.respond(driverId, s.id, accept);
      if (!ok || d.state !== "idle" || d.busy || this.d.dispatch.isBusy(d.id)) return;
      d.state = "reposition"; d.path = undefined; d.rideId = undefined;
      await this.route(d, s.to);
    });
  }

  private later(ms: number, fn: () => Promise<void>) {
    const t = setTimeout(() => { this.timers.delete(t); void fn(); }, ms);
    t.unref?.(); this.timers.add(t);
  }

  /** Plan the driver's path to `to`: straight line × road factor (fast) or a real OSRM route (small demos). */
  private async route(d: SimDriver, to: LatLng) {
    let path: LatLng[] = [d.pos, to], factor = ROAD_FACTOR;
    if (this.cfg!.routing === "osrm") {
      await this.acquireRoute();
      try { const r = await getRoute(d.pos, to); if (r.source === "osrm") { path = r.geometry; factor = 1; } } finally { this.releaseRoute(); }
    }
    d.path = path; d.lenKm = pathLengthKm(path); d.travelled = 0; d.factor = factor; d.dest = to;
  }
  private acquireRoute() { return new Promise<void>((res) => { if (this.routeActive < 3) { this.routeActive++; res(); } else this.routeQueue.push(() => { this.routeActive++; res(); }); }); }
  private releaseRoute() { this.routeActive--; this.routeQueue.shift()?.(); }

  private stepDriver(d: SimDriver, dtV: number, simTs: number) {
    if (d.state === "pickup" || d.state === "trip" || d.state === "reposition") {
      if (d.path && !d.busy) {
        d.travelled += ((d.speedKmh * dtV) / 3_600_000) / d.factor;
        const prog = d.lenKm > 0 ? d.travelled / d.lenKm : 1;
        const p = pointAlong(d.path, Math.min(d.travelled, d.lenKm));
        d.pos = p.pos; d.heading = p.heading; d.speed = (d.speedKmh / 3.6);
        if (d.state === "pickup" && d.cancelAtFrac != null && prog >= d.cancelAtFrac) { d.cancelAtFrac = null; this.driverCancel(d); }
        else if (prog >= 1) { if (d.state === "pickup") this.arrive(d); else if (d.state === "trip") this.complete(d); else { d.state = "idle"; d.path = undefined; d.speed = 0; } }
      }
    } else {
      d.speed = 0;
      if (d.state === "boarding" && !d.busy && this.virtualMs >= d.boardUntil) this.startTrip(d);
    }
    this.d.loc.update(d.id, { lat: d.pos.lat, lng: d.pos.lng, heading: d.heading, speed: Math.min(d.speed, 60) }, simTs);
  }

  private arrive(d: SimDriver) {
    d.busy = true; d.speed = 0;
    d.boardUntil = this.virtualMs + this.rng.int(8_000, 25_000);
    this.d.rides.markArrived(d.rideId!, d.id)
      .then(() => { d.state = "boarding"; })
      .catch((e) => this.driverLost(d, e))
      .finally(() => { d.busy = false; });
  }

  private startTrip(d: SimDriver) {
    d.busy = true;
    void (async () => {
      try {
        const row = await prisma.ride.findUnique({ where: { id: d.rideId! }, select: { otp: true, dropLat: true, dropLng: true } });
        if (!row?.otp) throw new HttpError(404, "ride gone");
        await this.d.rides.startTrip(d.rideId!, d.id, row.otp);
        d.state = "trip"; d.path = undefined;
        await this.route(d, { lat: row.dropLat, lng: row.dropLng });
      } catch (e) { this.driverLost(d, e); } finally { d.busy = false; }
    })();
  }

  private complete(d: SimDriver) {
    d.busy = true;
    const rideId = d.rideId!;
    this.d.rides.completeTrip(rideId, d.id, this.d.dispatch.meterKm(d.id), this.d.dispatch.traceOf(d.id), new Date())
      .then(() => this.freeDriver(d))
      .catch((e) => this.driverLost(d, e))
      .finally(() => { d.busy = false; });
  }

  private driverCancel(d: SimDriver) {
    d.busy = true;
    this.d.rides.cancelByDriver(d.rideId!, d.id, "sim")
      .then(() => this.freeDriver(d))
      .catch((e) => this.driverLost(d, e))
      .finally(() => { d.busy = false; });
  }

  private freeDriver(d: SimDriver) { d.state = "idle"; d.rideId = undefined; d.riderId = undefined; d.path = undefined; d.cancelAtFrac = null; d.speed = 0; }
  /** The ride changed under us (rider cancelled, etc.): go back to idle where we are. */
  private driverLost(d: SimDriver, e: unknown) {
    this.freeDriver(d);
    if (!(e instanceof HttpError) && !(e instanceof TransitionError)) this.fail("driver step", e);
  }

  private onTerminal(r: Ride) {
    const rider = this.byRider.get(r.riderId);
    if (rider && rider.rideId === r.id) {
      rider.rideId = undefined; rider.cancelAt = null;
      rider.cooldownUntil = this.virtualMs + this.rng.int(30_000, 300_000);
      if (r.status === "completed") this.counters.completed++;
      else if (r.status === "no_drivers") this.counters.noDrivers++;
      else this.counters.cancelled++;
    }
    const d = r.driverId ? this.byDriver.get(r.driverId) : undefined;
    if (d && d.rideId === r.id && !d.busy) this.freeDriver(d);
  }

  private fail(where: string, e: unknown) {
    this.counters.errors++;
    if (this.loggedErrors++ < 5) console.error(`[sim] ${where}:`, e instanceof Error ? e.message : e);
  }

  // ------------------------------------------------------------------------------ reporting
  status(): SimStatus {
    const by: Record<FleetState, number> = { idle: 0, offered: 0, pickup: 0, trip: 0, reposition: 0 };
    if (this.running || this.prepared) for (const d of this.drivers) if (this.d.loc.isOnline(d.id)) by[this.d.dispatch.driverState(d.id)]++;
    const sorted = [...this.tickDurations].sort((a, b) => a - b);
    const q = (p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]! : 0);
    return {
      running: this.running, paused: this.prepared && !this.running, config: this.cfg, virtualHour: this.cfg ? this.hour() : 0, virtualElapsedMin: Math.round(this.virtualMs / 60_000),
      drivers: { ...by, total: this.drivers.length }, riders: { total: this.riders.length, active: this.riders.filter((r) => r.rideId).length },
      counters: { ...this.counters },
      tick: { lastMs: Math.round(sorted.length ? this.tickDurations[this.tickDurations.length - 1]! : 0), p50: Math.round(q(0.5)), p95: Math.round(q(0.95)), max: Math.round(sorted[sorted.length - 1] ?? 0), intervalMs: this.tickMs },
    };
  }

  simIds() { return { drivers: this.drivers.map((d) => d.id), riders: this.riders.map((r) => r.id) }; }
}
export { FLEET_STATES, haversineKm };
