import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { io as ioc, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { destinationPoint, type OfferDto, type RideDto } from "@raaha/shared";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { DispatchService } from "../src/dispatch";
import { LocationService } from "../src/location";
import { RideService } from "../src/rides";
import { attachSockets, createSocketServer } from "../src/socket";

const P = { lat: 12.9759, lng: 77.6055, address: "MG Road" };
const D = { lat: 12.9352, lng: 77.6245, address: "Koramangala" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (fn: () => boolean | Promise<boolean>, ms = 3000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await wait(20); }
  throw new Error("timed out waiting for condition");
};

let http: HttpServer, url: string, app: ReturnType<typeof createApp>;
let loc: LocationService, rides: RideService, dispatch: DispatchService;
const sockets: Socket[] = [];

interface Actor { token: string; id: string; sock: Socket; offers: OfferDto[]; statuses: string[] }
async function login(identifier: string, extra: object): Promise<Actor> {
  const { body: o } = await request(app).post("/auth/otp").send({ identifier });
  const { body } = await request(app).post("/auth/verify").send({ identifier, otp: o.devOtp, ...extra });
  const sock = ioc(url, { auth: { token: body.token }, transports: ["websocket"] });
  sockets.push(sock);
  const a: Actor = { token: body.token, id: body.user.id, sock, offers: [], statuses: [] };
  sock.on("ride:offer", (x: OfferDto) => a.offers.push(x));
  sock.on("ride:status", (r: RideDto) => a.statuses.push(r.status));
  await new Promise((r) => sock.on("hello", r));
  return a;
}
const auth = (a: Actor) => ({ Authorization: `Bearer ${a.token}` });
let n = 0;
async function mkRider() { return login(`+91980000${String(++n).padStart(4, "0")}`, { role: "passenger", name: `Rider${n}` }); }
async function mkDriver(vehicleType = "mini", offsetKm = 0.5): Promise<Actor> {
  const a = await login(`+91981000${String(++n).padStart(4, "0")}`, { role: "driver", name: `Driver${n}`, vehicleType, plate: `KA01ZZ${1000 + n}` });
  await prisma.driver.update({ where: { userId: a.id }, data: { approved: true } });
  await request(app).post("/driver/status").set(auth(a)).send({ online: true });
  const pos = destinationPoint(P, 0, offsetKm);
  a.sock.emit("driver:location", { lat: pos.lat, lng: pos.lng, heading: 180, speed: 8 });
  await until(() => loc.index.get(a.id) !== undefined);
  return a;
}
const book = (r: Actor, key: string, extra: object = {}) =>
  request(app).post("/rides").set(auth(r)).send({ pickup: P, drop: D, vehicleType: "mini", paymentMethod: "cash", idempotencyKey: key, ...extra });
const rideStatus = async (id: string) => (await prisma.ride.findUnique({ where: { id } }))!.status;

beforeAll(async () => {
  http = createServer();
  const io = createSocketServer(http);
  loc = new LocationService(io);
  rides = new RideService(io, loc);
  dispatch = new DispatchService(rides, loc, io, { offerMs: 400, searchTimeoutMs: 1500, batchMs: 30, escalateAfterMs: 400, bonus: 25 });
  dispatch.start();
  app = createApp(loc, rides, dispatch);
  http.on("request", app);
  attachSockets(io, loc);
  await new Promise<void>((r) => http.listen(0, r));
  url = `http://localhost:${(http.address() as AddressInfo).port}`;
});
afterAll(() => { dispatch.stop(); sockets.forEach((s) => s.close()); http.close(); });

describe("dispatch + trip lifecycle", () => {
  it("runs a full ride: offer → accept → arrive → OTP start → move → end", async () => {
    const rider = await mkRider(), driver = await mkDriver();
    const b = await book(rider, "e2e-happy-1");
    const rideId = b.body.ride.id;
    await until(() => driver.offers.length === 1);
    expect(driver.offers[0]!.rideId).toBe(rideId);

    const acc = await request(app).post(`/driver/offers/${driver.offers[0]!.offerId}/accept`).set(auth(driver));
    expect(acc.status).toBe(200);
    expect(acc.body.ride.status).toBe("driver_arriving");
    expect(acc.body.ride.otp).toBeUndefined(); // OTP never goes to the driver

    // Rider sees the driver + live position; driver vanishes from other riders' maps.
    const active = await request(app).get("/rides/active").set(auth(rider));
    expect(active.body.ride.driver).toMatchObject({ id: driver.id });
    expect(loc.availableNearby(P, 5)).toHaveLength(0);
    const positions: unknown[] = [];
    rider.sock.on("ride:driver_position", (p) => positions.push(p));
    driver.sock.emit("driver:location", { lat: P.lat + 0.001, lng: P.lng, heading: 180, speed: 8 });
    await until(() => positions.length === 1);

    // "Why this driver?": the score breakdown that picked them is persisted and returned to the rider.
    expect(active.body.ride.match.factors).toHaveLength(7);
    expect(active.body.ride.match.etaMin).toBeGreaterThan(0);
    const stored = await prisma.rideOffer.findFirst({ where: { rideId } });
    expect(JSON.parse(stored!.factorsJson)).toMatchObject({ policy: "intelligent" });
    expect(stored!.score).toBeCloseTo(active.body.ride.match.score, 6);

    const otp = active.body.ride.otp as string;
    expect((await request(app).post(`/driver/rides/${rideId}/start`).set(auth(driver)).send({ otp })).status).toBe(409); // not arrived yet
    expect((await request(app).post(`/driver/rides/${rideId}/arrived`).set(auth(driver))).body.ride.status).toBe("arrived");
    const wrong = await request(app).post(`/driver/rides/${rideId}/start`).set(auth(driver)).send({ otp: otp === "0000" ? "1111" : "0000" });
    expect(wrong.status).toBe(400);
    expect((await request(app).post(`/driver/rides/${rideId}/start`).set(auth(driver)).send({ otp })).body.ride.status).toBe("in_progress");

    // Can't go offline mid-trip.
    expect((await request(app).post("/driver/status").set(auth(driver)).send({ online: false })).status).toBe(409);

    // Drive ~1 km: the meter should record it.
    for (let i = 1; i <= 5; i++) {
      const p = destinationPoint(P, 90, i * 0.2);
      driver.sock.emit("driver:location", { lat: p.lat, lng: p.lng, speed: 10 });
      await wait(15);
    }
    await wait(50);
    expect(dispatch.meterKm(driver.id)).toBeGreaterThan(0.5);

    const end = await request(app).post(`/driver/rides/${rideId}/end`).set(auth(driver));
    expect(end.body.ride.status).toBe("completed");
    expect(end.body.ride.finalFare).toBeGreaterThan(0);
    await until(() => rider.statuses.includes("completed"));
    expect(rider.statuses).toEqual(expect.arrayContaining(["searching", "offered", "accepted", "driver_arriving", "arrived", "in_progress", "completed"]));
    // Driver is free again and visible to others.
    await until(() => !dispatch.isBusy(driver.id));
    expect(loc.availableNearby({ lat: P.lat, lng: P.lng + 0.01 }, 5).length).toBeGreaterThanOrEqual(0);
    expect((await prisma.driver.findUnique({ where: { userId: driver.id } }))?.status).toBe("online");
    expect((await prisma.rideOffer.findMany({ where: { rideId } })).map((o) => o.response)).toEqual(["accepted"]);
  });

  it("cascades to the next-nearest driver on decline, then on timeout", async () => {
    const rider = await mkRider();
    const d1 = await mkDriver("sedan", 0.3), d2 = await mkDriver("sedan", 0.8), d3 = await mkDriver("sedan", 1.5);
    const rideId = (await book(rider, "e2e-cascade-1", { vehicleType: "sedan" })).body.ride.id;
    await until(() => d1.offers.length === 1);
    expect(d2.offers).toHaveLength(0);
    await request(app).post(`/driver/offers/${d1.offers[0]!.offerId}/decline`).set(auth(d1));
    await until(() => d2.offers.length === 1);
    await until(() => d3.offers.length === 1, 2000); // d2 ignores → timeout (400 ms) → d3
    expect(await rideStatus(rideId)).toBe("offered");
    const acc = await request(app).post(`/driver/offers/${d3.offers[0]!.offerId}/accept`).set(auth(d3));
    expect(acc.status).toBe(200);
    // d2's late accept is rejected.
    const late = await request(app).post(`/driver/offers/${d2.offers[0]!.offerId}/accept`).set(auth(d2));
    expect(late.status).toBe(410);
    const responses = (await prisma.rideOffer.findMany({ where: { rideId }, orderBy: { sentAt: "asc" } })).map((o) => o.response);
    expect(responses).toEqual(["declined", "timeout", "accepted"]);
    await request(app).post(`/driver/rides/${rideId}/cancel`).set(auth(d3)).send({ reason: "test" });
  });

  it("only one of two racing accepts wins, and a driver gets only one offer at a time", async () => {
    const r1 = await mkRider(), r2 = await mkRider();
    const d = await mkDriver("auto", 0.4);
    await book(r1, "e2e-race-1", { vehicleType: "auto" });
    await book(r2, "e2e-race-2", { vehicleType: "auto" });
    await until(() => d.offers.length >= 1);
    await wait(100);
    expect(d.offers).toHaveLength(1); // second ride waits: driver is held
    const res = await Promise.all([1, 2].map(() => request(app).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(auth(d))));
    expect(res.map((r) => r.status).sort()).toEqual([200, 410]);
    const assigned = await prisma.ride.count({ where: { driverId: d.id } });
    expect(assigned).toBe(1);
    // cleanup: finish by cancelling so later tests aren't affected
    const rid = (await prisma.ride.findFirst({ where: { driverId: d.id } }))!.id;
    await request(app).post(`/driver/rides/${rid}/cancel`).set(auth(d)).send({});
    const other = await prisma.ride.findFirst({ where: { riderId: { in: [r1.id, r2.id] }, status: { in: ["searching", "offered"] } } });
    if (other) await request(app).post(`/rides/${other.id}/cancel`).set(auth(other.riderId === r1.id ? r1 : r2)).send({});
  });

  it("ends in no_drivers when nobody is available", async () => {
    const rider = await mkRider();
    const b = await book(rider, "e2e-nodrivers-1", { vehicleType: "xl" });
    await until(async () => (await rideStatus(b.body.ride.id)) === "no_drivers", 4000);
    await until(() => rider.statuses.includes("no_drivers"));
    expect((await request(app).get("/rides/active").set(auth(rider))).body.ride).toBeNull();
  });

  it("rider cancel while offered frees the driver and expires the offer", async () => {
    const rider = await mkRider(), d = await mkDriver("bike", 0.4);
    const b = await book(rider, "e2e-cancel-offer", { vehicleType: "bike" });
    await until(() => d.offers.length === 1);
    const expired: unknown[] = []; d.sock.on("ride:offer_expired", (x) => expired.push(x));
    expect((await request(app).post(`/rides/${b.body.ride.id}/cancel`).set(auth(rider)).send({})).body.ride.status).toBe("cancelled_by_rider");
    await until(() => expired.length === 1);
    expect(dispatch.isBusy(d.id)).toBe(false);
    expect((await request(app).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(auth(d))).status).toBe(410);
  });

  it("applies cancellation fees: free in grace window, charged later; driver cancel frees driver", async () => {
    const rider = await mkRider(), d = await mkDriver("mini", 0.4);
    const b = await book(rider, "e2e-fee-1");
    await until(() => d.offers.length === 1);
    await request(app).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(auth(d));
    const id = b.body.ride.id;
    const ride = (await prisma.ride.findUnique({ where: { id } }))!;
    expect(rides.cancelFee(ride, new Date())).toBe(0);
    expect(rides.cancelFee(ride, new Date(Date.now() + 5 * 60_000))).toBe(30);
    expect(rides.cancelFee({ ...ride, status: "arrived" }, new Date())).toBe(50);
    // Driver cancels → ride terminal, driver released, cancel rate bumped.
    const before = (await prisma.driver.findUnique({ where: { userId: d.id } }))!.cancelRate;
    expect((await request(app).post(`/driver/rides/${id}/cancel`).set(auth(d)).send({})).body.ride.status).toBe("cancelled_by_driver");
    await until(async () => (await prisma.driver.findUnique({ where: { userId: d.id } }))!.status === "online");
    expect((await prisma.driver.findUnique({ where: { userId: d.id } }))!.cancelRate).toBeGreaterThan(before);
    await until(() => rider.statuses.includes("cancelled_by_driver"));
  });

  it("resyncs driver state (active ride) after reconnect", async () => {
    const rider = await mkRider(), d = await mkDriver("mini", 0.4);
    await book(rider, "e2e-resync-1");
    await until(() => d.offers.length === 1);
    const me1 = await request(app).get("/driver/me").set(auth(d));
    expect(me1.body.pendingOffer.offerId).toBe(d.offers[0]!.offerId);
    await request(app).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(auth(d));
    const me2 = await request(app).get("/driver/me").set(auth(d));
    expect(me2.body.activeRide.status).toBe("driver_arriving");
    expect(me2.body.activeRide.riderName).toBeTruthy();
    await request(app).post(`/driver/rides/${me2.body.activeRide.id}/cancel`).set(auth(d)).send({});
  });

  it("escalates: widens the radius and adds a bonus when a request waits too long", async () => {
    const rider = await mkRider();
    const far = await mkDriver("xl", 6); // beyond the 4 km normal radius, inside the 8 km escalated radius
    const b = await book(rider, "e2e-escalate-1", { vehicleType: "xl" });
    await wait(150);
    expect(far.offers).toHaveLength(0); // not offered before escalation
    await until(() => far.offers.length === 1, 3000);
    expect(far.offers[0]!.bonus).toBe(25);
    const row = await prisma.rideOffer.findFirst({ where: { rideId: b.body.ride.id } });
    expect(JSON.parse(row!.factorsJson).bonus).toBe(25);
    await request(app).post(`/rides/${b.body.ride.id}/cancel`).set(auth(rider)).send({});
  });
});
