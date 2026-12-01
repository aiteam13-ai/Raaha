import { describe, expect, it } from "vitest";
import {
  COMMUTE, addDays, allSlots, commuteDates, computePassPrice, dowOf, isEligible, istToDate, legsFor, passesOverlap, pickupAtOf, savingsVsPerRide, slotsBetween, validTo, ymd, type PassShape,
} from "./commute";

const base = (over: Partial<PassShape> = {}): PassShape => ({
  status: "ACTIVE", validFrom: "2026-12-07", validTo: "2027-01-03", daysOfWeek: [1, 2, 3, 4, 5], skippedDates: [], direction: "ROUND_TRIP", oneWayLeg: "MORNING",
  morningWindow: { start: "09:00", end: "10:00" }, eveningWindow: { start: "20:00", end: "21:00" }, ...over,
});

describe("config", () => {
  it("keeps the 10% discount, windows and radii in one place", () => {
    expect(COMMUTE.discountPercent).toBe(10);
    expect(COMMUTE.defaultDays).toEqual([1, 2, 3, 4, 5]);
    expect(COMMUTE.windows.morning.default).toEqual({ start: "09:00", end: "10:00" });
    expect(COMMUTE.windows.evening.default).toEqual({ start: "20:00", end: "21:00" });
    expect(COMMUTE.escalation.radiusKm).toBeGreaterThan(4); expect(COMMUTE.guaranteeEscalateMin).toBe(5);
  });
});

describe("IST dates", () => {
  it("handles weekdays, ranges and the IST day boundary", () => {
    expect(dowOf("2026-12-07")).toBe(1);                                   // a Monday
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(validTo("2026-12-07", 28)).toBe("2027-01-03");
    // 20:30 UTC on Dec 6 is already 02:00 IST on Dec 7
    expect(ymd(new Date("2026-12-06T20:30:00Z"))).toBe("2026-12-07");
    expect(istToDate("2026-12-07", "09:00").toISOString()).toBe("2026-12-07T03:30:00.000Z");
  });
});

describe("pass pricing: (home→office + office→home) × commute days − 10%", () => {
  it("round trip, Monday–Friday over 4 weeks = 20 days", () => {
    const days = commuteDates("2026-12-07", "2027-01-03", [1, 2, 3, 4, 5]).length;
    expect(days).toBe(20);
    const p = computePassPrice({ fareHomeToOffice: 150, fareOfficeToHome: 170, days, direction: "ROUND_TRIP" });
    expect(p.subtotal).toBe(6400);                       // 320 × 20
    expect(p.discount).toBe(640); expect(p.price).toBe(5760);
    expect(p.ridesPerDay).toBe(2); expect(p.rides).toBe(40); expect(p.farePerRide).toBe(160);
  });
  it("counts exactly the days the rider selected: adding Saturday/Sunday adds days", () => {
    const from = "2026-12-07", to = "2027-01-03";
    const wk = commuteDates(from, to, [1, 2, 3, 4, 5]).length, sat = commuteDates(from, to, [1, 2, 3, 4, 5, 6]).length, all = commuteDates(from, to, [0, 1, 2, 3, 4, 5, 6]).length;
    expect([wk, sat, all]).toEqual([20, 24, 28]);
    const price = (days: number) => computePassPrice({ fareHomeToOffice: 100, fareOfficeToHome: 100, days, direction: "ROUND_TRIP" }).price;
    expect(price(sat)).toBeGreaterThan(price(wk)); expect(price(all)).toBeGreaterThan(price(sat));
    expect(price(24)).toBe(Math.round(200 * 24 * 0.9)); expect(price(28)).toBe(5040);
  });
  it("only counts days inside the period (a 14-day pass over two weekends)", () => {
    expect(commuteDates("2026-12-07", "2026-12-20", [1, 2, 3, 4, 5]).length).toBe(10);
    expect(commuteDates("2026-12-07", "2026-12-20", [0, 6]).length).toBe(4);
    expect(commuteDates("2026-12-12", "2026-12-12", [1, 2, 3, 4, 5])).toEqual([]);   // a Saturday
  });
  it("one-way counts one ride per day, using that leg's fare", () => {
    const morning = computePassPrice({ fareHomeToOffice: 150, fareOfficeToHome: 170, days: 20, direction: "ONE_WAY", oneWayLeg: "MORNING" });
    const evening = computePassPrice({ fareHomeToOffice: 150, fareOfficeToHome: 170, days: 20, direction: "ONE_WAY", oneWayLeg: "EVENING" });
    expect(morning.ridesPerDay).toBe(1); expect(morning.rides).toBe(20); expect(morning.subtotal).toBe(3000); expect(morning.price).toBe(2700); expect(morning.discount).toBe(300);
    expect(evening.subtotal).toBe(3400); expect(evening.price).toBe(3060);
    const round = computePassPrice({ fareHomeToOffice: 150, fareOfficeToHome: 170, days: 20, direction: "ROUND_TRIP" });
    expect(round.price).toBeGreaterThan(morning.price); expect(round.price).toBeGreaterThan(evening.price);
  });
  it("applies the configured discount, rounds to whole rupees, and handles zero days", () => {
    expect(computePassPrice({ fareHomeToOffice: 99, fareOfficeToHome: 101, days: 7, direction: "ROUND_TRIP" }).price).toBe(1260); // 1400 × 0.9
    expect(computePassPrice({ fareHomeToOffice: 101, fareOfficeToHome: 102, days: 3, direction: "ROUND_TRIP" }).price).toBe(Math.round(609 * 0.9));
    expect(computePassPrice({ fareHomeToOffice: 100, fareOfficeToHome: 100, days: 10, direction: "ROUND_TRIP", discountPercent: 0 }).price).toBe(2000);
    const z = computePassPrice({ fareHomeToOffice: 100, fareOfficeToHome: 100, days: 0, direction: "ROUND_TRIP" });
    expect(z.price).toBe(0); expect(z.discount).toBe(0);
    for (const d of [1, 5, 13, 20]) { const p = computePassPrice({ fareHomeToOffice: 137, fareOfficeToHome: 163, days: d, direction: "ROUND_TRIP" }); expect(p.subtotal - p.discount).toBe(p.price); }
  });
  it("shows savings versus paying per ride (never negative)", () => {
    expect(savingsVsPerRide(6600, 5760)).toBe(840);
    expect(savingsVsPerRide(100, 500)).toBe(0);
  });
});

describe("pass eligibility: day, time window, skipped dates, status", () => {
  it("is eligible on a commute day inside the period, with the right legs", () => {
    expect(isEligible(base(), "2026-12-08", "MORNING")).toEqual({ eligible: true });
    expect(isEligible(base(), "2026-12-08", "EVENING")).toEqual({ eligible: true });
    expect(isEligible(base({ direction: "ONE_WAY", oneWayLeg: "EVENING" }), "2026-12-08", "MORNING")).toEqual({ eligible: false, reason: "leg_not_in_pass" });
    expect(isEligible(base({ direction: "ONE_WAY", oneWayLeg: "EVENING" }), "2026-12-08", "EVENING").eligible).toBe(true);
  });
  it("rejects weekends unless selected, dates outside the period, skipped dates and non-active passes", () => {
    expect(isEligible(base(), "2026-12-12")).toEqual({ eligible: false, reason: "not_a_commute_day" });        // Saturday
    expect(isEligible(base({ daysOfWeek: [1, 2, 3, 4, 5, 6] }), "2026-12-12").eligible).toBe(true);
    expect(isEligible(base(), "2026-12-04")).toEqual({ eligible: false, reason: "outside_period" });
    expect(isEligible(base(), "2027-01-04")).toEqual({ eligible: false, reason: "outside_period" });
    expect(isEligible(base({ skippedDates: ["2026-12-09"] }), "2026-12-09")).toEqual({ eligible: false, reason: "skipped" });
    expect(isEligible(base({ skippedDates: ["2026-12-09"] }), "2026-12-10").eligible).toBe(true);
    for (const status of ["PAUSED", "EXPIRED", "CANCELLED"] as const) expect(isEligible(base({ status }), "2026-12-08")).toEqual({ eligible: false, reason: "not_active" });
    expect(isEligible(base(), "2026-12-07").eligible).toBe(true);   // first and last day are inclusive
    expect(isEligible(base(), "2027-01-01").eligible).toBe(true);
  });
  it("derives pickup times from the configured windows (IST)", () => {
    expect(pickupAtOf(base(), "2026-12-08", "MORNING").toISOString()).toBe("2026-12-08T03:30:00.000Z");   // 09:00 IST
    expect(pickupAtOf(base(), "2026-12-08", "EVENING").toISOString()).toBe("2026-12-08T14:30:00.000Z");   // 20:00 IST
    expect(pickupAtOf(base({ morningWindow: { start: "08:00", end: "09:00" } }), "2026-12-08", "MORNING").toISOString()).toBe("2026-12-08T02:30:00.000Z");
  });
  it("lists the slots in a time range, skipping skipped days and non-commute days", () => {
    const from = new Date("2026-12-07T00:00:00Z"), to = new Date("2026-12-12T18:00:00Z");           // Mon … Sat (IST)
    const s = slotsBetween(base({ skippedDates: ["2026-12-09"] }), from, to);
    expect(s.map((x) => `${x.date}:${x.leg}`)).toEqual(["2026-12-07:MORNING", "2026-12-07:EVENING", "2026-12-08:MORNING", "2026-12-08:EVENING", "2026-12-10:MORNING", "2026-12-10:EVENING", "2026-12-11:MORNING", "2026-12-11:EVENING"]);
    expect(slotsBetween(base(), new Date("2026-12-08T03:20:00Z"), new Date("2026-12-08T03:40:00Z")).map((x) => x.leg)).toEqual(["MORNING"]);   // exactly the 09:00 IST pickup
    expect(slotsBetween(base(), new Date("2026-12-08T03:30:00Z"), new Date("2026-12-08T03:40:00Z"))).toEqual([]);                              // `from` is exclusive
    expect(slotsBetween(base({ status: "PAUSED" }), from, to)).toEqual([]);
  });
  it("counts every ride the pass includes", () => {
    expect(allSlots(base()).length).toBe(40);                                             // 20 days × 2
    expect(allSlots(base({ direction: "ONE_WAY" })).length).toBe(20);
    expect(allSlots(base({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6] })).length).toBe(56);
    expect(legsFor("ONE_WAY", "EVENING")).toEqual(["EVENING"]);
  });
});

describe("blocking double booking between passes", () => {
  it("detects overlapping slots but allows disjoint periods, days, legs and windows", () => {
    expect(passesOverlap(base(), base({ validFrom: "2026-12-14" }))).toBe(true);
    expect(passesOverlap(base(), base({ validFrom: "2027-01-04", validTo: "2027-02-01" }))).toBe(false);          // after
    expect(passesOverlap(base({ daysOfWeek: [1, 2] }), base({ daysOfWeek: [4, 5] }))).toBe(false);                // different weekdays
    expect(passesOverlap(base({ direction: "ONE_WAY", oneWayLeg: "MORNING" }), base({ direction: "ONE_WAY", oneWayLeg: "EVENING" }))).toBe(false);
    expect(passesOverlap(base({ direction: "ONE_WAY", oneWayLeg: "MORNING" }), base({ morningWindow: { start: "10:00", end: "11:00" }, eveningWindow: { start: "05:00", end: "06:00" } }))).toBe(false); // adjacent windows don't clash
    expect(passesOverlap(base({ direction: "ONE_WAY", oneWayLeg: "MORNING" }), base({ morningWindow: { start: "09:30", end: "10:30" } }))).toBe(true);
  });
});
