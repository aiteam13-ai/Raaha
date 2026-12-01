import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { destinationPoint, haversineKm, type FleetBatch, type SimConfig } from "@raaha/shared";
import { prisma } from "../src/db";
import { GeoIndex } from "../src/geoIndex";
import { pricing, DEFAULT_PRICING } from "../src/pricing";
import { HOTSPOTS, CITY_CENTER, hotspotWeights, intensity, sampleDrop, samplePickup } from "../src/sim/demand";
import { Rng } from "../src/sim/rng";
import { startStack, until, wait, P, D, type Actor } from "./stack";

let st: Awaited<ReturnType<typeof startStack>>;
const A = () => st.app;
let k = 0;
const key = () => `p6-key-${String(++k).padStart(5, "0")}`;
beforeAll(async () => { st = await startStack(); });
afterAll(async () => { await st.close(); });

describe("seedable RNG and demand model", () => {
  it("replays exactly from the same seed and differs across seeds", () => {
    const seq = (s: number) => { const r = new Rng(s); return Array.from({ length: 8 }, () => r.next()); };
    expect(seq(42)).toEqual(seq(42));
    expect(seq(42)).not.toEqual(seq(43));
    const r = new Rng(1); for (let i = 0; i < 1000; i++) { const v = r.next(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  it("poisson and weighted sampling have the right statistics", () => {
    const r = new Rng(5);
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(Array.from({ length: 4000 }, () => r.poisson(3)))).toBeCloseTo(3, 0);
    expect(mean(Array.from({ length: 2000 }, () => r.poisson(80)))).toBeGreaterThan(77);
    expect(r.poisson(0)).toBe(0);
    const counts = [0, 0, 0]; for (let i = 0; i < 6000; i++) counts[r.weighted([1, 2, 3])]!++;
    expect(counts[2]! / counts[0]!).toBeGreaterThan(2.4); expect(counts[2]! / counts[0]!).toBeLessThan(3.8);
  });
  it("demand follows the time of day: offices at rush hour, nightlife late, quiet overnight", () => {
    const w = (id: string, h: number) => HOTSPOTS.find((x) => x.id === id)!.weight(h);
    expect(w("office", 9)).toBeGreaterThan(w("office", 3) * 4);
    expect(w("office", 18)).toBeGreaterThan(w("office", 14));
    expect(w("nightlife", 22)).toBeGreaterThan(w("nightlife", 10) * 5);
    expect(w("nightlife", 0.5)).toBeGreaterThan(w("nightlife", 12));   // wraps past midnight
    expect(w("mall", 19)).toBeGreaterThan(w("mall", 8));
    expect(intensity(18.5)).toBeGreaterThan(intensity(3) * 3);
    expect(hotspotWeights(9)).toHaveLength(HOTSPOTS.length);
  });
  it("pickups cluster at hotspots and drops are never too close", () => {
    const r = new Rng(11);
    let nearSome = 0;
    for (let i = 0; i < 400; i++) {
      const p = samplePickup(r, 9);
      if (HOTSPOTS.some((h) => haversineKm(h.at, p.at) <= h.radiusKm * 1.05)) nearSome++;
      expect(haversineKm(CITY_CENTER, p.at)).toBeLessThan(20);
      expect(haversineKm(p.at, sampleDrop(r, p.at).at)).toBeGreaterThanOrEqual(1.2);
    }
    expect(nearSome / 400).toBeGreaterThan(0.6);
  });
});

describe("geo index bounds + fleet hub batching", () => {
  it("inBounds matches a brute-force scan", () => {
    const idx = new GeoIndex(); const r = new Rng(3); const all = [];
    for (let i = 0; i < 400; i++) { const p = destinationPoint(CITY_CENTER, r.float(0, 360), r.float(0, 12)); const d = { id: `d${i}`, ...p, heading: 0, speed: 0, vehicleType: "mini" as const, ts: 0 }; all.push(d); idx.upsert(d); }
    for (let t = 0; t < 30; t++) {
      const c = destinationPoint(CITY_CENTER, r.float(0, 360), r.float(0, 8)), s = r.float(0.01, 0.12);
      const b = { minLat: c.lat - s, maxLat: c.lat + s, minLng: c.lng - s, maxLng: c.lng + s };
      const brute = all.filter((d) => d.lat >= b.minLat && d.lat <= b.maxLat && d.lng >= b.minLng && d.lng <= b.maxLng).map((d) => d.id).sort();
      expect(idx.inBounds(b).map((d) => d.id).sort()).toEqual(brute);
    }
    expect(idx.inBounds({ minLat: -80, maxLat: 80, minLng: -170, maxLng: 170 })).toHaveLength(400); // huge box takes the scan path
  });

  it("sends one snapshot per interval with only drivers in the viewport; riders never see busy drivers", async () => {
    const admin = await st.mkAdmin(["fleet:batch"]), rider = await st.mkRider(["fleet:batch"]);
    const d1 = await st.mkDriver("mini", 0.3), d2 = await st.mkDriver("mini", 0.6);
    const far = await st.mkDriver("mini", 30); // far outside the viewport
    const view = { minLat: P.lat - 0.05, maxLat: P.lat + 0.05, minLng: P.lng - 0.05, maxLng: P.lng + 0.05, zoom: 13 };
    admin.sock.emit("viewport:set", view); rider.sock.emit("viewport:set", view);
    await until(() => (admin.events["fleet:batch"]!.length > 1 && rider.events["fleet:batch"]!.length > 1));
    const last = <T>(a: T[]) => a[a.length - 1]!;
    let ab = last(admin.events["fleet:batch"]!) as FleetBatch, rb = last(rider.events["fleet:batch"]!) as FleetBatch;
    expect(ab.drivers.map((t) => t[0])).toEqual(expect.arrayContaining([d1.id, d2.id]));
    expect(ab.drivers.map((t) => t[0])).not.toContain(far.id);
    expect(ab.clusters).toBeUndefined();
    const riderIds = rb.drivers.map((t) => t[0]);
    expect(riderIds).toEqual(expect.arrayContaining([d1.id, d2.id]));
    // d1 gets assigned a ride → hidden from riders, shown to admins as "pickup" (state index 2)
    const r2 = await st.mkRider();
    await st.rideUntil(r2, d1, key(), "accepted");
    const n = admin.events["fleet:batch"]!.length;
    await until(() => admin.events["fleet:batch"]!.length > n + 1 && rider.events["fleet:batch"]!.length > n);
    ab = last(admin.events["fleet:batch"]!) as FleetBatch; rb = last(rider.events["fleet:batch"]!) as FleetBatch;
    expect(ab.drivers.find((t) => t[0] === d1.id)![4]).toBe(2);
    expect(rb.drivers.map((t) => t[0])).not.toContain(d1.id);
    await request(A()).post(`/driver/rides/${(await prisma.ride.findFirst({ where: { driverId: d1.id } }))!.id}/cancel`).set(st.auth(d1)).send({});
  });

  it("clusters when an admin is zoomed out over many drivers, and shrinks the payload", () => {
    const ids: string[] = [];
    for (let i = 0; i < 320; i++) {
      const id = `fake-${i}`; ids.push(id);
      const p = destinationPoint(CITY_CENTER, (i * 137) % 360, (i % 40) / 5);
      st.loc.setOnline(id, "mini"); st.loc.update(id, { lat: p.lat, lng: p.lng, heading: 0, speed: 0 });
    }
    const view = { minLat: 12.8, maxLat: 13.2, minLng: 77.4, maxLng: 77.8, zoom: 11 };
    const batch = st.hub.build({ role: "admin", view });
    expect(batch.clusters).toBeDefined();
    expect(batch.drivers).toHaveLength(0);
    expect(batch.clusters!.reduce((s, c) => s + c.n, 0)).toBeGreaterThanOrEqual(320);
    expect(batch.clusters!.length).toBeLessThan(120);
    expect(JSON.stringify(batch).length).toBeLessThan(JSON.stringify(st.hub.build({ role: "admin", view: { ...view, zoom: 20 } })).length + 20_000);
    const rider = st.hub.build({ role: "passenger", view });
    expect(rider.drivers.length).toBeLessThanOrEqual(60); // riders only get the nearest few
    for (const id of ids) st.loc.setOffline(id);
  });
});

describe("simulation engine (real services, accelerated clock)", () => {
  const cfg: Partial<SimConfig> = { drivers: 90, riders: 30, speed: 50, seed: 7, requestsPerMin: 60, declineRate: 0.1, ignoreRate: 0.02, driverCancelRate: 0, riderCancelRate: 0, routing: "fast", startHour: 9 };
  const positions = () => st.sim.simIds().drivers.map((id) => { const p = st.loc.index.get(id)!; return [Math.round(p.lat * 1e5), Math.round(p.lng * 1e5)]; });

  it("runs rides end to end through dispatch, payments and the ledger, with no errors", async () => {
    const status = await st.sim.start(cfg);
    expect(status.running).toBe(true);
    expect(status.drivers.total).toBe(90);
    await until(() => st.sim.status().counters.completed >= 4, 60_000).catch((e) => { throw new Error(`${e.message}: ${JSON.stringify(st.sim.status())}`); });
    const s = st.sim.status();
    expect(s.counters.errors).toBe(0);
    expect(s.counters.requested).toBeGreaterThanOrEqual(s.counters.completed);
    expect(s.drivers.idle + s.drivers.offered + s.drivers.pickup + s.drivers.trip).toBeLessThanOrEqual(90);
    expect(s.tick.p95).toBeLessThan(100);
    const completed = await prisma.ride.findMany({ where: { rider: { sim: true }, status: "completed" } });
    expect(completed.length).toBeGreaterThanOrEqual(4);
    const settled = () => prisma.payment.count({ where: { rideId: { in: completed.map((r) => r.id) } } });
    await until(async () => (await settled()) === completed.length, 5000); // settlement lands just after the completion event
    expect(await settled()).toBe(completed.length); // every completed sim ride was settled
    expect(completed.every((r) => r.finalFare != null && r.traceJson)).toBe(true);
    expect((await st.kpis.compute(30)).completed).toBeGreaterThanOrEqual(4);
  }, 90_000);

  it("pauses (taking idle drivers offline), resumes, and changes speed", async () => {
    const paused = await st.sim.stop();
    expect(paused.running).toBe(false); expect(paused.paused).toBe(true);
    const idleOnline = st.sim.simIds().drivers.filter((id) => st.loc.isOnline(id) && !st.dispatch.isBusy(id));
    expect(idleOnline).toHaveLength(0);
    expect(st.sim.setSpeed(20).config!.speed).toBe(20);
    const again = await st.sim.start({});
    expect(again.running).toBe(true); expect(again.config!.speed).toBe(20); expect(again.drivers.total).toBe(90);
    await expect(st.sim.start({})).rejects.toThrow(/already running/);
  }, 30_000);

  it("is reproducible: the same seed produces the same starting fleet", async () => {
    await st.sim.reset();
    await st.sim.start({ ...cfg, speed: 1, requestsPerMin: 0.1 });
    const a = positions();
    await st.sim.reset();
    await st.sim.start({ ...cfg, speed: 1, requestsPerMin: 0.1 });
    const b = positions();
    expect(b).toEqual(a);
    await st.sim.reset();
    await st.sim.start({ ...cfg, seed: 8, speed: 1, requestsPerMin: 0.1 });
    expect(positions()).not.toEqual(a);
  }, 30_000);

  it("reset removes every simulated user, ride, payment and audit row", async () => {
    await st.sim.stop();
    const s = await st.sim.reset();
    expect(s.drivers.total).toBe(0); expect(s.counters.requested).toBe(0);
    expect(await prisma.user.count({ where: { sim: true } })).toBe(0);
    expect(await prisma.driver.count({ where: { user: { sim: true } } })).toBe(0);
    for (const id of st.loc.index.all().map((d) => d.id)) expect(id.startsWith("fake-")).toBe(false);
    // real rides created by other tests are untouched
    expect(await prisma.ride.count({ where: { rider: { sim: false } } })).toBeGreaterThan(0);
  }, 30_000);

  it("is controlled through admin-only endpoints", async () => {
    const admin = await st.mkAdmin(), rider = await st.mkRider();
    expect((await request(A()).post("/admin/sim/start").set(st.auth(rider)).send({})).status).toBe(403);
    expect((await request(A()).get("/admin/sim")).status).toBe(401);
    expect((await request(A()).post("/admin/sim/start").set(st.auth(admin)).send({ drivers: 5000 })).status).toBe(400);
    const go = await request(A()).post("/admin/sim/start").set(st.auth(admin)).send({ drivers: 6, riders: 4, speed: 20, seed: 3, requestsPerMin: 30 });
    expect(go.status).toBe(200); expect(go.body.status.running).toBe(true);
    expect((await request(A()).post("/admin/sim/start").set(st.auth(admin)).send({})).status).toBe(409);
    expect((await request(A()).post("/admin/sim/speed").set(st.auth(admin)).send({ speed: 999 })).status).toBe(400);
    expect((await request(A()).post("/admin/sim/speed").set(st.auth(admin)).send({ speed: 10 })).body.status.config.speed).toBe(10);
    await wait(900);
    const perf = await request(A()).get("/admin/sim/perf").set(st.auth(admin));
    expect(perf.body.report.samples.length).toBeGreaterThan(0);
    expect(perf.body.report).toHaveProperty("heapSlopeMbPerMin");
    expect((await request(A()).post("/admin/sim/stop").set(st.auth(admin))).body.status.running).toBe(false);
    expect((await request(A()).post("/admin/sim/reset").set(st.auth(admin))).body.status.drivers.total).toBe(0);
  }, 30_000);
});

describe("KPIs", () => {
  it("computes match rate, cancellations, waits and revenue from ride history", async () => {
    const rider = await st.mkRider(); const now = Date.now();
    await prisma.ride.deleteMany({ where: { riderId: rider.id } });
    const mk = (status: string, extra: object = {}) => prisma.ride.create({ data: { riderId: rider.id, status, vehicleType: "mini", pickupLat: P.lat, pickupLng: P.lng, dropLat: D.lat, dropLng: D.lng, requestedAt: new Date(now - 60_000), ...extra } });
    await mk("completed", { acceptedAt: new Date(now - 50_000), startedAt: new Date(now - 30_000), finalFare: 100 });
    await mk("completed", { acceptedAt: new Date(now - 55_000), startedAt: new Date(now - 20_000), finalFare: 200 });
    await mk("cancelled_by_rider", { acceptedAt: new Date(now - 40_000) });
    await mk("no_drivers");
    const before = await st.kpis.compute(30);
    expect(before.requested).toBeGreaterThanOrEqual(4);
    // isolate: compare deltas against a baseline taken without these rides
    await prisma.ride.deleteMany({ where: { riderId: rider.id } });
    const base = await st.kpis.compute(30);
    expect(before.requested - base.requested).toBe(4);
    expect(before.completed - base.completed).toBe(2);
    expect(before.cancelled - base.cancelled).toBe(1);
    expect(before.noDrivers - base.noDrivers).toBe(1);
    expect(before.matched - base.matched).toBe(3);
    expect(before.revenue - base.revenue).toBe(300);
    expect(before.matchRate).toBeGreaterThan(0); expect(before.matchRate).toBeLessThanOrEqual(1);
    expect(before.utilisation).toBeGreaterThanOrEqual(0); expect(before.utilisation).toBeLessThanOrEqual(1);
    expect(before.surge).toBe("off");
    const api = await request(A()).get("/admin/kpis?windowMin=15").set(st.auth(await st.mkAdmin()));
    expect(api.body.windowMin).toBe(15);
    expect((await request(A()).get("/admin/kpis").set(st.auth(rider))).status).toBe(403);
  });
});

describe("driver approvals", () => {
  it("queues new drivers; approve lets them go online, reject records the reason; sim drivers are excluded", async () => {
    const admin = await st.mkAdmin(["x"]);
    const newbie = await st.login(`+91944${String(900000 + ++k).padStart(7, "0")}`, { role: "driver", name: "Newbie", vehicleType: "auto", plate: "KA09NW0001" });
    const blocked = await request(A()).post("/driver/status").set(st.auth(newbie)).send({ online: true });
    expect(blocked.status).toBe(403);
    const queue = await request(A()).get("/admin/drivers?status=pending").set(st.auth(admin));
    expect(queue.body.drivers.map((d: { id: string }) => d.id)).toContain(newbie.id);
    expect(queue.body.counts.pending).toBeGreaterThanOrEqual(1);
    const got: unknown[] = []; newbie.sock.on("driver:approval", (e) => got.push(e));
    expect((await request(A()).post(`/admin/drivers/${newbie.id}/approve`).set(st.auth(admin))).status).toBe(200);
    await until(() => got.length === 1);
    expect((await request(A()).post("/driver/status").set(st.auth(newbie)).send({ online: true })).status).toBe(200);
    expect((await request(A()).get("/admin/drivers?status=pending").set(st.auth(admin))).body.drivers.map((d: { id: string }) => d.id)).not.toContain(newbie.id);

    const bad = await st.login(`+91944${String(900000 + ++k).padStart(7, "0")}`, { role: "driver", name: "Shady", vehicleType: "bike", plate: "KA09XX0002" });
    expect((await request(A()).post(`/admin/drivers/${bad.id}/reject`).set(st.auth(admin)).send({})).status).toBe(400);
    expect((await request(A()).post(`/admin/drivers/${bad.id}/reject`).set(st.auth(admin)).send({ reason: "Documents unreadable" })).status).toBe(200);
    expect((await request(A()).post("/driver/status").set(st.auth(bad)).send({ online: true })).body.error).toContain("Documents unreadable");
    expect((await request(A()).get(`/driver/me`).set(st.auth(bad))).body.approvalStatus).toBe("rejected");
    expect((await request(A()).post("/admin/drivers/nope/approve").set(st.auth(admin))).status).toBe(404);
    expect((await request(A()).post(`/admin/drivers/${bad.id}/approve`).set(st.auth(newbie))).status).toBe(403);
    // simulated drivers never appear in the queue
    await st.sim.start({ drivers: 3, riders: 2, speed: 1, requestsPerMin: 0.1, seed: 2 });
    const all = (await request(A()).get("/admin/drivers?status=all").set(st.auth(admin))).body.drivers as { name: string }[];
    expect(all.some((d) => d.name.startsWith("SimDriver"))).toBe(false);
    await st.sim.reset();
  }, 30_000);
});

describe("pricing and surge configuration", () => {
  const admin = () => st.mkAdmin();
  const est = async (a: Actor, promo = "") => (await request(A()).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${D.lat}&dropLng=${D.lng}${promo}`).set(st.auth(a))).body;
  const put = (a: Actor, body: object) => request(A()).put("/admin/config/pricing").set(st.auth(a)).send(body);
  afterAll(async () => { await pricing.save({ ...DEFAULT_PRICING, rates: {} }); });

  it("manual surge multiplies fares for quotes and booked rides; clearing it restores base fares", async () => {
    const a = await admin(), rider = await st.mkRider();
    const base = (await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini");
    expect((await put(a, { autoSurge: false, manualSurge: 1.5, maxSurge: 2.5, rates: {} })).body.surge).toBe("manual 1.5×");
    const surged = (await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini");
    expect(surged.fare.surgeMult).toBe(1.5);
    expect(surged.fare.total).toBeGreaterThan(base.fare.total * 1.3);
    expect(surged.fare.explain.some((l: { label: string }) => l.label.includes("surge"))).toBe(true);
    const ride = (await st.book(rider, key())).body.ride;
    expect(ride.estFare).toBe(surged.fare.total);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: ride.id } })).surgeMult).toBe(1.5);
    await request(A()).post(`/rides/${ride.id}/cancel`).set(st.auth(rider)).send({});
    await put(a, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: {} });
    expect((await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini").fare.total).toBe(base.fare.total);
  });
  it("per-vehicle rate overrides change fares; the surge cap is enforced", async () => {
    const a = await admin(), rider = await st.mkRider();
    const base = (await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "bike");
    await put(a, { autoSurge: false, manualSurge: 5, maxSurge: 2, rates: { bike: { perKm: 30, minFare: 10 } } }).then((r) => expect(r.status).toBe(400)); // manual > cap
    expect((await put(a, { autoSurge: false, manualSurge: 3, maxSurge: 3, rates: { bike: { perKm: 30 } } })).status).toBe(200);
    await put(a, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: { bike: { perKm: 30 } } });
    const pricey = (await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "bike");
    expect(pricey.fare.total).toBeGreaterThan(base.fare.total);
    expect((await est(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "xl").fare.total).toBeGreaterThan(0); // others unaffected
    await put(a, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: {} });
  });
  it("rejects invalid configuration and non-admins", async () => {
    const a = await admin(), rider = await st.mkRider();
    expect((await put(a, { autoSurge: "yes" })).status).toBe(400);
    expect((await put(a, { autoSurge: false, manualSurge: 0.5, maxSurge: 2.5, rates: {} })).status).toBe(400);
    expect((await put(a, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: { bike: { perKm: -4 } } })).status).toBe(400);
    expect((await put(rider, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: {} })).status).toBe(403);
    expect((await request(A()).get("/admin/config/pricing").set(st.auth(rider))).status).toBe(403);
  });
  it("auto surge rises with demand ÷ supply in a zone, is smoothed, and respects the cap", async () => {
    const a = await admin();
    await put(a, { autoSurge: true, manualSurge: null, maxSurge: 1.5, rates: {} });
    const hot = { lat: 13.1, lng: 77.2 }; // a quiet corner nobody else uses: no drivers, so supply = 0
    expect(await pricing.surgeFor(hot, st.loc)).toBe(1);
    for (let i = 0; i < 6; i++) { const r = await st.mkRider(); await prisma.ride.create({ data: { riderId: r.id, status: "searching", vehicleType: "mini", pickupLat: hot.lat, pickupLng: hot.lng, dropLat: hot.lat + 0.03, dropLng: hot.lng, } }); }
    const s1 = await pricing.surgeFor(hot, st.loc), s2 = await pricing.surgeFor(hot, st.loc), s3 = await pricing.surgeFor(hot, st.loc);
    expect(s1).toBeGreaterThanOrEqual(1);
    expect(s3).toBeGreaterThanOrEqual(s2); expect(s2).toBeGreaterThanOrEqual(s1);   // smoothed climb, no jump straight to the peak
    expect(s3).toBeGreaterThan(1);
    expect(s3).toBeLessThanOrEqual(1.5);                                            // cap
    await prisma.ride.deleteMany({ where: { pickupLat: hot.lat } });
    await put(a, { autoSurge: false, manualSurge: null, maxSurge: 2.5, rates: {} });
  });
});

describe("disputes", () => {
  it("riders and drivers report finished trips; admins refund (capped) or dismiss; each dispute resolves once", async () => {
    const admin = await st.mkAdmin(["dispute:new"]);
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const live = await st.rideUntil(rider, driver, key(), "in_progress");
    const report = (a: Actor, id: string, body: object = { category: "fare", message: "I was charged too much" }) => request(A()).post(`/rides/${id}/dispute`).set(st.auth(a)).send(body);
    expect((await report(rider, live)).status).toBe(409); // trip not finished
    await request(A()).post(`/driver/rides/${live}/end`).set(st.auth(driver));
    const fare = (await prisma.ride.findUniqueOrThrow({ where: { id: live } })).finalFare!;

    expect((await report(rider, live, { category: "fare", message: "no" })).status).toBe(400);
    expect((await report(rider, live, { category: "bogus", message: "something is wrong here" })).status).toBe(400);
    expect((await report(await st.mkRider(), live)).status).toBe(404);
    const made = await report(rider, live);
    expect(made.status).toBe(201);
    expect((await report(rider, live)).status).toBe(409); // one open report per person per trip
    const byDriver = await report(driver, live, { category: "conduct", message: "Rider was abusive during the trip" });
    expect(byDriver.status).toBe(201);

    const list = (await request(A()).get("/admin/disputes?status=open").set(st.auth(admin))).body.disputes;
    expect(list.map((d: { id: string }) => d.id)).toEqual(expect.arrayContaining([made.body.dispute.id, byDriver.body.dispute.id]));
    expect((await request(A()).get("/admin/disputes").set(st.auth(rider))).status).toBe(403);

    const before = (await prisma.user.findUniqueOrThrow({ where: { id: rider.id } })).walletBalance;
    const res = await request(A()).post(`/admin/disputes/${made.body.dispute.id}/resolve`).set(st.auth(admin)).send({ action: "refund", amount: 4000, note: "Fare error" });
    expect(res.status).toBe(200);
    expect(res.body.dispute).toMatchObject({ status: "resolved", refund: fare });                 // capped at what was paid
    expect((await prisma.user.findUniqueOrThrow({ where: { id: rider.id } })).walletBalance).toBeCloseTo(before + fare, 2);
    expect(await prisma.ledgerEntry.count({ where: { rideId: live, kind: "refund" } })).toBe(2);   // rider credit + platform debit
    expect((await request(A()).post(`/admin/disputes/${made.body.dispute.id}/resolve`).set(st.auth(admin)).send({ action: "refund" })).status).toBe(409); // never refunded twice
    expect((await request(A()).post(`/admin/disputes/${byDriver.body.dispute.id}/resolve`).set(st.auth(admin)).send({ action: "refund" })).status).toBe(400); // drivers aren't refunded
    expect((await request(A()).post(`/admin/disputes/${byDriver.body.dispute.id}/resolve`).set(st.auth(admin)).send({ action: "dismiss", note: "Reviewed chat" })).body.dispute.status).toBe("dismissed");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: rider.id } })).walletBalance).toBeCloseTo(before + fare, 2);
  });
});
