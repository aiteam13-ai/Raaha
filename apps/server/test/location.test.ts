import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { destinationPoint, type DriverPosition } from "@raaha/shared";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { GeoIndex } from "../src/geoIndex";
import { LocationService, STALE_MS } from "../src/location";

const C = { lat: 12.9759, lng: 77.6055 };
const mk = (id: string, p: { lat: number; lng: number }, vt: DriverPosition["vehicleType"] = "mini"): DriverPosition =>
  ({ id, ...p, heading: 0, speed: 0, vehicleType: vt, ts: Date.now() });

describe("GeoIndex", () => {
  it("returns drivers within radius, nearest first, filtered by vehicle", () => {
    const g = new GeoIndex();
    g.upsert(mk("near", destinationPoint(C, 0, 0.5)));
    g.upsert(mk("mid", destinationPoint(C, 90, 2), "bike"));
    g.upsert(mk("far", destinationPoint(C, 180, 6)));
    expect(g.nearby(C, 3).map((d) => d.id)).toEqual(["near", "mid"]);
    expect(g.nearby(C, 3, "bike").map((d) => d.id)).toEqual(["mid"]);
    expect(g.nearby(C, 10).length).toBe(3);
  });
  it("handles moves across cells and removal", () => {
    const g = new GeoIndex();
    g.upsert(mk("a", C));
    g.upsert(mk("a", destinationPoint(C, 0, 5)));
    expect(g.nearby(C, 1)).toHaveLength(0);
    expect(g.size).toBe(1);
    expect(g.remove("a")).toBe(true);
    expect(g.nearby(destinationPoint(C, 0, 5), 1)).toHaveLength(0);
  });
});

describe("LocationService", () => {
  it("ignores updates from offline drivers", () => {
    const s = new LocationService();
    expect(s.update("d1", { lat: 1, lng: 1 })).toBeNull();
  });
  it("tracks online drivers and sweeps stale ones", () => {
    const s = new LocationService();
    s.setOnline("d1", "bike");
    expect(s.update("d1", { lat: C.lat, lng: C.lng, heading: 90 }, 1000)?.vehicleType).toBe("bike");
    expect(s.index.nearby(C, 1)).toHaveLength(1);
    expect(s.sweep(1000 + STALE_MS - 1)).toEqual([]);
    expect(s.sweep(1000 + STALE_MS + 1)).toEqual(["d1"]);
    expect(s.index.size).toBe(0);
  });
});

describe("REST presence + nearby", () => {
  const loc = new LocationService();
  const app = createApp(loc);
  const tokens: Record<string, string> = {};
  let driverId = "";

  async function login(identifier: string, extra: Record<string, unknown>) {
    const { body } = await request(app).post("/auth/otp").send({ identifier });
    const r = await request(app).post("/auth/verify").send({ identifier, otp: body.devOtp, ...extra });
    return r.body;
  }

  beforeAll(async () => {
    const d = await login("+919600000001", { role: "driver", name: "D", vehicleType: "bike", plate: "KA01AA0001" });
    driverId = d.user.id; tokens.driver = d.token;
    tokens.rider = (await login("+919600000002", { role: "passenger", name: "R" })).token;
  });
  const auth = (t?: string) => ({ Authorization: `Bearer ${t}` });

  it("blocks unapproved drivers from going online", async () => {
    const r = await request(app).post("/driver/status").set(auth(tokens.driver)).send({ online: true });
    expect(r.status).toBe(403);
  });
  it("approved driver goes online, appears in nearby, then offline", async () => {
    await prisma.driver.update({ where: { userId: driverId }, data: { approved: true } });
    expect((await request(app).post("/driver/status").set(auth(tokens.driver)).send({ online: true })).body.online).toBe(true);
    loc.update(driverId, { lat: C.lat, lng: C.lng });
    const near = await request(app).get(`/drivers/nearby?lat=${C.lat}&lng=${C.lng}&radiusKm=2`).set(auth(tokens.rider));
    expect(near.body.drivers.map((d: { id: string }) => d.id)).toEqual([driverId]);
    await request(app).post("/driver/status").set(auth(tokens.driver)).send({ online: false });
    const after = await request(app).get(`/drivers/nearby?lat=${C.lat}&lng=${C.lng}`).set(auth(tokens.rider));
    expect(after.body.drivers).toHaveLength(0);
  });
  it("rejects bad coordinates and requires auth", async () => {
    expect((await request(app).get("/drivers/nearby?lat=999&lng=0").set(auth(tokens.rider))).status).toBe(400);
    expect((await request(app).get("/geo/route?fromLat=1&fromLng=1&toLat=2&toLng=2")).status).toBe(401);
    expect((await request(app).get("/drivers/nearby?lat=1&lng=1").set(auth(tokens.driver))).status).toBe(403);
  });
});
