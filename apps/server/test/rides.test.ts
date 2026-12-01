import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { LocationService } from "../src/location";
import { RideService } from "../src/rides";
import { TRANSITIONS, assertTransition, canTransition, isTerminal } from "../src/rideState";
import { RIDE_STATUSES } from "@raaha/shared";

const P = { lat: 12.9759, lng: 77.6055, address: "MG Road" };
const D = { lat: 12.9352, lng: 77.6245, address: "Koramangala" };

describe("ride state machine", () => {
  it("allows the happy path and rejects shortcuts", () => {
    const path = ["requested", "searching", "offered", "accepted", "driver_arriving", "arrived", "in_progress", "completed"] as const;
    for (let i = 1; i < path.length; i++) expect(canTransition(path[i - 1]!, path[i]!)).toBe(true);
    expect(canTransition("requested", "in_progress")).toBe(false);
    expect(canTransition("completed", "searching")).toBe(false);
    expect(() => assertTransition("in_progress", "cancelled_by_rider")).toThrow();
  });
  it("every status is defined and terminals have no exits", () => {
    for (const s of RIDE_STATUSES) expect(TRANSITIONS[s]).toBeDefined();
    for (const s of ["completed", "cancelled_by_rider", "cancelled_by_driver", "no_drivers", "expired"] as const) expect(isTerminal(s)).toBe(true);
  });
});

describe("fare + rides API", () => {
  const loc = new LocationService();
  const rides = new RideService(undefined, loc);
  const app = createApp(loc, rides);
  let rider = "", riderId = "", rider2 = "", admin = "";
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const body = (key: string, extra: object = {}) => ({ pickup: P, drop: D, vehicleType: "mini", paymentMethod: "cash", idempotencyKey: key, ...extra });

  async function login(id: string, extra: object = {}) {
    const { body: o } = await request(app).post("/auth/otp").send({ identifier: id });
    return (await request(app).post("/auth/verify").send({ identifier: id, otp: o.devOtp, ...extra })).body;
  }
  beforeAll(async () => {
    const a = await login("+919700000001", { role: "passenger", name: "A" }); rider = a.token; riderId = a.user.id;
    rider2 = (await login("+919700000002", { role: "passenger", name: "B" })).token;
    await prisma.user.create({ data: { role: "admin", name: "Adm", phone: "+919700000009" } });
    admin = (await login("+919700000009")).token;
  });

  it("estimates fares for all vehicle types, with ETA from nearby drivers", async () => {
    loc.setOnline("drv1", "bike");
    loc.update("drv1", { lat: P.lat + 0.005, lng: P.lng });
    const r = await request(app).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${D.lat}&dropLng=${D.lng}&promo=pulse50`).set(auth(rider));
    expect(r.status).toBe(200);
    expect(r.body.options).toHaveLength(5);
    const bike = r.body.options.find((o: { vehicleType: string }) => o.vehicleType === "bike");
    const xl = r.body.options.find((o: { vehicleType: string }) => o.vehicleType === "xl");
    expect(bike.etaMin).toBeGreaterThanOrEqual(1);
    expect(xl.etaMin).toBeNull();
    expect(bike.fare.total).toBeLessThan(xl.fare.total);
    expect(r.body.promo).toMatchObject({ code: "PULSE50", valid: true });
    expect(bike.fare.explain.length).toBeGreaterThan(3);
  });
  it("flags invalid promo and rejects bad coordinates", async () => {
    const r = await request(app).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${D.lat}&dropLng=${D.lng}&promo=NOPE`).set(auth(rider));
    expect(r.body.promo.valid).toBe(false);
    expect((await request(app).get("/fare/estimate?pickupLat=1").set(auth(rider))).status).toBe(400);
  });

  it("creates a ride in SEARCHING with a server-computed fare, idempotently", async () => {
    const a = await request(app).post("/rides").set(auth(rider)).send(body("key-aaaaaaaa", { estFare: 1 }));
    expect(a.status).toBe(201);
    expect(a.body.ride.status).toBe("searching");
    expect(a.body.ride.estFare).toBeGreaterThan(50);
    expect(a.body.ride.otp).toMatch(/^\d{4}$/);
    const b = await request(app).post("/rides").set(auth(rider)).send(body("key-aaaaaaaa"));
    expect(b.status).toBe(200);
    expect(b.body.ride.id).toBe(a.body.ride.id);
    expect(await prisma.ride.count({ where: { riderId } })).toBe(1);
    const log = await prisma.auditLog.findMany({ where: { entityId: a.body.ride.id } });
    expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["ride.created", "ride.status"]));
  });
  it("blocks a second active ride and shows it as active", async () => {
    expect((await request(app).post("/rides").set(auth(rider)).send(body("key-bbbbbbbb"))).status).toBe(409);
    expect((await request(app).get("/rides/active").set(auth(rider))).body.ride.status).toBe("searching");
  });
  it("lists the ride for admin and hides it from other riders", async () => {
    const list = await request(app).get("/admin/rides").set(auth(admin));
    expect(list.body.rides[0].riderName).toBe("A");
    const id = list.body.rides[0].id;
    expect((await request(app).get(`/rides/${id}`).set(auth(rider2))).status).toBe(404);
    expect((await request(app).get(`/rides/${id}`).set(auth(rider))).status).toBe(200);
  });
  it("only the owner can cancel; cancel is final", async () => {
    const id = (await request(app).get("/rides/active").set(auth(rider))).body.ride.id;
    expect((await request(app).post(`/rides/${id}/cancel`).set(auth(rider2)).send({})).status).toBe(404);
    const c = await request(app).post(`/rides/${id}/cancel`).set(auth(rider)).send({ reason: "Changed plans" });
    expect(c.body.ride.status).toBe("cancelled_by_rider");
    expect((await request(app).post(`/rides/${id}/cancel`).set(auth(rider)).send({})).status).toBe(409);
    expect((await request(app).get("/rides/active").set(auth(rider))).body.ride).toBeNull();
  });
  it("validates: same pickup/drop, bad promo, wallet funds, schedule window", async () => {
    const post = (b: object) => request(app).post("/rides").set(auth(rider)).send(b);
    expect((await post(body("key-cccccccc", { drop: P }))).status).toBe(400);
    expect((await post(body("key-dddddddd", { promoCode: "NOPE" }))).body.error).toMatch(/promo/i);
    expect((await post(body("key-eeeeeeee", { paymentMethod: "wallet" }))).body.error).toMatch(/wallet/i);
    expect((await post(body("key-ffffffff", { scheduledAt: new Date(Date.now() + 5 * 60_000).toISOString() }))).status).toBe(400);
  });
  it("scheduled ride waits, then activates inside the lead window", async () => {
    const at = new Date(Date.now() + 60 * 60_000);
    const r = await request(app).post("/rides").set(auth(rider)).send(body("key-gggggggg", { scheduledAt: at.toISOString() }));
    expect(r.status).toBe(201);
    expect(r.body.ride.status).toBe("requested");
    expect(await rides.activateDue(new Date())).toBe(0);
    expect(await rides.activateDue(new Date(at.getTime() - 9 * 60_000))).toBe(1);
    expect((await prisma.ride.findUnique({ where: { id: r.body.ride.id } }))?.status).toBe("searching");
  });
  it("concurrent double-submit creates one ride", async () => {
    await prisma.ride.updateMany({ where: { riderId: (await prisma.user.findFirst({ where: { phone: "+919700000002" } }))!.id }, data: { status: "completed" } });
    const rs = await Promise.all([1, 2, 3].map(() => request(app).post("/rides").set(auth(rider2)).send(body("key-hhhhhhhh"))));
    expect(new Set(rs.map((r) => r.body.ride?.id)).size).toBe(1);
    expect(rs.every((r) => r.status === 200 || r.status === 201)).toBe(true);
  });
});
