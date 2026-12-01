import { describe, expect, it } from "vitest";
import { MAX_SURGE, VEHICLES, computeFare, findPromo } from "./index";

const sum = (f: ReturnType<typeof computeFare>) => f.explain.reduce((s, l) => s + l.amount, 0);

describe("computeFare", () => {
  it("matches a manual calculation (mini, 10 km, 25 min)", () => {
    // raw = 40 + 110 + 37.5 = 187.5 ; +5 fee = 192.5 ; tax 9.625 ; total 202.125 -> 202
    const f = computeFare("mini", 10, 25);
    expect(f.total).toBe(202);
    expect(f.promoApplied).toBe(false);
  });
  it("applies the minimum fare on very short trips", () => {
    const f = computeFare("sedan", 0.3, 2); // raw ≈ 63 < 100
    expect(f.explain.some((l) => l.label.startsWith("Minimum"))).toBe(true);
    // (100 + 5) * 1.05 = 110.25
    expect(f.total).toBe(110);
  });
  it("applies surge, clamped to the cap", () => {
    const base = computeFare("auto", 5, 15).total;
    expect(computeFare("auto", 5, 15, { surge: 1.5 }).total).toBeGreaterThan(base);
    expect(computeFare("auto", 5, 15, { surge: 99 }).surgeMult).toBe(MAX_SURGE);
    expect(computeFare("auto", 5, 15, { surge: 0.2 }).surgeMult).toBe(1);
  });
  it("percent promo respects cap and minimum subtotal", () => {
    const p = findPromo("pulse50")!;
    const big = computeFare("xl", 30, 60, { promo: p });
    expect(big.discount).toBe(100); // capped
    const small = computeFare("bike", 1, 3, { promo: p }); // subtotal 35 < 80
    expect(small.promoApplied).toBe(false);
  });
  it("flat promo never exceeds subtotal", () => {
    expect(computeFare("bike", 1, 3, { promo: findPromo("WELCOME20")! }).discount).toBe(20);
  });
  it("explain lines always sum to the total", () => {
    for (const vt of Object.keys(VEHICLES) as (keyof typeof VEHICLES)[]) {
      for (const [km, min, surge] of [[0.2, 1, 1], [3.7, 11, 1.3], [12, 31, 2], [40, 90, 1]] as const) {
        const f = computeFare(vt, km, min, { surge, promo: findPromo("PULSE50") });
        expect(sum(f)).toBeCloseTo(f.total, 1);
      }
    }
  });
  it("range brackets the total and fares rise with vehicle class", () => {
    const f = computeFare("mini", 8, 20);
    expect(f.low).toBeLessThan(f.total);
    expect(f.high).toBeGreaterThan(f.total);
    expect(computeFare("bike", 8, 20).total).toBeLessThan(computeFare("xl", 8, 20).total);
  });
  it("unknown promo is ignored", () => { expect(findPromo("NOPE")).toBeUndefined(); });
});
