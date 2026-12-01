import { createHash, randomInt, timingSafeEqual } from "node:crypto";

interface Entry { hash: string; expiresAt: number; attempts: number }
const TTL_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const store = new Map<string, Entry>();

const h = (otp: string) => createHash("sha256").update(otp).digest("hex");

/** Create an OTP for an identifier. Returned plaintext is only logged/returned in dev. */
export function issueOtp(identifier: string, now = Date.now()): string {
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  store.set(identifier, { hash: h(otp), expiresAt: now + TTL_MS, attempts: 0 });
  return otp;
}

export function checkOtp(identifier: string, otp: string, now = Date.now()): boolean {
  const e = store.get(identifier);
  if (!e || now > e.expiresAt) { store.delete(identifier); return false; }
  e.attempts += 1;
  if (e.attempts > MAX_ATTEMPTS) { store.delete(identifier); return false; }
  const ok = timingSafeEqual(Buffer.from(e.hash), Buffer.from(h(otp)));
  if (ok) store.delete(identifier);
  return ok;
}
