import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PLATFORM_FEE_RATE, type SosDto } from "@raaha/shared";
import { prisma } from "../src/db";
import { rollingAverage } from "../src/feedback";
import { maskNumbers, SHARE_GRACE_MS } from "../src/safety";
import { startStack, until, wait, P, type Actor } from "./stack";

let st: Awaited<ReturnType<typeof startStack>>;
const A = () => st.app;
const bal = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).walletBalance;
let k = 0;
const key = () => `p5-key-${String(++k).padStart(5, "0")}`;

beforeAll(async () => { st = await startStack(); });
afterAll(async () => { await st.close(); });

describe("pure helpers", () => {
  it("rolling average is damped by a prior and moves toward the new rating", () => {
    expect(rollingAverage(4.8, 0, 1)).toBeCloseTo((4.8 * 5 + 1) / 6, 2);
    expect(rollingAverage(4.8, 100, 1)).toBeGreaterThan(rollingAverage(4.8, 0, 1)); // established drivers move less
    expect(rollingAverage(4, 10, 5)).toBeGreaterThan(4);
  });
  it("masks phone numbers but leaves normal text alone", () => {
    expect(maskNumbers("call me on +91 98765 43210 ok")).toBe("call me on •••• (number hidden) ok");
    expect(maskNumbers("I'm at gate 4, wearing blue")).toBe("I'm at gate 4, wearing blue");
  });
});

describe("payments & ledger", () => {
  it("cash trip: platform fee is debited from the driver, rider wallet untouched", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "cash" });
    const p = (await prisma.payment.findUnique({ where: { rideId } }))!;
    expect(p.status).toBe("paid");
    expect(p.platformFee).toBeCloseTo(p.amount * PLATFORM_FEE_RATE, 1);
    expect(p.platformFee + p.driverEarning).toBeCloseTo(p.amount, 1);
    expect(await bal(rider.id)).toBe(0);
    expect(await bal(driver.id)).toBeCloseTo(-p.platformFee, 2); // owes the platform its cut of cash fares
  });

  it("wallet trip: rider debited, driver credited (fare − fee), platform fee recorded, ledger reconciles", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    expect((await request(A()).post("/wallet/topup").set(st.auth(rider)).send({ amount: 500, method: "upi" })).body.balance).toBe(500);
    const rideId = await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "wallet" });
    const p = (await prisma.payment.findUnique({ where: { rideId } }))!;
    expect(await bal(rider.id)).toBeCloseTo(500 - p.amount, 2);
    expect(await bal(driver.id)).toBeCloseTo(p.driverEarning, 2);
    // every user's balance equals the sum of their balance-affecting ledger lines
    for (const id of [rider.id, driver.id]) {
      const sum = (await prisma.ledgerEntry.findMany({ where: { userId: id, affectsBalance: true } })).reduce((s, e) => s + e.amount, 0);
      expect(sum).toBeCloseTo(await bal(id), 2);
    }
    const platform = (await prisma.ledgerEntry.findMany({ where: { rideId, userId: null } })).reduce((s, e) => s + e.amount, 0);
    expect(platform).toBeCloseTo(p.platformFee, 2);
  });

  it("upi trip: gateway is simulated (wallet untouched) but driver is credited", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "upi" });
    const p = (await prisma.payment.findUnique({ where: { rideId } }))!;
    expect(await bal(rider.id)).toBe(0);
    expect(await bal(driver.id)).toBeCloseTo(p.driverEarning, 2);
  });

  it("settlement is idempotent", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "completed");
    const before = await prisma.ledgerEntry.count({ where: { rideId } });
    await Promise.all([st.payments.settleRide(rideId), st.payments.settleRide(rideId), st.payments.reconcile()]);
    expect(await prisma.ledgerEntry.count({ where: { rideId } })).toBe(before);
    expect(await prisma.payment.count({ where: { rideId } })).toBe(1);
  });

  it("validates top-ups and requires the passenger role", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    expect((await request(A()).post("/wallet/topup").set(st.auth(rider)).send({ amount: 10, method: "upi" })).status).toBe(400);
    expect((await request(A()).post("/wallet/topup").set(st.auth(rider)).send({ amount: 100, method: "cash" })).status).toBe(400);
    expect((await request(A()).post("/wallet/topup").set(st.auth(driver)).send({ amount: 100, method: "upi" })).status).toBe(403);
    expect((await request(A()).post("/wallet/topup").send({ amount: 100, method: "upi" })).status).toBe(401);
  });

  it("charges the late-cancellation fee to the rider and credits the driver", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "accepted");
    await prisma.ride.update({ where: { id: rideId }, data: { acceptedAt: new Date(Date.now() - 10 * 60_000) } }); // past the grace window
    const c = await request(A()).post(`/rides/${rideId}/cancel`).set(st.auth(rider)).send({});
    expect(c.body.ride.cancelFee).toBe(30);
    expect(await bal(rider.id)).toBe(-30);
    expect(await bal(driver.id)).toBeCloseTo(30 * (1 - PLATFORM_FEE_RATE), 2);
    await request(A()).post(`/rides/${rideId}/cancel`).set(st.auth(rider)).send({}); // second cancel is rejected, never double-charges
    expect(await bal(rider.id)).toBe(-30);
  });

  it("driver earnings summary and wallet endpoints", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "upi" });
    const e = (await request(A()).get("/driver/earnings").set(st.auth(driver))).body;
    expect(e.today.trips).toBe(1);
    expect(e.today.net).toBeCloseTo(e.today.gross - e.today.fees, 1);
    expect(e.total.trips).toBe(1);
    expect((await request(A()).get("/driver/earnings").set(st.auth(rider))).status).toBe(403);
    const w = (await request(A()).get("/wallet").set(st.auth(driver))).body;
    expect(w.entries.some((x: { kind: string }) => x.kind === "driver_earning")).toBe(true);
  });
});

describe("ratings, tips, history, receipts", () => {
  let rider: Actor, driver: Actor, rideId: string;
  beforeAll(async () => {
    rider = await st.mkRider(); driver = await st.mkDriver();
    await request(A()).post("/wallet/topup").set(st.auth(rider)).send({ amount: 1000, method: "card" });
    rideId = await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "wallet" });
    await prisma.ride.update({ where: { id: rideId }, data: { pickupAddress: "<b>MG</b> Road & Co", dropAddress: "Koramangala" } });
  });
  const rate = (a: Actor, id: string, body: object) => request(A()).post(`/rides/${id}/rate`).set(st.auth(a)).send(body);

  it("rider rates the driver with tags and a tip; averages update; duplicates are rejected", async () => {
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: driver.id } })).rating;
    const walletBefore = await bal(rider.id);
    expect((await rate(rider, rideId, { stars: 1, tags: ["Unknown tag"] })).status).toBe(400);
    expect((await rate(rider, rideId, { stars: 6 })).status).toBe(400);
    const ok = await rate(rider, rideId, { stars: 2, tags: ["Polite", "On time"], comment: "ok ride", tip: 20 });
    expect(ok.status).toBe(201);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: driver.id } });
    expect(after.rating).toBeCloseTo(rollingAverage(before, 0, 2), 2);
    expect(after.ratingCount).toBe(1);
    expect(await bal(rider.id)).toBeCloseTo(walletBefore - 20, 2); // wallet tip
    expect((await prisma.ride.findUniqueOrThrow({ where: { id: rideId } })).tip).toBe(20);
    expect((await rate(rider, rideId, { stars: 5 })).status).toBe(409);
  });
  it("driver rates the rider (no tipping), strangers can't rate, in-progress rides can't be rated", async () => {
    expect((await rate(driver, rideId, { stars: 5, tip: 10 })).status).toBe(400);
    expect((await rate(driver, rideId, { stars: 4, tags: ["On time at pickup"] })).status).toBe(201);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: rider.id } })).ratingCount).toBe(1);
    const stranger = await st.mkRider();
    expect((await rate(stranger, rideId, { stars: 5 })).status).toBe(404);
    const r2 = await st.mkRider(), d2 = await st.mkDriver();
    const live = await st.rideUntil(r2, d2, key(), "in_progress");
    expect((await rate(r2, live, { stars: 5 })).status).toBe(409);
    await request(A()).post(`/driver/rides/${live}/end`).set(st.auth(d2));
  });
  it("rating window closes after 3 days", async () => {
    const r = await st.mkRider(), d = await st.mkDriver();
    const id = await st.rideUntil(r, d, key(), "completed");
    await prisma.ride.update({ where: { id }, data: { endedAt: new Date(Date.now() - 5 * 86_400_000) } });
    expect((await rate(r, id, { stars: 5 })).status).toBe(409);
  });
  it("cash tips don't move wallet money", async () => {
    const r = await st.mkRider(), d = await st.mkDriver();
    const id = await st.rideUntil(r, d, key(), "completed", { paymentMethod: "cash" });
    const b0 = await bal(d.id);
    await rate(r, id, { stars: 5, tip: 10 });
    expect(await bal(d.id)).toBeCloseTo(b0, 2);
    expect((await prisma.ride.findUniqueOrThrow({ where: { id } })).tip).toBe(10);
  });

  it("history lists finished rides with filters, counterpart, rated flag and pagination", async () => {
    const h = (await request(A()).get("/rides/history").set(st.auth(rider))).body;
    expect(h.items[0]).toMatchObject({ id: rideId, status: "completed", rated: true, tip: 20 });
    expect(h.items[0].counterpart.name).toMatch(/Driver/);
    expect((await request(A()).get("/rides/history?status=cancelled").set(st.auth(rider))).body.items).toHaveLength(0);
    expect((await request(A()).get("/rides/history?q=koramangala").set(st.auth(rider))).body.items).toHaveLength(1);
    expect((await request(A()).get("/rides/history?q=nowhere").set(st.auth(rider))).body.items).toHaveLength(0);
    // pagination: make a second finished ride and page by 1
    const second = await st.rideUntil(rider, driver, key(), "completed", { paymentMethod: "wallet" });
    const p1 = (await request(A()).get("/rides/history?limit=1").set(st.auth(rider))).body;
    expect(p1.items).toHaveLength(1); expect(p1.items[0].id).toBe(second); expect(p1.nextBefore).toBeTruthy();
    const p2 = (await request(A()).get(`/rides/history?limit=1&before=${encodeURIComponent(p1.nextBefore)}`).set(st.auth(rider))).body;
    expect(p2.items[0].id).toBe(rideId); expect(p2.nextBefore).toBeNull();
    const dh = (await request(A()).get("/driver/rides/history").set(st.auth(driver))).body;
    expect(dh.items.length).toBe(2);
    expect((await request(A()).get("/rides/history").set(st.auth(driver))).status).toBe(403);
  });
  it("detail shows itemised fare, recorded path and rating state — only to participants", async () => {
    const d = (await request(A()).get(`/rides/${rideId}/detail`).set(st.auth(rider))).body;
    expect(d.fare.reduce((s: number, l: { amount: number }) => s + l.amount, 0)).toBeCloseTo(d.ride.finalFare, 0);
    expect(d.trace.length).toBeGreaterThan(2);
    expect(d.myRating.stars).toBe(2); expect(d.canRate).toBe(false);
    expect(d.payment.platformFee).toBeUndefined();            // riders don't see the platform's cut
    const dd = (await request(A()).get(`/rides/${rideId}/detail`).set(st.auth(driver))).body;
    expect(dd.payment.driverEarning).toBeGreaterThan(0);
    expect(dd.ride.otp).toBeUndefined();
    expect((await request(A()).get(`/rides/${rideId}/detail`).set(st.auth(await st.mkRider()))).status).toBe(404);
  });

  it("receipts: HTML is escaped, PDF is a real PDF, only the owner can fetch", async () => {
    const html = await request(A()).get(`/rides/${rideId}/receipt`).set(st.auth(rider));
    expect(html.status).toBe(200); expect(html.type).toBe("text/html");
    expect(html.text).toContain("&lt;b&gt;MG&lt;/b&gt; Road &amp; Co");
    expect(html.text).not.toContain("<b>MG</b>");
    expect(html.text).toContain("Total (wallet)");
    const pdf = await request(A()).get(`/rides/${rideId}/receipt?format=pdf`).set(st.auth(rider)).buffer(true).parse((res, cb) => { const c: Buffer[] = []; res.on("data", (x: Buffer) => c.push(x)); res.on("end", () => cb(null, Buffer.concat(c))); });
    expect(pdf.type).toBe("application/pdf");
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await request(A()).get(`/rides/${rideId}/receipt`).set(st.auth(await st.mkRider()))).status).toBe(404);
    expect((await request(A()).get(`/rides/${rideId}/receipt`).set(st.auth(driver))).status).toBe(403);
    const r3 = await st.mkRider(), d3 = await st.mkDriver();
    const live = await st.rideUntil(r3, d3, key(), "accepted");
    expect((await request(A()).get(`/rides/${live}/receipt`).set(st.auth(r3))).status).toBe(409);
    await request(A()).post(`/driver/rides/${live}/cancel`).set(st.auth(d3)).send({});
  });
});

describe("safety: SOS, share link, contacts, chat", () => {
  it("SOS reaches the admin console in under a second and notifies trusted contacts", async () => {
    const admin = await st.mkAdmin(["sos:raised", "sos:resolved"]);
    const rider = await st.mkRider(), driver = await st.mkDriver();
    await request(A()).post("/contacts").set(st.auth(rider)).send({ name: "Mum", phone: "+919811112222" });
    const rideId = await st.rideUntil(rider, driver, key(), "in_progress");
    const t0 = Date.now();
    const res = await request(A()).post(`/rides/${rideId}/sos`).set(st.auth(rider)).send({ note: "driver is off route" });
    expect(res.status).toBe(201);
    await until(() => admin.events["sos:raised"]!.length === 1, 1000);
    expect(Date.now() - t0).toBeLessThan(1000);
    const sos = admin.events["sos:raised"]![0] as SosDto;
    expect(sos).toMatchObject({ rideId, status: "open", note: "driver is off route" });
    expect(sos.raisedBy.role).toBe("passenger");
    expect(sos.lat).not.toBeNull();                        // last known driver position is attached
    expect(sos.trip.driver).toMatch(/Driver/);
    expect(res.body.sos.notified).toEqual(["Mum"]);
    // admin can list and resolve; others can't
    expect((await request(A()).get("/admin/sos").set(st.auth(admin))).body.sos[0].id).toBe(sos.id);
    expect((await request(A()).get("/admin/sos").set(st.auth(rider))).status).toBe(403);
    expect((await request(A()).post(`/admin/sos/${sos.id}/resolve`).set(st.auth(admin))).body.sos.status).toBe("resolved");
    await until(() => admin.events["sos:resolved"]!.length === 1);
    // drivers can raise one too; strangers can't; finished rides can't
    expect((await request(A()).post(`/rides/${rideId}/sos`).set(st.auth(driver)).send({})).status).toBe(201);
    expect((await request(A()).post(`/rides/${rideId}/sos`).set(st.auth(await st.mkRider())).send({})).status).toBe(404);
    await request(A()).post(`/driver/rides/${rideId}/end`).set(st.auth(driver));
    expect((await request(A()).post(`/rides/${rideId}/sos`).set(st.auth(rider)).send({})).status).toBe(409);
  });

  it("share link: public read-only view, no PII, revocable and expiring", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "in_progress");
    const made = await request(A()).post(`/rides/${rideId}/share`).set(st.auth(rider));
    expect(made.status).toBe(201);
    expect(made.body.token.length).toBeGreaterThanOrEqual(24);
    expect((await request(A()).post(`/rides/${rideId}/share`).set(st.auth(rider))).body.token).toBe(made.body.token); // reused
    expect((await request(A()).post(`/rides/${rideId}/share`).set(st.auth(driver))).status).toBe(403);

    const view = await request(A()).get(`/share/${made.body.token}`); // no auth header
    expect(view.status).toBe(200);
    expect(view.body.status).toBe("in_progress");
    expect(view.body.driver.firstName).toBe("Driver");
    expect(view.body.driverPosition).not.toBeNull();
    const raw = JSON.stringify(view.body);
    expect(raw).not.toContain("otp"); expect(raw).not.toContain(rider.id); expect(raw).not.toContain("Rider "); expect(raw).not.toContain("+91");

    expect((await request(A()).get("/share/not-a-real-token")).status).toBe(404);
    await request(A()).delete(`/rides/${rideId}/share`).set(st.auth(rider));
    expect((await request(A()).get(`/share/${made.body.token}`)).status).toBe(404);

    const again = (await request(A()).post(`/rides/${rideId}/share`).set(st.auth(rider))).body.token;
    await prisma.shareLink.update({ where: { token: again }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(A()).get(`/share/${again}`)).status).toBe(410);
    await request(A()).post(`/driver/rides/${rideId}/end`).set(st.auth(driver));
  });
  it("a share link stops working 30 minutes after the ride ends", async () => {
    const rider = await st.mkRider(), driver = await st.mkDriver();
    const rideId = await st.rideUntil(rider, driver, key(), "in_progress");
    const { token } = (await request(A()).post(`/rides/${rideId}/share`).set(st.auth(rider))).body;
    await request(A()).post(`/driver/rides/${rideId}/end`).set(st.auth(driver));
    const live = await request(A()).get(`/share/${token}`);
    expect(live.status).toBe(200); expect(live.body.status).toBe("completed"); expect(live.body.driverPosition).toBeNull();
    await prisma.ride.update({ where: { id: rideId }, data: { endedAt: new Date(Date.now() - SHARE_GRACE_MS - 60_000) } });
    expect((await request(A()).get(`/share/${token}`)).status).toBe(410);
    expect((await request(A()).post(`/rides/${rideId}/share`).set(st.auth(rider))).status).toBe(409);
  });

  it("trusted contacts: CRUD, validation, limit and ownership", async () => {
    const rider = await st.mkRider(), other = await st.mkRider();
    expect((await request(A()).post("/contacts").set(st.auth(rider)).send({ name: "X", phone: "abc" })).status).toBe(400);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push((await request(A()).post("/contacts").set(st.auth(rider)).send({ name: `C${i}`, phone: `+9198000000${i}0` })).body.contact.id);
    expect((await request(A()).post("/contacts").set(st.auth(rider)).send({ name: "Six", phone: "+919800000099" })).status).toBe(400);
    expect((await request(A()).delete(`/contacts/${ids[0]}`).set(st.auth(other))).status).toBe(404);
    expect((await request(A()).delete(`/contacts/${ids[0]}`).set(st.auth(rider))).status).toBe(200);
    expect((await request(A()).get("/contacts").set(st.auth(rider))).body.contacts).toHaveLength(4);
  });

  it("chat: only the rider and driver, only during the ride, numbers masked, rate-limited", async () => {
    const rider = await st.mkRider(["chat:message"]), driver = await st.mkDriver("mini", 0.4, ["chat:message"]), outsider = await st.mkRider(["chat:message"]);
    const rideId = await st.rideUntil(rider, driver, key(), "accepted");
    const send = (a: Actor, body: string, id = rideId) => new Promise<{ ok?: boolean; error?: string; message?: { body: string; fromRole: string } }>((r) => a.sock.emit("chat:send", { rideId: id, body }, r));

    const m1 = await send(rider, "I'm at the gate, call 98765 43210");
    expect(m1.ok).toBe(true);
    expect(m1.message!.body).toBe("I'm at the gate, call •••• (number hidden)");
    await until(() => driver.events["chat:message"]!.length === 1 && rider.events["chat:message"]!.length === 1);
    expect((await send(driver, "On my way")).message!.fromRole).toBe("driver");
    expect((await send(outsider, "hello?")).error).toBeTruthy();
    expect(outsider.events["chat:message"]).toHaveLength(0);
    expect((await send(rider, "")).error).toBeTruthy();
    expect((await request(A()).get(`/rides/${rideId}/chat`).set(st.auth(outsider))).status).toBe(404);
    expect((await request(A()).get(`/rides/${rideId}/chat`).set(st.auth(driver))).body.messages).toHaveLength(2);

    let limited = 0;
    for (let i = 0; i < 25; i++) if ((await send(rider, `ping ${i}`)).error?.includes("too fast")) limited++;
    expect(limited).toBeGreaterThan(0);

    await request(A()).post(`/driver/rides/${rideId}/cancel`).set(st.auth(driver)).send({});
    await wait(30);
    expect((await send(rider, "still there?")).error).toMatch(/active ride/);
  });
});
