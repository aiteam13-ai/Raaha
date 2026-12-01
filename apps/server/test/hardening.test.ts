import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStack } from "./stack";

let st: Awaited<ReturnType<typeof startStack>>;
beforeAll(async () => { st = await startStack(); });
afterAll(async () => { await st.close(); });

describe("hardening", () => {
  it("health and readiness endpoints answer; readiness proves the database", async () => {
    expect((await request(st.app).get("/health")).body.ok).toBe(true);
    const r = await request(st.app).get("/ready");
    expect(r.status).toBe(200); expect(r.body).toMatchObject({ ok: true, db: "up" });
  });
  it("unknown routes return JSON 404 and oversized or malformed bodies are rejected", async () => {
    expect((await request(st.app).get("/nope")).status).toBe(404);
    const big = await request(st.app).post("/auth/otp").send({ identifier: "x".repeat(200_000) });
    expect(big.status).toBe(413);
    expect((await request(st.app).post("/auth/otp").set("Content-Type", "application/json").send("{bad")).status).toBeGreaterThanOrEqual(400);
  });
  it("sends security headers", async () => {
    expect((await request(st.app).get("/health")).headers["x-content-type-options"]).toBe("nosniff");
  });
});
