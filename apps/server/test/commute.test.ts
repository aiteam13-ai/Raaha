import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { COMMUTE, PLATFORM_FEE_RATE, commuteDates, computePassPrice, destinationPoint, type CommutePassDto, type PassRequest } from "@raaha/shared";
import { prisma } from "../src/db";
import { DEFAULT_PRICING, pricing } from "../src/pricing";
import { startStack, until, wait, D, P, type Actor } from "./stack";

let st: Awaited<ReturnType<typeof startStack>>;
const A = () => st.app;
beforeAll(async () => { st = await startStack(); });
beforeEach(async () => {
  st.clock.now = new Date("2026-12-07T01:30:00Z");                                                              // Monday 07:00 IST
  await prisma.commutePass.updateMany({ where: { status: { in: ["ACTIVE", "PAUSED"] } }, data: { status: "CANCELLED" } });   // earlier tests' passes must not keep auto-booking
  // rides left open by earlier tests would compete for drivers: close them all
  const open = await prisma.ride.findMany({ where: { status: { notIn: ["completed", "cancelled_by_rider", "cancelled_by_driver", "no_drivers", "expired"] } } });
  for (const r of open) { try { await st.rides.cancelByRider(r.id, r.riderId, "test cleanup"); } catch { /* already moving on */ } }
});   // Monday 07:00 IST
afterAll(async () => { await pricing.save({ ...DEFAULT_PRICING, rates: {} }); await st.close(); });

// Monday 7 Dec 2026, IST → UTC helpers. 09:00 IST pickup = 03:30Z; 20:00 IST = 14:30Z.
const at = (day: string, hhmmIst: string) => { const [h, m] = hhmmIst.split(":").map(Number); const d = new Date(`${day}T00:00:00Z`); return new Date(d.getTime() + ((h! * 60 + m!) - 330) * 60_000); };
const setNow = (day: string, hhmm: string) => { st.clock.now = at(day, hhmm); return st.clock.now; };
const isolate = () => { for (const d of st.loc.index.all()) st.loc.setOffline(d.id); };

const body = (over: Partial<PassRequest> & { paymentMethod?: string } = {}) => ({
  home: { lat: P.lat, lng: P.lng, label: "Home, MG Road" }, office: { lat: D.lat, lng: D.lng, label: "Office, Koramangala" },
  daysOfWeek: [1, 2, 3, 4, 5], direction: "ROUND_TRIP", vehicleType: "mini", validFrom: "2026-12-07", periodDays: 14, paymentMethod: "upi", ...over,
});
const buy = async (rider: Actor, over: object = {}) => {
  const r = await request(A()).post("/commute/passes").set(st.auth(rider)).send(body(over));
  if (r.status !== 201) throw new Error(`purchase failed ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.pass as CommutePassDto;
};
const bal = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).walletBalance;
const passRides = (passId: string) => prisma.passRide.findMany({ where: { passId }, orderBy: { pickupAt: "asc" } });
const events = (passId: string, kind: string) => prisma.passEvent.count({ where: { passId, kind } });

describe("quote and purchase", () => {
  it("prices the route from the existing estimator: no booking fee, no surge, 10% off, with savings vs paying per ride", async () => {
    const rider = await st.mkRider();
    const q = (await request(A()).post("/commute/quote").set(st.auth(rider)).send(body())).body.breakdown;
    const days = commuteDates("2026-12-07", "2026-12-20", [1, 2, 3, 4, 5]).length;
    expect(days).toBe(10); expect(q.days).toBe(days); expect(q.rides).toBe(20);
    const expected = computePassPrice({ fareHomeToOffice: q.fareHomeToOffice, fareOfficeToHome: q.fareOfficeToHome, days, direction: "ROUND_TRIP" });
    expect(q.price).toBe(expected.price); expect(q.subtotal).toBe(expected.subtotal); expect(q.discount).toBe(expected.discount);
    expect(q.discountPercent).toBe(COMMUTE.discountPercent);
    // the same trip booked normally costs more (booking fee) than the pass fare
    const normal = (await request(A()).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${D.lat}&dropLng=${D.lng}`).set(st.auth(rider))).body.options.find((o: { vehicleType: string }) => o.vehicleType === "mini").fare.total;
    expect(q.fareHomeToOffice).toBeLessThan(normal); expect(normal - q.fareHomeToOffice).toBeLessThan(8);
    expect(q.payPerRideTotal).toBeGreaterThan(q.price); expect(q.savings).toBe(Math.round(q.payPerRideTotal - q.price)); expect(q.savings).toBeGreaterThan(0);
  });

  it("recalculates when the route, days or direction change", async () => {
    const rider = await st.mkRider();
    const quote = async (over: object) => (await request(A()).post("/commute/quote").set(st.auth(rider)).send(body(over))).body.breakdown;
    const wk = await quote({}), sat = await quote({ daysOfWeek: [1, 2, 3, 4, 5, 6] }), all = await quote({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
    expect([wk.days, sat.days, all.days]).toEqual([10, 12, 14]);
    expect(sat.price).toBeGreaterThan(wk.price); expect(all.price).toBeGreaterThan(sat.price);
    const one = await quote({ direction: "ONE_WAY" }), eve = await quote({ direction: "ONE_WAY", oneWayLeg: "EVENING" });
    expect(one.ridesPerDay).toBe(1); expect(one.rides).toBe(10); expect(one.price).toBeLessThan(wk.price);
    expect(one.subtotal).toBe(one.fareHomeToOffice * 10); expect(eve.subtotal).toBe(eve.fareOfficeToHome * 10);
    const far = await quote({ office: { lat: D.lat - 0.1, lng: D.lng, label: "Far office" } });
    expect(far.fareHomeToOffice).toBeGreaterThan(wk.fareHomeToOffice); expect(far.price).toBeGreaterThan(wk.price);
    const long = await quote({ periodDays: 28 }); expect(long.days).toBe(20); expect(long.price).toBeGreaterThan(wk.price);
  });

  it("validates input and the role", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver("mini", 0.4);
    const post = (b: object, who: Actor = rider) => request(A()).post("/commute/quote").set(st.auth(who)).send(b);
    expect((await post(body({ daysOfWeek: [] }))).status).toBe(400);
    expect((await post(body({ morningWindow: "03:00-04:00" }))).status).toBe(400);
    expect((await post(body({ periodDays: 9 }))).status).toBe(400);
    expect((await post(body({ office: { lat: P.lat + 0.001, lng: P.lng, label: "Next door" } }))).body.error).toMatch(/too close/);
    expect((await post(body({ daysOfWeek: [6], validFrom: "2026-12-08", periodDays: 14 }))).status).toBe(200);           // Saturdays exist in a 14-day span
    expect((await post(body({ validFrom: "2026-12-01" }))).body.error).toMatch(/past/);
    expect((await post(body(), driver)).status).toBe(403);
    expect((await request(A()).post("/commute/quote").send(body())).status).toBe(401);
  });

  it("buys with the wallet or a simulated UPI/card payment; the server, not the client, decides the price", async () => {
    const rider = await st.mkRider();
    expect((await request(A()).post("/commute/passes").set(st.auth(rider)).send(body({ paymentMethod: "wallet" }))).status).toBe(400);   // wallet is empty
    const upi = await buy(rider);
    expect(upi.status).toBe("ACTIVE"); expect(upi.totalRides).toBe(20); expect(upi.ridesRemaining).toBe(20); expect(upi.ridesUsed).toBe(0);
    expect(await bal(rider.id)).toBe(0);                                                                       // simulated gateway never touches the wallet
    expect(upi.savings).toBeGreaterThan(0); expect(upi.validTo).toBe("2026-12-20");
    expect(upi.nextRide).toMatchObject({ date: "2026-12-07", leg: "MORNING", state: "scheduled" });
    // overlapping pass is blocked; a tampered price is ignored
    expect((await request(A()).post("/commute/passes").set(st.auth(rider)).send({ ...body(), price: 1 })).status).toBe(409);

    const rich = await st.mkRider();
    await request(A()).post("/wallet/topup").set(st.auth(rich)).send({ amount: 5000, method: "upi" });
    const w = await buy(rich, { paymentMethod: "wallet", price: 1, discountPercent: 99 });
    expect(await bal(rich.id)).toBe(5000 - w.price); expect(w.discountPercent).toBe(10);
    expect(await prisma.ledgerEntry.count({ where: { kind: "pass_purchase" } })).toBeGreaterThanOrEqual(4);   // rider + platform, twice
  });
});

describe("auto-booking scheduler", () => {
  it("books exactly one fixed-fare ride 30 minutes before each window, never earlier, never twice", async () => {
    isolate();
    const rider = await st.mkRider(["pass:booked"]), pass = await buy(rider);
    setNow("2026-12-07", "07:30"); await st.commuteScheduler.tick();                                            // 90 min before 09:00: too early
    expect(await passRides(pass.id)).toHaveLength(0);
    setNow("2026-12-07", "08:30"); await Promise.all([st.commuteScheduler.tick(), st.commuteScheduler.tick()]); // two concurrent ticks
    await st.commuteScheduler.tick();
    const rows = await passRides(pass.id);
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ date: "2026-12-07", leg: "MORNING", status: "booked" });
    const ride = await prisma.ride.findUniqueOrThrow({ where: { id: rows[0]!.rideId! } });
    expect(ride).toMatchObject({ riderId: rider.id, passId: pass.id, paymentMethod: "pass", surgeMult: 1, status: "requested" });
    expect(ride.estFare).toBe(pass.fareHomeToOffice); expect(ride.scheduledAt!.toISOString()).toBe("2026-12-07T03:30:00.000Z");
    expect(ride.pickupLat).toBeCloseTo(P.lat, 5); expect(ride.dropLat).toBeCloseTo(D.lat, 5);               // morning: home → office
    expect(await prisma.ride.count({ where: { passId: pass.id } })).toBe(1);
    await until(() => rider.events["pass:booked"]!.length === 1);
    expect(rider.events["pass:booked"]![0]).toMatchObject({ passId: pass.id, leg: "MORNING", to: "Office, Koramangala" });
    expect(await events(pass.id, "booked")).toBe(1);
    // the evening leg runs office → home, with its own fare
    setNow("2026-12-07", "19:30"); await st.commuteScheduler.tick();
    const evening = (await passRides(pass.id)).find((r) => r.leg === "EVENING")!;
    const eRide = await prisma.ride.findUniqueOrThrow({ where: { id: evening.rideId! } });
    expect(eRide.pickupLat).toBeCloseTo(D.lat, 5); expect(eRide.dropLat).toBeCloseTo(P.lat, 5); expect(eRide.estFare).toBe(pass.fareOfficeToHome);
    expect(eRide.scheduledAt!.toISOString()).toBe("2026-12-07T14:30:00.000Z");
  });

  it("respects the pass rules: weekdays only, skipped days, paused passes, one-way, other windows", async () => {
    isolate();
    const rider = await st.mkRider(), pass = await buy(rider, { periodDays: 14 });
    const skipped = await request(A()).post(`/commute/passes/${pass.id}/skip`).set(st.auth(rider)).send({ date: "2026-12-08" });
    expect(skipped.status).toBe(200); expect(skipped.body.pass.skippedDates).toEqual(["2026-12-08"]);
    setNow("2026-12-12", "08:30"); await st.commuteScheduler.tick();                                            // a Saturday
    expect(await passRides(pass.id)).toHaveLength(0);
    setNow("2026-12-08", "08:30"); await st.commuteScheduler.tick(); expect(await passRides(pass.id)).toHaveLength(0);
    setNow("2026-12-09", "08:30"); await st.commuteScheduler.tick(); expect(await passRides(pass.id)).toHaveLength(1);
    // pausing stops new bookings and releases the unassigned ride; resuming books it again
    expect((await request(A()).post(`/commute/passes/${pass.id}/pause`).set(st.auth(rider))).body.pass.status).toBe("PAUSED");
    expect((await passRides(pass.id))[0]!.status).toBe("paused");
    setNow("2026-12-10", "08:30"); await st.commuteScheduler.tick(); expect(await passRides(pass.id)).toHaveLength(1);
    expect((await request(A()).post(`/commute/passes/${pass.id}/resume`).set(st.auth(rider))).body.pass.status).toBe("ACTIVE");
    await st.commuteScheduler.tick(); expect((await passRides(pass.id)).filter((r) => r.status === "booked")).toHaveLength(1);
    // a Saturday pass books on Saturday
    const sat = await st.mkRider(); const p2 = await buy(sat, { daysOfWeek: [6], validFrom: "2026-12-12", direction: "ONE_WAY" });
    setNow("2026-12-12", "08:30"); await st.commuteScheduler.tick();
    expect((await passRides(p2.id)).map((r) => r.leg)).toEqual(["MORNING"]);                                    // one-way = no evening ride
    setNow("2026-12-12", "19:30"); await st.commuteScheduler.tick(); expect(await passRides(p2.id)).toHaveLength(1);
  });

  it("a pass ride waiting for its window doesn't stop the rider booking an ordinary ride", async () => {
    isolate(); await st.mkDriver("mini", 0.4);
    const rider = await st.mkRider(), pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    expect(await passRides(pass.id)).toHaveLength(1);
    const normal = await st.book(rider, `pass-normal-${Date.now()}`);
    expect(normal.status).toBe(201);
    await request(A()).post(`/rides/${normal.body.ride.id}/cancel`).set(st.auth(rider)).send({});
  });
});

describe("fixed fare, whatever the demand", () => {
  it("ignores surge, distance driven and cancellation fees; the driver is paid the normal rate and RAAHA records the discount as subsidy", async () => {
    isolate();
    await pricing.save({ ...DEFAULT_PRICING, manualSurge: 2.0, rates: {} });                                    // heavy surge
    const rider = await st.mkRider(["ride:status"]), driver = await st.mkDriver("mini", 0.5);
    const pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const surged = (await request(A()).get(`/fare/estimate?pickupLat=${P.lat}&pickupLng=${P.lng}&dropLat=${D.lat}&dropLng=${D.lng}`).set(st.auth(rider))).body.options.find((o: { vehicleType: string }) => o.vehicleType === "mini").fare;
    expect(surged.surgeMult).toBe(2);                                                                            // ordinary rides pay 2×…
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).estFare).toBe(pass.fareHomeToOffice); // …the pass ride doesn't

    await st.rides.activateDue(at("2026-12-07", "08:55"));                                                       // matching starts 10 min before pickup
    await until(() => driver.offers.length > 0);
    await request(A()).post(`/driver/offers/${driver.offers[0]!.offerId}/accept`).set(st.auth(driver));
    const otp = (await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).otp!;
    await request(A()).post(`/driver/rides/${rideId}/arrived`).set(st.auth(driver));
    await request(A()).post(`/driver/rides/${rideId}/start`).set(st.auth(driver)).send({ otp });
    for (let i = 1; i <= 8; i++) { const p = destinationPoint(P, 90, i * 0.5); driver.sock.emit("driver:location", { lat: p.lat, lng: p.lng, speed: 9 }); await wait(10); }   // drove ~4 km
    const wallet0 = await bal(rider.id), driverWallet0 = await bal(driver.id);
    const end = await request(A()).post(`/driver/rides/${rideId}/end`).set(st.auth(driver));
    expect(end.body.ride.finalFare).toBe(pass.fareHomeToOffice);                                                 // fixed, whatever the meter says
    await until(async () => (await prisma.payment.findUnique({ where: { rideId } })) !== null);

    const pay = (await prisma.payment.findUnique({ where: { rideId } }))!;
    const F = pass.fareHomeToOffice, fee = Math.round(F * PLATFORM_FEE_RATE * 100) / 100;
    expect(pay).toMatchObject({ method: "pass", amount: F, platformFee: fee });
    expect(pay.driverEarning).toBeCloseTo(F - fee, 2);                                                           // exactly what a normal ride on this fare pays
    expect(pay.subsidy).toBeCloseTo((F * COMMUTE.discountPercent) / 100, 2);
    expect(await bal(driver.id)).toBeCloseTo(driverWallet0 + pay.driverEarning, 2);                              // driver is credited in full
    expect(await bal(rider.id)).toBe(wallet0);                                                                   // the rider pays nothing extra: the pass covers it
    const sub = await prisma.ledgerEntry.findFirst({ where: { rideId, kind: "pass_subsidy" } });
    expect(sub!.amount).toBeCloseTo(-pay.subsidy, 2); expect(sub!.userId).toBeNull();                            // platform cost, recorded as subsidy
    const earnings = (await request(A()).get("/driver/earnings").set(st.auth(driver))).body;
    expect(earnings.today.passRides).toBe(1); expect(earnings.today.subsidy).toBeCloseTo(pay.subsidy, 2); expect(earnings.today.net).toBeCloseTo(F - fee, 1);
    expect((await passRides(pass.id))[0]!.status).toBe("completed");
    expect((await request(A()).get(`/commute/passes`).set(st.auth(rider))).body.passes[0].ridesUsed).toBe(1);
    await pricing.save({ ...DEFAULT_PRICING, rates: {} });
  });

  it("rider can cancel a pass ride at any stage without a fee", async () => {
    isolate();
    const rider = await st.mkRider(), driver = await st.mkDriver("mini", 0.5), pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    await st.rides.activateDue(at("2026-12-07", "08:55"));
    await until(() => driver.offers.length > 0);
    await request(A()).post(`/driver/offers/${driver.offers[0]!.offerId}/accept`).set(st.auth(driver));
    await prisma.ride.update({ where: { id: rideId }, data: { acceptedAt: new Date(Date.now() - 20 * 60_000) } });   // well past the normal grace window
    const c = await request(A()).post(`/rides/${rideId}/cancel`).set(st.auth(rider)).send({});
    expect(c.body.ride.cancelFee).toBe(0); expect(await bal(rider.id)).toBe(0);
  });
});

describe("guaranteed ride: escalation, priority, notification, miss log", () => {
  it("5 minutes before pickup with no driver: widens the search, boosts priority, notifies, logs; then tells the rider who's coming", async () => {
    isolate();
    const far = await st.mkDriver("mini", 6, []);                                                                // 6 km away: outside the normal 4 km search
    const rider = await st.mkRider(["pass:escalated", "pass:driver_assigned", "pass:late"]), pass = await buy(rider);
    // control: an ordinary ride from the same spot never reaches that driver
    const other = await st.mkRider(), control = await st.book(other, `ctl-${Date.now()}`);
    await wait(250); expect(far.offers).toHaveLength(0);
    await request(A()).post(`/rides/${control.body.ride.id}/cancel`).set(st.auth(other)).send({});

    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status).toBe("requested");
    setNow("2026-12-07", "08:56"); await st.commuteScheduler.tick();                                             // 4 minutes before pickup, nobody assigned
    const row = (await passRides(pass.id))[0]!;
    expect(row.escalatedAt).not.toBeNull();
    expect(await events(pass.id, "guarantee_escalated")).toBe(1);
    await until(() => rider.events["pass:escalated"]!.length === 1);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status).not.toBe("requested");       // now matching
    await until(() => far.offers.length === 1, 3000);                                                            // the widened radius found the 6 km driver
    expect(far.offers[0]!.rideId).toBe(rideId);

    await st.commuteScheduler.tick();                                                                            // a second tick must not escalate again
    expect(await events(pass.id, "guarantee_escalated")).toBe(1);

    await request(A()).post(`/driver/offers/${far.offers[0]!.offerId}/accept`).set(st.auth(far));
    await until(() => rider.events["pass:driver_assigned"]!.length === 1);
    const n = rider.events["pass:driver_assigned"]![0] as { driver: { name: string; plate: string }; otp: string; rideId: string };
    expect(n.driver.name).toMatch(/Driver/); expect(n.driver.plate).toMatch(/KA05PP/); expect(n.otp).toMatch(/^\d{4}$/); expect(n.rideId).toBe(rideId);
    expect(await events(pass.id, "driver_assigned")).toBe(1);
    setNow("2026-12-07", "09:05"); await st.commuteScheduler.tick();
    expect(await events(pass.id, "guarantee_missed")).toBe(0);                                                   // a driver was assigned: no miss
    const today = (await request(A()).get("/commute/today").set(st.auth(rider))).body;
    expect(today.rides.find((r: { leg: string }) => r.leg === "MORNING")).toMatchObject({ state: "driver_assigned", driver: { plate: expect.stringMatching(/KA05PP/) }, escalated: true });
    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(far)).send({});
  });

  it("logs every guarantee miss exactly once, marks the ride missed, and doesn't spend a pass ride", async () => {
    isolate();
    const rider = await st.mkRider(["pass:missed", "pass:late"]), pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    setNow("2026-12-07", "08:56"); await st.commuteScheduler.tick();
    expect(await events(pass.id, "guarantee_escalated")).toBe(1); expect(await events(pass.id, "guarantee_missed")).toBe(0);
    setNow("2026-12-07", "09:01"); await st.commuteScheduler.tick();                                             // pickup time has passed, still nobody
    expect(await events(pass.id, "guarantee_missed")).toBe(1);
    await until(() => rider.events["pass:late"]!.length === 1);
    setNow("2026-12-07", "09:03"); await st.commuteScheduler.tick();
    expect(await events(pass.id, "guarantee_missed")).toBe(1);                                                   // never logged twice
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    await st.rides.transition(rideId, "no_drivers", null, { endedAt: new Date() });                              // the search finally gives up
    await until(async () => (await passRides(pass.id))[0]!.status === "missed");
    await until(() => rider.events["pass:missed"]!.length === 1);
    expect(await events(pass.id, "guarantee_missed")).toBe(1);
    expect((await request(A()).get("/commute/passes").set(st.auth(rider))).body.passes[0].ridesUsed).toBe(0);
  });

  it("an escalated pass ride beats an ordinary ride to the last nearby driver", async () => {
    isolate(); const prev = st.dispatch.opts.batchMs; st.dispatch.opts.batchMs = 400;                            // let both rides land in one matching batch
    const driver = await st.mkDriver("mini", 1.5);
    const rider = await st.mkRider(), pass = await buy(rider), other = await st.mkRider();
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    setNow("2026-12-07", "08:56"); await st.commuteScheduler.tick();                                             // escalates → searching, priority
    const normal = await st.book(other, `prio-${Date.now()}`);
    await until(() => driver.offers.length > 0, 4000);
    expect(driver.offers[0]!.rideId).toBe(rideId);
    await request(A()).post(`/rides/${normal.body.ride.id}/cancel`).set(st.auth(other)).send({});
    await request(A()).post(`/rides/${rideId}/cancel`).set(st.auth(rider)).send({});
    st.dispatch.opts.batchMs = prev;
  });

  it("re-books at priority when the assigned driver cancels", async () => {
    isolate();
    const d1 = await st.mkDriver("mini", 0.5), rider = await st.mkRider(["pass:escalated"]), pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const first = (await passRides(pass.id))[0]!.rideId!;
    setNow("2026-12-07", "08:56"); await st.commuteScheduler.tick();
    await until(() => d1.offers.length > 0);
    await request(A()).post(`/driver/offers/${d1.offers[0]!.offerId}/accept`).set(st.auth(d1));
    isolate(); const d2 = await st.mkDriver("mini", 0.8);
    await request(A()).post(`/driver/rides/${first}/cancel`).set(st.auth(d1)).send({ reason: "flat tyre" });
    await until(async () => (await passRides(pass.id))[0]!.rideId !== first);
    const second = (await passRides(pass.id))[0]!.rideId!;
    expect(await events(pass.id, "rebooked")).toBe(1);
    await until(() => d2.offers.length > 0, 3000);
    expect(d2.offers[0]!.rideId).toBe(second);
    await request(A()).post(`/rides/${second}/cancel`).set(st.auth(rider)).send({});
  });
});

describe("rider controls: skip, pause, cancel, expiry, renewal", () => {
  it("skips a day (releasing its booked ride) but not once a driver is on the way", async () => {
    isolate();
    const driver = await st.mkDriver("mini", 0.5), rider = await st.mkRider(), pass = await buy(rider);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    const sk = (date: string) => request(A()).post(`/commute/passes/${pass.id}/skip`).set(st.auth(rider)).send({ date });
    expect((await sk("2026-12-12")).status).toBe(400);                                                           // a Saturday: not a commute day
    expect((await sk("2026-12-30")).status).toBe(400);                                                           // outside the period
    await st.rides.activateDue(at("2026-12-07", "08:55")); await until(() => driver.offers.length > 0);
    await request(A()).post(`/driver/offers/${driver.offers[0]!.offerId}/accept`).set(st.auth(driver));
    expect((await sk("2026-12-07")).status).toBe(409);                                                           // driver already on the way
    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(driver)).send({});
    const ok = await sk("2026-12-09"); expect(ok.status).toBe(200);
    expect((await sk("2026-12-09")).status).toBe(409);                                                           // already skipped
    expect((await request(A()).post(`/commute/passes/${pass.id}/unskip`).set(st.auth(rider)).send({ date: "2026-12-09" })).body.pass.skippedDates).toEqual([]);
    const other = await st.mkRider();
    expect((await request(A()).post(`/commute/passes/${pass.id}/pause`).set(st.auth(other))).status).toBe(404);   // never someone else's pass
  });

  it("cancelling refunds the unused rides to the wallet and releases booked trips", async () => {
    isolate();
    const rider = await st.mkRider();
    await request(A()).post("/wallet/topup").set(st.auth(rider)).send({ amount: 5000, method: "upi" });
    const pass = await buy(rider, { paymentMethod: "wallet" });
    const after = await bal(rider.id);
    setNow("2026-12-07", "08:30"); await st.commuteScheduler.tick();
    const rideId = (await passRides(pass.id))[0]!.rideId!;
    const c = (await request(A()).post(`/commute/passes/${pass.id}/cancel`).set(st.auth(rider))).body.pass;
    expect(c.status).toBe("CANCELLED");
    const refund = (await prisma.commutePass.findUniqueOrThrow({ where: { id: pass.id } })).refundAmount;
    expect(refund).toBe(Math.round((pass.price / pass.totalRides) * pass.totalRides));                           // nothing used yet → everything back
    expect(await bal(rider.id)).toBeCloseTo(after + refund, 2);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).status).toBe("cancelled_by_rider");
    expect((await request(A()).post(`/commute/passes/${pass.id}/cancel`).set(st.auth(rider))).status).toBe(409);
    expect((await request(A()).post(`/commute/passes/${pass.id}/resume`).set(st.auth(rider))).status).toBe(409);
    setNow("2026-12-08", "08:30"); await st.commuteScheduler.tick(); expect(await prisma.ride.count({ where: { passId: pass.id } })).toBe(1);   // nothing new is booked
    const stillBuyable = await buy(rider, { paymentMethod: "upi", validFrom: "2026-12-08" });                                 // and the slot is free again
    expect(stillBuyable.status).toBe("ACTIVE");
  });

  it("shows today's rides and the next pickup", async () => {
    isolate();
    const rider = await st.mkRider(), pass = await buy(rider);
    setNow("2026-12-07", "08:00");
    let t = (await request(A()).get("/commute/today").set(st.auth(rider))).body;
    expect(t.date).toBe("2026-12-07"); expect(t.passes).toBe(1);
    expect(t.rides.map((r: { leg: string }) => r.leg)).toEqual(["MORNING", "EVENING"]);
    expect(t.next).toMatchObject({ leg: "MORNING", passId: pass.id, from: "Home, MG Road", to: "Office, Koramangala" });
    setNow("2026-12-07", "21:30");                                                                               // after both rides: next is tomorrow morning
    t = (await request(A()).get("/commute/today").set(st.auth(rider))).body;
    expect(t.next).toMatchObject({ date: "2026-12-08", leg: "MORNING" });
    expect((await request(A()).get("/commute/today").set(st.auth(await st.mkRider()))).body).toMatchObject({ passes: 0, rides: [], next: null });
  });

  it("expires after the last day, can be renewed once, and renewals show up in retention", async () => {
    isolate();
    const rider = await st.mkRider(), pass = await buy(rider);
    setNow("2026-12-21", "08:00"); await st.commuteScheduler.tick();
    const list = (await request(A()).get("/commute/passes").set(st.auth(rider))).body.passes as CommutePassDto[];
    expect(list[0]).toMatchObject({ status: "EXPIRED", renewable: true });
    expect(await events(pass.id, "expired")).toBe(1);
    expect((await request(A()).post(`/commute/passes/${pass.id}/renew`).set(st.auth(rider)).send({ paymentMethod: "upi" })).status).toBe(201);
    const passes = (await request(A()).get("/commute/passes").set(st.auth(rider))).body.passes as CommutePassDto[];
    expect(passes).toHaveLength(2);
    const renewed = passes.find((p) => p.id !== pass.id)!;
    expect(renewed.validFrom).toBe("2026-12-22"); expect(renewed.status).toBe("ACTIVE");
    expect((await prisma.commutePass.findUniqueOrThrow({ where: { id: renewed.id } })).renewedFromId).toBe(pass.id);
    expect((await request(A()).post(`/commute/passes/${pass.id}/renew`).set(st.auth(rider)).send({ paymentMethod: "upi" })).status).toBe(409);
    expect((await request(A()).get("/admin/commute/stats").set(st.auth(await st.mkAdmin()))).body.renewals.renewed).toBeGreaterThanOrEqual(1);
  });
});

describe("matcher hints from upcoming pass pickups", () => {
  it("keeps scarce idle drivers near a pass pickup free for it, but never penalises the pass ride itself", async () => {
    isolate();
    const near = await st.mkDriver("mini", 0.4), rider = await st.mkRider(); await buy(rider);
    setNow("2026-12-07", "08:50"); await st.commuteScheduler.tick();                                             // pickup is 10 min away: inside the 15-minute look-ahead
    expect(st.commuteScheduler.upcomingPickups()).toHaveLength(1);
    expect(st.commuteScheduler.upcomingPickups()[0]!.pickup).toMatchObject({ lat: P.lat, lng: P.lng });
    expect(st.commuteScheduler.reservePenalty(destinationPoint(P, 0, 0.4))).toBe(COMMUTE.hints.reservePenalty);
    expect(st.commuteScheduler.reservePenalty(destinationPoint(P, 0, 4))).toBe(0);                               // far away: free to use
    for (let i = 0; i < COMMUTE.hints.scarcityDrivers; i++) await st.mkDriver("mini", 0.3 + i * 0.1);             // plenty of drivers → no reserve needed
    expect(st.commuteScheduler.reservePenalty(destinationPoint(P, 0, 0.4))).toBe(0);
    setNow("2026-12-07", "07:00"); await st.commuteScheduler.tick();                                             // nothing due soon
    expect(st.commuteScheduler.upcomingPickups()).toHaveLength(0);
    expect(st.commuteScheduler.reservePenalty(destinationPoint(P, 0, 0.4))).toBe(0);
    void near;
  });

  it("RAAHA Predict pre-positions an idle driver toward an upcoming pass pickup", async () => {
    isolate();
    await st.pulse.setConfig({ enabled: true, guarantee: true });
    const driver = await st.mkDriver("mini", 0, ["reposition:suggest"]);
    const p = destinationPoint(P, 90, 2.4); driver.sock.emit("driver:location", { lat: p.lat, lng: p.lng, heading: 0, speed: 0 });
    await until(() => Math.abs(st.loc.index.get(driver.id)!.lng - p.lng) < 1e-6);
    const rider = await st.mkRider(); await buy(rider);
    setNow("2026-12-07", "08:50"); await st.commuteScheduler.tick();
    st.pulse.reseed(0.1); st.pulse.clock = () => Date.UTC(2026, 0, 5, 3, 0);                                      // a quiet hour: only the pass pickup creates demand
    await st.pulse.step();
    await until(() => driver.events["reposition:suggest"]!.length === 1);
    const tip = driver.events["reposition:suggest"]![0] as { to: { lat: number; lng: number } };
    expect(Math.hypot((tip.to.lat - P.lat) * 111, (tip.to.lng - P.lng) * 108)).toBeLessThan(1.5);
    st.pulse.clock = () => Date.now(); await st.pulse.setConfig({ enabled: false, guarantee: true });
  });
});

describe("admin: pass analytics", () => {
  it("reports revenue vs pay-per-ride, usage, subsidy, retention and guarantee misses; admins only", async () => {
    const admin = await st.mkAdmin(), rider = await st.mkRider();
    expect((await request(A()).get("/admin/commute/stats").set(st.auth(rider))).status).toBe(403);
    const s = (await request(A()).get("/admin/commute/stats").set(st.auth(admin))).body;
    expect(s.passes.total).toBeGreaterThan(5); expect(s.passes.total).toBe(s.passes.active + s.passes.paused + s.passes.expired + s.passes.cancelled);
    expect(s.revenue).toBeGreaterThan(0); expect(s.payPerRideEquivalent).toBeGreaterThan(s.revenue);              // a pass costs the rider less than paying per ride
    expect(s.revenuePerPass).toBe(Math.round(s.revenue / s.passes.total)); expect(s.equivalentPerPass).toBe(Math.round(s.payPerRideEquivalent / s.passes.total));
    expect(s.rides.completed).toBeGreaterThanOrEqual(1); expect(s.rides.perPass).toBeGreaterThan(0); expect(s.rides.booked).toBeGreaterThan(s.rides.completed);
    expect(s.subsidySpent).toBeGreaterThan(0);
    expect(s.guarantee.escalations).toBeGreaterThanOrEqual(3); expect(s.guarantee.misses).toBeGreaterThanOrEqual(1);
    expect(s.guarantee.recent.length).toBeGreaterThan(0); expect(["guarantee_escalated", "guarantee_missed"]).toContain(s.guarantee.recent[0].kind);
    expect(s.renewals.eligible).toBeGreaterThanOrEqual(1); expect(s.renewals.rate).toBeGreaterThan(0);
  });
});
