import { describe, expect, it } from "vitest";
import { normalizeIdentifier, requestOtpSchema, verifyOtpSchema } from "./index";

describe("shared schemas", () => {
  it("accepts phone and email", () => {
    expect(requestOtpSchema.safeParse({ identifier: "+919000000001" }).success).toBe(true);
    expect(requestOtpSchema.safeParse({ identifier: "a@b.co" }).success).toBe(true);
  });
  it("rejects junk identifiers", () => {
    expect(requestOtpSchema.safeParse({ identifier: "hello" }).success).toBe(false);
  });
  it("never allows admin self-signup", () => {
    const r = verifyOtpSchema.safeParse({ identifier: "a@b.co", otp: "123456", role: "admin" });
    expect(r.success).toBe(false);
  });
  it("normalizes identifiers", () => {
    expect(normalizeIdentifier(" A@B.CO ")).toBe("a@b.co");
    expect(normalizeIdentifier("+91 90000-00001")).toBe("+919000000001");
  });
});
