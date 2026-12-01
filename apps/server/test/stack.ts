import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { io as ioc, type Socket } from "socket.io-client";
import { destinationPoint, type OfferDto, type RideDto } from "@raaha/shared";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { DispatchService } from "../src/dispatch";
import { DisputeService } from "../src/disputes";
import { FleetHub } from "../src/fleet";
import { KpiService } from "../src/metrics";
import { PerfMonitor } from "../src/perf";
import { SimEngine } from "../src/sim/engine";
import { CompareService } from "../src/pulse/compareService";
import { PulseService } from "../src/pulse/service";
import { CommutePassService } from "../src/commute/service";
import { CommuteScheduler } from "../src/commute/scheduler";
import { LocationService } from "../src/location";
import { PaymentService } from "../src/payments";
import { RideService } from "../src/rides";
import { SafetyService } from "../src/safety";
import { attachSockets, createSocketServer } from "../src/socket";

export const P = { lat: 12.9759, lng: 77.6055, address: "MG Road" };
export const D = { lat: 12.9352, lng: 77.6245, address: "Koramangala" };
export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function until(fn: () => boolean | Promise<boolean>, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await wait(15); }
  throw new Error("timed out waiting for condition");
}

export interface Actor { token: string; id: string; sock: Socket; offers: OfferDto[]; statuses: string[]; events: Record<string, unknown[]> }

/** Full app + sockets on an ephemeral port, with all Phase 5 services wired. */
export async function startStack() {
  const http: HttpServer = createServer();
  const io = createSocketServer(http);
  const loc = new LocationService(io);
  const rides = new RideService(io, loc);
  const payments = new PaymentService();
  rides.payments = payments;
  const safety = new SafetyService(io, loc);
  const dispatch = new DispatchService(rides, loc, io, { offerMs: 4000, searchTimeoutMs: 8000, batchMs: 20, escalateAfterMs: 60_000 });
  dispatch.start();
  const pulse = new PulseService({ loc, dispatch, rides, payments, io });
  rides.pulse = pulse;
  pulse.start();
  const compare = new CompareService(io);
  // The pass clock is controllable so every day / window rule can be tested without waiting for real mornings.
  const clock = { now: new Date("2026-12-07T02:30:00Z") }; // Monday 08:00 IST
  const commute = new CommutePassService({ rides, payments, io, loc, now: () => clock.now });
  const commuteScheduler = new CommuteScheduler({ service: commute, rides, dispatch, loc, io, now: () => clock.now });
  commuteScheduler.start(3_600_000); // timer effectively off: tests call tick() themselves
  pulse.demandHints = () => commuteScheduler.upcomingPickups().map((u) => ({ ...u.pickup, count: 1 }));
  const hub = new FleetHub(io, loc, (id) => (pulse.isRepositioning(id) && !dispatch.isBusy(id) ? "reposition" : dispatch.driverState(id)), 100);
  hub.start();
  const kpis = new KpiService(loc, dispatch, 0);
  const disputes = new DisputeService(payments, io);
  const sim = new SimEngine({ loc, rides, dispatch, tickMs: 100 });
  const perf = new PerfMonitor(() => ({ drivers: loc.index.size, activeRides: dispatch.searchingCount() }), 200);
  sim.attachPerf(perf);
  sim.attachPulse(pulse);
  const app = createApp(loc, rides, dispatch, { payments, safety, sim, kpis, disputes, perf, io, pulse, compare, commute });
  http.on("request", app);
  attachSockets(io, loc, safety, hub);
  await new Promise<void>((r) => http.listen(0, r));
  const url = `http://localhost:${(http.address() as AddressInfo).port}`;
  const sockets: Socket[] = [];
  let n = 0;
  // Phone numbers must be unique per stack: logging in with an existing number silently reuses that account,
  // which would leak wallets, rides and ratings between test files that share one database.
  const salt = String(Date.now()).slice(-6);
  const phone = (kind: 6 | 7 | 8) => `+91${kind}${salt}${String(++n).padStart(3, "0")}`;

  const auth = (a: { token: string }) => ({ Authorization: `Bearer ${a.token}` });
  async function login(identifier: string, extra: object = {}, watch: string[] = []): Promise<Actor> {
    const { body: o } = await request(app).post("/auth/otp").send({ identifier });
    const { body } = await request(app).post("/auth/verify").send({ identifier, otp: o.devOtp, ...extra });
    const sock = ioc(url, { auth: { token: body.token }, transports: ["websocket"] });
    sockets.push(sock);
    const a: Actor = { token: body.token, id: body.user.id, sock, offers: [], statuses: [], events: {} };
    sock.on("ride:offer", (x: OfferDto) => a.offers.push(x));
    sock.on("ride:status", (r: RideDto) => a.statuses.push(r.status));
    for (const ev of watch) { a.events[ev] = []; sock.on(ev, (p) => a.events[ev]!.push(p)); }
    await new Promise((r) => sock.on("hello", r));
    return a;
  }
  const mkRider = (watch: string[] = []) => login(phone(6), { role: "passenger", name: `Rider ${n}` }, watch);
  async function mkDriver(vehicleType = "mini", offsetKm = 0.4, watch: string[] = []) {
    const a = await login(phone(7), { role: "driver", name: `Driver ${n}`, vehicleType, plate: `KA05PP${1000 + n}` }, watch);
    await prisma.driver.update({ where: { userId: a.id }, data: { approved: true } });
    await request(app).post("/driver/status").set(auth(a)).send({ online: true });
    const pos = destinationPoint(P, 0, offsetKm);
    a.sock.emit("driver:location", { lat: pos.lat, lng: pos.lng, heading: 180, speed: 8 });
    await until(() => loc.index.get(a.id) !== undefined);
    return a;
  }
  async function mkAdmin(watch: string[] = []) {
    const p = phone(8);
    await prisma.user.create({ data: { role: "admin", name: "Ops", phone: p } });
    return login(p, {}, watch);
  }
  const book = (r: Actor, key: string, extra: object = {}) =>
    request(app).post("/rides").set(auth(r)).send({ pickup: P, drop: D, vehicleType: "mini", paymentMethod: "cash", idempotencyKey: key, ...extra });

  /** Book → offer → accept → (optionally stop here) … → arrived → OTP → drive → end. */
  async function rideUntil(rider: Actor, driver: Actor, key: string, stage: "accepted" | "in_progress" | "completed", extra: object = {}) {
    // Isolation: drivers left online by earlier tests must not be picked for this ride.
    for (const d of loc.index.all()) if (d.id !== driver.id && !dispatch.isBusy(d.id)) loc.setOffline(d.id);
    if (!loc.isOnline(driver.id)) { // the chosen driver must be online (an earlier test may have isolated them)
      await request(app).post("/driver/status").set(auth(driver)).send({ online: true });
    }
    if (!dispatch.isBusy(driver.id)) {
      const home = destinationPoint(P, 0, 0.4);
      driver.sock.emit("driver:location", { lat: home.lat, lng: home.lng, heading: 180, speed: 8 });
      await until(() => { const p = loc.index.get(driver.id); return !!p && Math.abs(p.lat - home.lat) < 1e-6; });
    }
    const seen = driver.offers.length;
    const b = await book(rider, key, extra);
    if (b.status !== 201) throw new Error(`booking failed: ${b.status} ${JSON.stringify(b.body)}`);
    const rideId = b.body.ride.id as string;
    await until(() => driver.offers.length > seen);
    const acc = await request(app).post(`/driver/offers/${driver.offers[seen]!.offerId}/accept`).set(auth(driver));
    if (acc.status !== 200) throw new Error(`accept failed ${acc.status}`);
    if (stage === "accepted") return rideId;
    const otp = (await request(app).get("/rides/active").set(auth(rider))).body.ride.otp as string;
    await request(app).post(`/driver/rides/${rideId}/arrived`).set(auth(driver));
    await request(app).post(`/driver/rides/${rideId}/start`).set(auth(driver)).send({ otp });
    for (let i = 1; i <= 6; i++) { const p = destinationPoint(P, 90, i * 0.15); driver.sock.emit("driver:location", { lat: p.lat, lng: p.lng, speed: 9 }); await wait(10); }
    if (stage === "in_progress") return rideId;
    const end = await request(app).post(`/driver/rides/${rideId}/end`).set(auth(driver));
    if (end.status !== 200) throw new Error(`end failed ${end.status} ${JSON.stringify(end.body)}`);
    return rideId;
  }

  return {
    app, io, loc, rides, dispatch, payments, safety, hub, sim, kpis, perf, pulse, compare, commute, commuteScheduler, clock, url, auth, login, mkRider, mkDriver, mkAdmin, book, rideUntil,
    async close() { commuteScheduler.stop(); pulse.stop(); await sim.stop(); hub.stop(); dispatch.stop(); sockets.forEach((s) => s.close()); http.close(); },
  };
}
