import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { prisma } from "../src/db";
import { checkOtp, issueOtp } from "../src/otp";

process.env.NODE_ENV = "test";
const app = createApp();

async function login(identifier: string, extra: Record<string, unknown> = {}) {
  const { body } = await request(app).post("/auth/otp").send({ identifier });
  return request(app).post("/auth/verify").send({ identifier, otp: body.devOtp, ...extra });
}

beforeAll(async () => {
  await prisma.user.create({ data: { role: "admin", name: "Admin", phone: "+919000000000" } });
});

describe("otp", () => {
  it("accepts once, then rejects", () => {
    const otp = issueOtp("x@y.co");
    expect(checkOtp("x@y.co", otp)).toBe(true);
    expect(checkOtp("x@y.co", otp)).toBe(false);
  });
  it("expires", () => {
    const otp = issueOtp("e@y.co", 0);
    expect(checkOtp("e@y.co", otp, 6 * 60_000)).toBe(false);
  });
  it("locks after too many wrong guesses", () => {
    const otp = issueOtp("l@y.co");
    for (let i = 0; i < 5; i++) checkOtp("l@y.co", "000000");
    expect(checkOtp("l@y.co", otp)).toBe(false);
  });
});

describe("auth flow", () => {
  it("health", async () => { expect((await request(app).get("/health")).body.ok).toBe(true); });

  it("rejects invalid identifier", async () => {
    expect((await request(app).post("/auth/otp").send({ identifier: "nope" })).status).toBe(400);
  });

  it("rejects wrong OTP", async () => {
    await request(app).post("/auth/otp").send({ identifier: "+919111111111" });
    const r = await request(app).post("/auth/verify").send({ identifier: "+919111111111", otp: "000000" });
    expect(r.status).toBe(401);
  });

  it("new account needs signup details", async () => {
    const r = await login("+919222222222");
    expect(r.status).toBe(404);
    expect(r.body.needsSignup).toBe(true);
  });

  it("signs up a passenger and a driver, enforcing role guards", async () => {
    const p = await login("+919333333333", { role: "passenger", name: "Pat" });
    expect(p.status).toBe(200);
    const d = await login("+919444444444", { role: "driver", name: "Dee", vehicleType: "bike", plate: "KA01XY1234" });
    expect(d.status).toBe(200);
    const dr = await prisma.driver.findUnique({ where: { userId: d.body.user.id } });
    expect(dr?.approved).toBe(false);

    const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
    expect((await request(app).get("/passenger/ping").set(auth(p.body.token))).status).toBe(200);
    expect((await request(app).get("/driver/ping").set(auth(p.body.token))).status).toBe(403);
    expect((await request(app).get("/admin/ping").set(auth(d.body.token))).status).toBe(403);
    expect((await request(app).get("/admin/ping")).status).toBe(401);
    expect((await request(app).get("/me").set(auth(p.body.token))).body.user.name).toBe("Pat");
  });

  it("existing admin can log in but admin can't be self-created", async () => {
    const a = await login("+919000000000");
    expect(a.status).toBe(200);
    expect(a.body.user.role).toBe("admin");
    const bad = await login("+919555555555", { role: "admin", name: "Evil" });
    expect(bad.status).toBe(400);
  });
});
