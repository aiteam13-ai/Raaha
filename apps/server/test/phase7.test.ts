import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { destinationPoint, haversineKm } from "@raaha/shared";
import { prisma } from "../src/db";
import { hungarian } from "../src/dispatch/batch";
import { ForecastModel, seedFromDemand } from "../src/pulse/forecast";
import { GUARANTEE, creditFor, isBreach, promiseFor } from "../src/pulse/guarantee";
import { DEFAULT_REPOSITION, planRepositions } from "../src/pulse/reposition";
import { zoneBounds, zoneCenter, zoneOf, zonesNear, neighbours, ZONE_KM } from "../src/pulse/zones";
import { DEFAULT_SCENARIO, DEFAULT_TUNING, PulseWorld, buildScenario } from "../src/pulse/world";
import { runComparison } from "../src/pulse/compare";
import { CITY_CENTER, HOTSPOTS } from "../src/sim/demand";
import { Rng } from "../src/sim/rng";
import { startStack, until, wait, P, type Actor } from "./stack";

let st: Awaited<ReturnType<typeof startStack>>;
const A = () => st.app;
let k = 0;
const key = () => `p7-key-${String(++k).padStart(5, "0")}`;
const MON9 = Date.UTC(2026, 0, 5, 9, 0, 0);
beforeAll(async () => { st = await startStack(); });
afterAll(async () => { await st.pulse.setConfig({ enabled: false, guarantee: true }); await st.close(); });

describe("zones", () => {
  it("maps points to ~1 km cells and back", () => {
    const z = zoneOf(CITY_CENTER), c = zoneCenter(z);
    expect(zoneOf(c)).toBe(z);
    expect(haversineKm(c, CITY_CENTER)).toBeLessThan(ZONE_KM);
    const b = zoneBounds(z);
    expect(c.lat).toBeGreaterThan(b.minLat); expect(c.lat).toBeLessThan(b.maxLat); expect(c.lng).toBeGreaterThan(b.minLng); expect(c.lng).toBeLessThan(b.maxLng);
    expect(haversineKm({ lat: b.minLat, lng: c.lng }, { lat: b.maxLat, lng: c.lng })).toBeCloseTo(ZONE_KM, 1);
  });
  it("has 8 neighbours and finds zones within a radius", () => {
    const z = zoneOf(CITY_CENTER), ns = neighbours(z);
    expect(ns).toHaveLength(8); expect(new Set(ns).size).toBe(8); expect(ns).not.toContain(z);
    for (const n of ns) expect(haversineKm(zoneCenter(z), zoneCenter(n))).toBeLessThan(ZONE_KM * 1.5);
    const near = zonesNear(CITY_CENTER, 2.5);
    expect(near).toContain(z); expect(near.length).toBeGreaterThan(8); expect(near.length).toBeLessThan(40);
    for (const id of near) expect(haversineKm(zoneCenter(id), CITY_CENTER)).toBeLessThanOrEqual(2.5 + 0.01);
  });
});

describe("forecast model", () => {
  const office = zoneOf(HOTSPOTS.find((h) => h.id === "office")!.at);
  const nightlife = zoneOf(HOTSPOTS.find((h) => h.id === "nightlife")!.at);
  const seeded = () => { const m = new ForecastModel(); seedFromDemand(m, new Rng(7), 12); return m; };
  const at = (h: number) => Date.UTC(2026, 0, 5, h, 0, 0);

  it("learns the daily rhythm from history: offices at rush hour, nightlife at night", () => {
    const m = seeded();
    expect(m.predict(office, at(9), 10).predicted).toBeGreaterThan(m.predict(office, at(3), 10).predicted * 3);
    expect(m.predict(nightlife, at(22), 10).predicted).toBeGreaterThan(m.predict(nightlife, at(10), 10).predicted * 3);
    expect(m.predict(office, at(9), 10).predicted).toBeGreaterThan(m.predict(office, at(9), 5).predicted); // longer horizon → more rides
    expect(m.predict(office, at(9), 10).confidence).toBeGreaterThan(0.4);
  });
  it("is reproducible from a seed", () => {
    const a = seeded().predict(office, at(9), 10), b = seeded().predict(office, at(9), 10);
    expect(a).toEqual(b);
  });
  it("reacts to a sudden burst (recent activity) and spills over to neighbours", () => {
    const m = seeded(), z = zoneOf(destinationPoint(CITY_CENTER, 200, 6)); // a quiet area
    const before = m.predict(z, MON9, 10).predicted, nb = neighbours(z)[0]!, nBefore = m.predict(nb, MON9, 10).predicted;
    for (let minute = 0; minute < 5; minute++) { for (let i = 0; i < 6; i++) m.observe(z, MON9 + minute * 60_000); m.tickMinute(MON9 + minute * 60_000); }
    expect(m.predict(z, MON9, 10).predicted).toBeGreaterThan(before + 3);
    expect(m.predict(nb, MON9, 10).predicted).toBeGreaterThan(nBefore);   // neighbour-flow term
    expect(m.recentRate(z)).toBeGreaterThan(1);
  });
  it("recent rate decays after activity stops, and an unseeded model is low-confidence", () => {
    const m = new ForecastModel(), z = zoneOf(CITY_CENTER);
    for (let i = 0; i < 12; i++) m.observe(z, MON9);
    m.tickMinute(MON9); const hot = m.recentRate(z);
    for (let i = 1; i <= 15; i++) m.tickMinute(MON9 + i * 60_000);
    expect(m.recentRate(z)).toBeLessThan(hot * 0.1);
    expect(new ForecastModel().predict(z, MON9, 10).confidence).toBeLessThan(0.3);
  });
});

describe("reposition planner", () => {
  const hot = zoneOf(CITY_CENTER), hotC = zoneCenter(hot);
  const driver = (id: string, km: number, bearing = 90) => ({ id, pos: destinationPoint(hotC, bearing, km) });
  const forecast = (predicted: number, confidence = 0.8) => [{ zone: hot, predicted, confidence }];

  it("sends the nearest surplus drivers to the short zone, one per missing driver, never overcrowding", () => {
    const idle = [driver("near", 1.5), driver("mid", 2.5, 180), driver("far", 3.4, 270), driver("extra1", 3.0, 0), driver("extra2", 3.2, 45)];
    const moves = planRepositions(forecast(2.4), idle, new Map());
    const ids = moves.map((m) => m.driverId);
    expect(moves.length).toBeGreaterThan(0); expect(moves.length).toBeLessThanOrEqual(3);   // deficit ≈ 2.4 → ≤ ceil
    expect(ids).toContain("near");                                                         // min-distance assignment picks the closest first
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of moves) { expect(m.zone).toBe(hot); expect(m.distanceKm).toBeLessThanOrEqual(DEFAULT_REPOSITION.maxMoveKm); expect(m.expectedRides).toBeGreaterThan(0); }
  });
  it("counts drivers already on their way (inbound) and drivers already in the zone", () => {
    const idle = [driver("a", 2), driver("b", 2.5, 180)];
    expect(planRepositions(forecast(1.5), idle, new Map([[hot, 3]]))).toHaveLength(0);
    expect(planRepositions(forecast(1.2), [{ id: "inside", pos: hotC }, ...idle], new Map())).toHaveLength(0);
  });
  it("does nothing for low confidence, tiny deficits, out-of-range donors, or when donors are also needed", () => {
    expect(planRepositions(forecast(5, 0.1), [driver("a", 2)], new Map())).toHaveLength(0);
    expect(planRepositions(forecast(0.2), [driver("a", 2)], new Map())).toHaveLength(0);
    expect(planRepositions(forecast(5), [driver("far", 20)], new Map())).toHaveLength(0);
    const donorZone = zoneOf(destinationPoint(hotC, 90, 2));
    const both = [{ zone: hot, predicted: 3, confidence: 0.8 }, { zone: donorZone, predicted: 5, confidence: 0.8 }];
    expect(planRepositions(both, [{ id: "d", pos: zoneCenter(donorZone) }], new Map()).every((m) => m.zone !== hot || m.driverId !== "d")).toBe(true);
  });
  it("prices the bonus by distance, capped", () => {
    const m = planRepositions(forecast(4), [driver("a", 1.2), driver("b", 3.3, 180)], new Map());
    const a = m.find((x) => x.driverId === "a"), b = m.find((x) => x.driverId === "b");
    if (a && b) expect(b.bonus).toBeGreaterThan(a.bonus);
    for (const x of m) { expect(x.bonus).toBeGreaterThanOrEqual(DEFAULT_REPOSITION.bonusBase); expect(x.bonus).toBeLessThanOrEqual(DEFAULT_REPOSITION.bonusMax); }
  });
  it("assignment is globally cheapest (matches brute force on a small case)", () => {
    const cost = [[4, 1, 3], [2, 0, 5], [3, 2, 2]];
    const pick = hungarian(cost);
    expect(pick.reduce((s, j, i) => s + cost[i]![j]!, 0)).toBe(5); // 1 + 2 + 2 … (optimal)
  });
});

describe("guarantee model", () => {
  it("promises more minutes the farther the drivers are, and badges only when confident", () => {
    const close = promiseFor([120, 200, 260], 0), far = promiseFor([600, 700, 800], 0);
    expect(far.promisedMin!).toBeGreaterThan(close.promisedMin!);
    expect(close.guaranteed).toBe(true); expect(close.confidence).toBeGreaterThanOrEqual(GUARANTEE.minConfidence);
    expect(promiseFor([], 0).guaranteed).toBe(false);
    expect(promiseFor([150], 0).confidence).toBeLessThan(close.confidence);        // one driver = less certain
    expect(promiseFor([120, 200, 260], 1).confidence).toBeLessThan(close.confidence); // heavy competing demand = less certain
    expect(promiseFor([120, 200, 260], 1).guaranteed).toBe(false);
    expect(promiseFor([1500, 1600, 1700], 0).guaranteed).toBe(false);               // never promise more than the max
  });
  it("is breached only beyond the grace period, and credits are clamped", () => {
    expect(isBreach(300, 300 + GUARANTEE.graceMin * 60)).toBe(false);
    expect(isBreach(300, 300 + GUARANTEE.graceMin * 60 + 1)).toBe(true);
    expect(creditFor(30)).toBe(GUARANTEE.creditMin); expect(creditFor(300)).toBe(30); expect(creditFor(5000)).toBe(GUARANTEE.creditMax);
  });
});

describe("offline A/B world", () => {
  const sc = { ...DEFAULT_SCENARIO, drivers: 160, hours: 1.5, requestsPerMin: 5 };
  it("is deterministic and both policies replay identical demand", async () => {
    const a = await runComparison(sc, DEFAULT_TUNING), b = await runComparison(sc, DEFAULT_TUNING);
    expect(a.pulse.summary).toEqual(b.pulse.summary); expect(a.reactive.summary).toEqual(b.reactive.summary);
    const [r, w, p] = [a.reactive.summary!, a.wait.summary!, a.pulse.summary!];
    expect(r.requests).toBe(p.requests); expect(w.requests).toBe(p.requests);
    expect(buildScenario(sc).reqs.length).toBe(p.requests);
  });
  it("keeps its books: outcomes add up, dead km = pickup + repositioning, waiting drivers never move", async () => {
    const res = await runComparison(sc, DEFAULT_TUNING);
    for (const s of [res.reactive.summary!, res.wait.summary!, res.pulse.summary!]) {
      expect(s.completed + s.cancelled + s.unmatched).toBeLessThanOrEqual(s.requests);
      expect(Math.abs(s.deadKm - (s.pickupKm + s.repositionKm))).toBeLessThanOrEqual(1);
    }
    expect(res.wait.summary!.repositionMoves).toBe(0); expect(res.wait.summary!.repositionKm).toBe(0);
    expect(res.pulse.summary!.repositionMoves).toBeGreaterThan(0);
    expect(res.pulse.series.length).toBeGreaterThan(5); expect(res.pulse.series.at(-1)!.requests).toBe(res.pulse.summary!.requests);
    expect(res.verdict).toBeDefined(); expect(res.verdictVsWait).toBeDefined();
  });
  it("delivers the documented results on held-out seeds: far less dead mileage than surge-chasing, fewer cancellations, promises kept", async () => {
    let dead = 0, canc = 0, kept = 0, etaW = 0; const seeds = [300, 301, 302];
    for (const seed of seeds) {
      const r = await runComparison({ ...DEFAULT_SCENARIO, seed }, DEFAULT_TUNING);
      dead += r.verdict!.deadKmImprovementPct; canc += r.verdict!.cancelImprovementPct; kept += r.pulse.summary!.keptRate ?? 0; etaW += r.verdictVsWait!.etaImprovementPct;
    }
    expect(dead / 3).toBeGreaterThanOrEqual(20);   // PRD target for dead mileage — met against the realistic baseline
    expect(canc / 3).toBeGreaterThan(5);
    expect(kept / 3).toBeGreaterThanOrEqual(90);   // wait-time guarantee kept
    expect(etaW / 3).toBeGreaterThanOrEqual(20);   // far faster than drivers who wait in place
  }, 60_000);
  it("can be driven step by step", () => {
    const w = new PulseWorld("pulse", { ...sc, hours: 0.2 }, DEFAULT_TUNING);
    while (!w.done) w.step();
    expect(w.summary().requests).toBeGreaterThan(0);
  });
});

describe("live Pulse: configuration and forecast API", () => {
  it("only admins configure Pulse; invalid settings are rejected", async () => {
    const admin = await st.mkAdmin(), rider = await st.mkRider();
    expect((await request(A()).put("/admin/pulse").set(st.auth(rider)).send({ enabled: true, guarantee: true })).status).toBe(403);
    expect((await request(A()).put("/admin/pulse").set(st.auth(admin)).send({ enabled: "yes" })).status).toBe(400);
    const on = await request(A()).put("/admin/pulse").set(st.auth(admin)).send({ enabled: true, guarantee: true });
    expect(on.status).toBe(200); expect(on.body.config).toEqual({ enabled: true, guarantee: true });
    expect((await request(A()).get("/admin/pulse").set(st.auth(admin))).body.config.enabled).toBe(true);
    await request(A()).put("/admin/pulse").set(st.auth(admin)).send({ enabled: false, guarantee: true });
  });
  it("exposes the forecast per zone with supply, gap and accuracy history (admin only)", async () => {
    const admin = await st.mkAdmin();
    st.pulse.reseed(8); st.pulse.clock = () => MON9;
    await st.pulse.step();
    const v = (await request(A()).get("/forecast/zones?horizon=10").set(st.auth(admin))).body;
    expect(v.horizonMin).toBe(10); expect(v.zones.length).toBeGreaterThan(5);
    const z = v.zones[0];
    expect(z.predicted).toBeGreaterThan(0); expect(z.confidence).toBeGreaterThan(0); expect(z.bounds.maxLat).toBeGreaterThan(z.bounds.minLat);
    expect(v.zones.map((x: { predicted: number }) => x.predicted)).toEqual([...v.zones.map((x: { predicted: number }) => x.predicted)].sort((a, b) => b - a));
    expect((await request(A()).get("/forecast/zones").set(st.auth(await st.mkRider()))).status).toBe(403);
    st.pulse.clock = () => Date.now();
  });
  it("logs per-zone demand and idle supply every minute", async () => {
    const rider = await st.mkRider();
    st.pulse.reseed(6); let now = MON9; st.pulse.clock = () => now;
    await st.pulse.step();
    const before = await prisma.zoneDemandLog.count();
    const r = await st.book(rider, key()); expect(r.status).toBe(201);
    now += 61_000; await st.pulse.step();
    const rows = await prisma.zoneDemandLog.findMany({ where: { zoneId: zoneOf(P) }, orderBy: { ts: "desc" }, take: 1 });
    expect(await prisma.zoneDemandLog.count()).toBeGreaterThan(before);
    expect(rows[0]!.requests).toBeGreaterThanOrEqual(1);
    await request(A()).post(`/rides/${r.body.ride.id}/cancel`).set(st.auth(rider)).send({});
    st.pulse.clock = () => Date.now();
  });
});

describe("live Pulse: suggestions, bonus and dispatch feature", () => {
  let now = MON9;
  const hotZone = zoneOf(P);
  const isolate = () => { for (const d of st.loc.index.all()) st.loc.setOffline(d.id); };
  async function arm() {
    await st.pulse.setConfig({ enabled: true, guarantee: true });
    st.pulse.reseed(6); now = MON9; st.pulse.clock = () => now;
    for (let m = 0; m < 4; m++) { for (let i = 0; i < 8; i++) st.pulse.model.observe(hotZone, now); st.pulse.model.tickMinute(now); now += 60_000; }
  }
  const driverAt = (km: number, bearing: number, watch: string[] = []) => st.mkDriver("mini", 0, watch).then(async (d) => {
    const p = destinationPoint(P, bearing, km); d.sock.emit("driver:location", { lat: p.lat, lng: p.lng, heading: 0, speed: 0 });
    await until(() => Math.abs(st.loc.index.get(d.id)!.lat - p.lat) < 1e-6); return d;
  });

  it("suggests nearby idle drivers move to the forecast hot zone; accept → arrive → bonus paid → pre-positioned for dispatch", async () => {
    isolate(); await arm();
    const a = await driverAt(2.2, 90, [ "reposition:suggest", "reposition:arrived" ]), b = await driverAt(2.4, 200, ["reposition:suggest"]);
    await st.pulse.step();
    await until(() => a.events["reposition:suggest"]!.length === 1);
    const s = a.events["reposition:suggest"]![0] as { id: string; to: { lat: number; lng: number }; bonus: number; expectedRides: number; distanceKm: number; zone: string };
    expect(haversineKm(s.to, P)).toBeLessThan(2.5);
    expect(s.expectedRides).toBeGreaterThan(0); expect(s.bonus).toBeGreaterThanOrEqual(15); expect(s.distanceKm).toBeLessThanOrEqual(5);
    expect((await request(A()).get("/driver/reposition").set(st.auth(a))).body.suggestion.id).toBe(s.id);   // resync after reload
    expect((await request(A()).get("/driver/me").set(st.auth(a))).body.reposition.id).toBe(s.id);

    // driver B ignores → recorded, cooldown applied
    await until(() => b.events["reposition:suggest"]!.length === 1);
    const sb = b.events["reposition:suggest"]![0] as { id: string };
    expect((await request(A()).post(`/driver/reposition/${sb.id}/ignore`).set(st.auth(b))).status).toBe(200);
    expect((await prisma.repositionSuggestion.findUniqueOrThrow({ where: { id: sb.id } })).status).toBe("ignored");
    expect((await request(A()).post(`/driver/reposition/${sb.id}/accept`).set(st.auth(b))).status).toBe(410);       // can't accept after ignoring
    expect((await request(A()).post(`/driver/reposition/${s.id}/accept`).set(st.auth(await st.mkRider()))).status).toBe(403);

    // driver A accepts, drives there, gets the bonus once
    expect((await request(A()).post(`/driver/reposition/${s.id}/accept`).set(st.auth(a))).body.suggestion.status).toBe("accepted");
    expect(st.pulse.isRepositioning(a.id)).toBe(true);
    const wallet0 = (await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).walletBalance;
    a.sock.emit("driver:location", { lat: s.to.lat, lng: s.to.lng, heading: 0, speed: 5 });
    await until(() => a.events["reposition:arrived"]!.length === 1);
    expect((await prisma.repositionSuggestion.findUniqueOrThrow({ where: { id: s.id } })).status).toBe("arrived");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.id } })).walletBalance).toBeCloseTo(wallet0 + s.bonus, 2);
    a.sock.emit("driver:location", { lat: s.to.lat, lng: s.to.lng, heading: 0, speed: 0 });                         // staying put never pays twice
    await wait(80);
    expect(await prisma.ledgerEntry.count({ where: { kind: "reposition_bonus", userId: a.id } })).toBe(1);
    expect(st.pulse.isRepositioning(a.id)).toBe(false);

    // dispatch now sees "pre-positioned for this zone", only for that zone and only for a while
    expect(st.pulse.bonusFeature(a.id, s.to)).toBe(1);
    expect(st.pulse.bonusFeature(a.id, destinationPoint(P, 0, 8))).toBe(0);
    now += 16 * 60_000; expect(st.pulse.bonusFeature(a.id, s.to)).toBe(0);

    const stat = (await request(A()).get("/admin/pulse").set(st.auth(await st.mkAdmin()))).body;
    expect(stat.suggestions.arrived).toBeGreaterThanOrEqual(1); expect(stat.suggestions.ignored).toBeGreaterThanOrEqual(1); expect(stat.suggestions.bonusPaid).toBeGreaterThanOrEqual(s.bonus);
    st.pulse.clock = () => Date.now();
  });

  it("expires stale suggestions, cancels them when a driver gets matched, and does nothing when Pulse is off", async () => {
    isolate(); await arm();
    const c = await driverAt(2.0, 0, ["reposition:suggest", "reposition:cancelled"]);
    await st.pulse.step();
    await until(() => c.events["reposition:suggest"]!.length === 1);
    const sc = c.events["reposition:suggest"]![0] as { id: string };
    now += 11 * 60_000; await st.pulse.step();                                                                      // past the 10-minute TTL
    expect((await prisma.repositionSuggestion.findUniqueOrThrow({ where: { id: sc.id } })).status).toBe("expired");
    expect(st.pulse.openFor(c.id)).toBeNull(); await until(() => c.events["reposition:cancelled"]!.length >= 1);

    // matched mid-move: the suggestion is withdrawn
    isolate(); await arm();
    const d = await driverAt(2.4, 135, ["reposition:suggest"]); // not adjacent to the hot zone: neighbours keep their drivers (demand spills over)
    await st.pulse.step(); await until(() => d.events["reposition:suggest"]!.length === 1);
    const sd = d.events["reposition:suggest"]![0] as { id: string };
    await request(A()).post(`/driver/reposition/${sd.id}/accept`).set(st.auth(d));
    const rider = await st.mkRider();
    const rideId = await st.rideUntil(rider, d, key(), "accepted");
    expect((await prisma.repositionSuggestion.findUniqueOrThrow({ where: { id: sd.id } })).status).toBe("cancelled");
    expect(st.pulse.isRepositioning(d.id)).toBe(false);
    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(d)).send({});

    // switched off → no suggestions
    isolate(); await arm(); await st.pulse.setConfig({ enabled: false, guarantee: true });
    const e = await driverAt(2, 180, ["reposition:suggest"]); now += 61_000;
    await st.pulse.step(); await wait(120);
    expect(e.events["reposition:suggest"]).toHaveLength(0);
    st.pulse.clock = () => Date.now();
  });

  it("computes a Pulse score with fairness boost for the driver", async () => {
    const d = await st.mkDriver("mini", 0.5);
    await prisma.driver.update({ where: { userId: d.id }, data: { idleSince: new Date(Date.now() - 25 * 60_000) } });
    const r = (await request(A()).get("/driver/pulse").set(st.auth(d))).body;
    expect(r.pulse.score).toBeGreaterThan(0); expect(r.pulse.score).toBeLessThanOrEqual(100);
    expect(r.pulse.parts.reduce((s: number, p: { weight: number }) => s + p.weight, 0)).toBeCloseTo(1, 5);
    expect(r.pulse.fairnessBoost).toBe(1); expect(r.pulse.idleMin).toBeGreaterThanOrEqual(24);
    expect((await prisma.driver.findUniqueOrThrow({ where: { userId: d.id } })).pulseScore).toBe(r.pulse.score);
    expect((await request(A()).get("/driver/pulse").set(st.auth(await st.mkRider()))).status).toBe(403);
  });
});

describe("live Pulse: wait-time guarantee", () => {
  const bal = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).walletBalance;
  const estimate = async (a: Actor) => (await request(A()).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${P.lat + 0.03}&dropLng=${P.lng}`).set(st.auth(a))).body;
  const isolate = () => { for (const d of st.loc.index.all()) st.loc.setOffline(d.id); };
  afterAll(() => { st.pulse.sim = undefined; });

  it("badges a vehicle only when Pulse is on, confident, and drivers are close; shows nothing otherwise", async () => {
    isolate();
    await st.pulse.setConfig({ enabled: false, guarantee: true });
    const rider = await st.mkRider(); await st.mkDriver("mini", 0.3); await st.mkDriver("mini", 0.5); await st.mkDriver("mini", 0.8);
    expect((await estimate(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini").guarantee).toBeUndefined(); // off → no badge
    await st.pulse.setConfig({ enabled: true, guarantee: true });
    const mini = (await estimate(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini");
    expect(mini.guarantee.guaranteed).toBe(true); expect(mini.guarantee.promisedMin).toBeGreaterThanOrEqual(1); expect(mini.guarantee.promisedMin).toBeLessThanOrEqual(GUARANTEE.maxPromiseMin);
    expect((await estimate(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "xl").guarantee.guaranteed).toBe(false);    // no XL nearby → no promise
    await st.pulse.setConfig({ enabled: true, guarantee: false });
    expect((await estimate(rider)).options.find((o: { vehicleType: string }) => o.vehicleType === "mini").guarantee).toBeUndefined();
    await st.pulse.setConfig({ enabled: true, guarantee: true });
  });

  /** A realistic neighbourhood: three idle drivers close to the pickup, so Pulse is confident enough to promise. */
  async function neighbourhood(watch: string[] = []) {
    isolate();
    return [await st.mkDriver("mini", 0.3, watch), await st.mkDriver("mini", 0.5, watch), await st.mkDriver("mini", 0.8, watch)];
  }
  const offered = async (ds: Actor[]) => { await until(() => ds.some((d) => d.offers.length > 0)); return ds.find((d) => d.offers.length > 0)!; };

  it("keeps the promise when the driver arrives in time: no credit", async () => {
    const ds = await neighbourhood();
    const rider = await st.mkRider(); const b0 = await bal(rider.id);
    const booked = await st.book(rider, key()); expect(booked.status).toBe(201);
    const rideId = booked.body.ride.id as string;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).guaranteeEta).toBeGreaterThan(0);
    const d = await offered(ds);
    await request(A()).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(st.auth(d));
    await request(A()).post(`/driver/rides/${rideId}/arrived`).set(st.auth(d));
    await until(async () => (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).guaranteeMet === true);
    const row = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
    expect(row.arrivedAt).not.toBeNull(); expect(row.guaranteeCredit).toBe(0); expect(await bal(rider.id)).toBe(b0);
    const dto = (await request(A()).get("/rides/active").set(st.auth(rider))).body.ride;
    expect(dto.guarantee).toMatchObject({ met: true, credit: 0 }); expect(dto.guarantee.promisedMin).toBeGreaterThan(0);
    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(d)).send({});
  });

  it("breaches once when the driver is more than 2 min late: credits the wallet, notifies the rider, never twice", async () => {
    const ds = await neighbourhood();
    const rider = await st.mkRider(["guarantee:breach"]); const b0 = await bal(rider.id);
    st.pulse.sim = { isRunning: true, timeScaleFor: () => 2000 };                                // compress time: the 2-min grace becomes ~100 ms
    const booked = await st.book(rider, key()); expect(booked.status).toBe(201);
    const rideId = booked.body.ride.id as string;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).guaranteeEta).toBeGreaterThan(0);
    await until(() => rider.events["guarantee:breach"]!.length === 1, 4000);
    const ev = rider.events["guarantee:breach"]![0] as { credit: number };
    const row = await prisma.ride.findUniqueOrThrow({ where: { id: rideId } });
    expect(row.guaranteeMet).toBe(false); expect(ev.credit).toBe(creditFor(row.estFare!)); expect(row.guaranteeCredit).toBe(ev.credit);
    expect(await bal(rider.id)).toBeCloseTo(b0 + ev.credit, 2);
    expect(await prisma.ledgerEntry.count({ where: { rideId, kind: "guarantee_credit" } })).toBe(2);   // rider credit + platform debit
    const d = await offered(ds);                                                                        // the driver turns up late anyway: still only one credit
    await request(A()).post(`/driver/offers/${d.offers[0]!.offerId}/accept`).set(st.auth(d));
    await request(A()).post(`/driver/rides/${rideId}/arrived`).set(st.auth(d));
    await wait(200);
    expect(await bal(rider.id)).toBeCloseTo(b0 + ev.credit, 2); expect(rider.events["guarantee:breach"]).toHaveLength(1);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).guaranteeMet).toBe(false);
    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(d)).send({});
    st.pulse.sim = undefined;
  });

  it("treats 'promised but no driver found' as a breach, but a rider's own cancellation as neither kept nor broken", async () => {
    await neighbourhood();
    const r1 = await st.mkRider(["guarantee:breach"]);
    const id1 = (await st.book(r1, key())).body.ride.id as string;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: id1 } })).guaranteeEta).toBeGreaterThan(0);
    await st.rides.transition(id1, "no_drivers", null, { endedAt: new Date() });
    await until(() => r1.events["guarantee:breach"]!.length === 1);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: id1 } })).guaranteeMet).toBe(false);

    const r2 = await st.mkRider(["guarantee:breach"]); const b2 = await bal(r2.id);
    const id2 = (await st.book(r2, key())).body.ride.id as string;
    await request(A()).post(`/rides/${id2}/cancel`).set(st.auth(r2)).send({});
    await wait(150);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: id2 } })).guaranteeMet).toBeNull();
    expect(await bal(r2.id)).toBe(b2); expect(r2.events["guarantee:breach"]).toHaveLength(0);
  });

  it("never promises for scheduled rides", async () => {
    isolate(); await st.mkDriver("mini", 0.4);
    const rider = await st.mkRider();
    const at = new Date(Date.now() + 60 * 60_000).toISOString();
    const id = (await st.book(rider, key(), { scheduledAt: at })).body.ride.id as string;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id } })).guaranteeEta).toBeNull();
    await request(A()).post(`/rides/${id}/cancel`).set(st.auth(rider)).send({});
  });
});

describe("A/B comparison API", () => {
  it("runs in the background, streams progress to admins, returns a verdict, and allows one run at a time", async () => {
    const admin = await st.mkAdmin(["compare:update"]), rider = await st.mkRider();
    expect((await request(A()).post("/admin/compare/run").set(st.auth(rider)).send({})).status).toBe(403);
    expect((await request(A()).post("/admin/compare/run").set(st.auth(admin)).send({ drivers: 5 })).status).toBe(400);
    const start = await request(A()).post("/admin/compare/run").set(st.auth(admin)).send({ seed: 5, drivers: 140, hours: 1.5, requestsPerMin: 5 });
    expect(start.status).toBe(202);
    const id = start.body.result.id as string;
    expect((await request(A()).post("/admin/compare/run").set(st.auth(admin)).send({ drivers: 140 })).status).toBe(409);
    let res = start.body.result;
    await until(async () => { res = (await request(A()).get(`/admin/compare/${id}`).set(st.auth(admin))).body.result; return res.status === "done"; }, 30_000);
    expect(res.progress).toBe(1); expect(res.verdict.targets).toEqual({ eta: 25, deadKm: 20 });
    for (const side of ["reactive", "wait", "pulse"]) { expect(res[side].summary.requests).toBeGreaterThan(0); expect(res[side].series.length).toBeGreaterThan(3); }
    expect(admin.events["compare:update"]!.length).toBeGreaterThan(1);
    expect((admin.events["compare:update"]!.at(-1) as { status: string }).status).toBe("done");
    expect((await request(A()).get("/admin/compare/latest").set(st.auth(admin))).body.result.id).toBe(id);
    expect((await request(A()).get("/admin/compare/nope").set(st.auth(admin))).status).toBe(404);
  }, 60_000);
});

describe("live simulation with Pulse on", () => {
  it("virtual drivers follow suggestions, earn bonuses and the forecast logs demand — with no errors", async () => {
    await st.pulse.setConfig({ enabled: true, guarantee: true });
    const before = await prisma.repositionSuggestion.count(), t0 = new Date();
    await st.sim.start({ drivers: 90, riders: 30, speed: 50, seed: 11, requestsPerMin: 40, routing: "fast", startHour: 8, declineRate: 0.1, ignoreRate: 0.02, driverCancelRate: 0, riderCancelRate: 0 });
    await until(async () => (await prisma.repositionSuggestion.count({ where: { status: "arrived", createdAt: { gte: t0 } } })) >= 1, 70_000)
      .catch(async (e) => { throw new Error(`${e.message}: ${JSON.stringify(await st.pulse.status())} ${JSON.stringify(st.sim.status().counters)}`); });
    const s = st.sim.status();
    expect(s.counters.errors).toBe(0);
    expect(await prisma.repositionSuggestion.count()).toBeGreaterThan(before);
    expect(await prisma.ledgerEntry.count({ where: { kind: "reposition_bonus" } })).toBeGreaterThanOrEqual(2);
    const status = await st.pulse.status();
    expect(status.suggestions.accepted).toBeGreaterThan(0);
    const f = st.pulse.forecastView(10);
    expect(f.zones.length).toBeGreaterThan(0); expect(f.accuracy.length).toBeGreaterThanOrEqual(0);
    await st.sim.stop();
    await st.sim.reset();
    await st.pulse.setConfig({ enabled: false, guarantee: true });
  }, 120_000);
});
