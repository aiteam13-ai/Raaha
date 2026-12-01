/**
 * Daily Commute Pass — configuration and pure logic (pricing, eligibility, slots).
 * No I/O here, so it is shared by the server and the web app and is easy to test.
 * All times are Indian Standard Time (IST); dates are "YYYY-MM-DD" strings so there is no timezone ambiguity.
 */
import type { VehicleType } from "./index";

/** The ONE place for the pass's tunable values. */
export const COMMUTE = {
  discountPercent: 10,
  tzOffsetMin: 330,                      // IST = UTC+5:30
  defaultDays: [1, 2, 3, 4, 5] as readonly number[], // Mon–Fri (0 = Sunday … 6 = Saturday)
  periodOptionsDays: [14, 28, 56] as readonly number[],
  defaultPeriodDays: 28,
  windows: {
    morning: { default: { start: "09:00", end: "10:00" }, options: ["07:00-08:00", "08:00-09:00", "09:00-10:00", "10:00-11:00"] },
    evening: { default: { start: "20:00", end: "21:00" }, options: ["17:00-18:00", "18:00-19:00", "19:00-20:00", "20:00-21:00", "21:00-22:00"] },
  },
  /** The driver is asked to arrive at the START of the window. */
  pickupAt: "windowStart" as const,
  bookLeadMin: 30,            // the scheduler creates the trip this long before pickup
  guaranteeEscalateMin: 5,    // no driver assigned this long before pickup → escalate
  escalation: { radiusKm: 8, priorityBoost: 0.5, searchTimeoutMin: 20 },
  /** Matcher hints: idle drivers near a pass pickup due within `lookaheadMin` are kept available / pre-positioned. */
  hints: { lookaheadMin: 15, radiusKm: 1.5, reservePenalty: 0.2, scarcityDrivers: 3 },
  refundUnusedOnCancel: true,
  defaultVehicle: "mini" as VehicleType,
} as const;

export type PassDirection = "ROUND_TRIP" | "ONE_WAY";
export type PassStatus = "ACTIVE" | "PAUSED" | "EXPIRED" | "CANCELLED";
export type PassLeg = "MORNING" | "EVENING";
export interface TimeWindow { start: string; end: string }
export interface PassPlace { lat: number; lng: number; label: string }

// ------------------------------------------------------------------------------------------ dates (IST)
const pad = (n: number) => String(n).padStart(2, "0");
const DAY_MS = 86_400_000;

/** IST calendar date of an instant. */
export function ymd(d: Date): string {
  const t = new Date(d.getTime() + COMMUTE.tzOffsetMin * 60_000);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
const parts = (s: string) => { const [y, m, d] = s.split("-").map(Number); return [y!, m!, d!] as const; };
export const dowOf = (s: string) => { const [y, m, d] = parts(s); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
export function addDays(s: string, n: number): string { const [y, m, d] = parts(s); const t = new Date(Date.UTC(y, m - 1, d) + n * DAY_MS); return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`; }
/** The instant at which IST wall-clock `hhmm` happens on date `s`. */
export function istToDate(s: string, hhmm: string): Date { const [y, m, d] = parts(s); const [h, mi] = hhmm.split(":").map(Number); return new Date(Date.UTC(y, m - 1, d, h!, mi!) - COMMUTE.tzOffsetMin * 60_000); }
export function listDates(from: string, to: string): string[] { const out: string[] = []; for (let c = from; c <= to; c = addDays(c, 1)) out.push(c); return out; }
export const parseWindow = (w: string): TimeWindow => { const [start, end] = w.split("-"); return { start: start!, end: end! }; };
const mins = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h! * 60 + m!; };

/** Days in [from, to] whose weekday is selected. The price counts exactly these. */
export const commuteDates = (from: string, to: string, daysOfWeek: readonly number[]): string[] => listDates(from, to).filter((d) => daysOfWeek.includes(dowOf(d)));
export const validTo = (from: string, periodDays: number) => addDays(from, periodDays - 1);
export const ridesPerDay = (direction: PassDirection) => (direction === "ROUND_TRIP" ? 2 : 1);
export const legsFor = (direction: PassDirection, oneWayLeg: PassLeg = "MORNING"): PassLeg[] => (direction === "ROUND_TRIP" ? ["MORNING", "EVENING"] : [oneWayLeg]);

// ------------------------------------------------------------------------------------------ pricing
export interface PassPriceInput {
  fareHomeToOffice: number; fareOfficeToHome: number;
  /** number of commute days actually selected inside the pass period */
  days: number; direction: PassDirection; oneWayLeg?: PassLeg; discountPercent?: number;
}
export interface PassPrice { ridesPerDay: number; days: number; rides: number; farePerRide: number; subtotal: number; discountPercent: number; discount: number; price: number }

/**
 * price = (fare home→office + fare office→home) × commute days − discount%.   (ONE_WAY: just the one leg, one ride per day.)
 * Fares are whole rupees from the existing fare estimator; the final price is rounded to the nearest rupee.
 */
export function computePassPrice(i: PassPriceInput): PassPrice {
  const d = i.discountPercent ?? COMMUTE.discountPercent;
  const days = Math.max(0, Math.floor(i.days));
  const oneWay = (i.oneWayLeg ?? "MORNING") === "MORNING" ? i.fareHomeToOffice : i.fareOfficeToHome;
  const perDay = i.direction === "ROUND_TRIP" ? i.fareHomeToOffice + i.fareOfficeToHome : oneWay;
  const subtotal = perDay * days;
  const price = Math.round((subtotal * (100 - d)) / 100);
  return {
    ridesPerDay: ridesPerDay(i.direction), days, rides: ridesPerDay(i.direction) * days,
    farePerRide: i.direction === "ROUND_TRIP" ? Math.round((i.fareHomeToOffice + i.fareOfficeToHome) / 2) : oneWay,
    subtotal, discountPercent: d, discount: subtotal - price, price,
  };
}
/** What the rider would have paid booking each ride normally (fares incl. booking fee) minus the pass price. */
export const savingsVsPerRide = (payPerRideTotal: number, price: number) => Math.max(0, Math.round(payPerRideTotal - price));

// ------------------------------------------------------------------------------------------ eligibility + slots
export interface PassShape {
  id?: string; status: PassStatus; validFrom: string; validTo: string; daysOfWeek: readonly number[]; skippedDates: readonly string[];
  direction: PassDirection; oneWayLeg?: PassLeg; morningWindow: TimeWindow; eveningWindow: TimeWindow;
}
export interface Eligibility { eligible: boolean; reason?: "not_active" | "outside_period" | "not_a_commute_day" | "skipped" | "leg_not_in_pass" }

/** Is a pass entitled to a ride on this date (and leg)? Checks status, period, weekday, skipped dates and direction. */
export function isEligible(p: PassShape, date: string, leg?: PassLeg): Eligibility {
  if (p.status !== "ACTIVE") return { eligible: false, reason: "not_active" };
  if (date < p.validFrom || date > p.validTo) return { eligible: false, reason: "outside_period" };
  if (!p.daysOfWeek.includes(dowOf(date))) return { eligible: false, reason: "not_a_commute_day" };
  if (p.skippedDates.includes(date)) return { eligible: false, reason: "skipped" };
  if (leg && !legsFor(p.direction, p.oneWayLeg).includes(leg)) return { eligible: false, reason: "leg_not_in_pass" };
  return { eligible: true };
}

export const windowOf = (p: PassShape, leg: PassLeg) => (leg === "MORNING" ? p.morningWindow : p.eveningWindow);
export const pickupAtOf = (p: PassShape, date: string, leg: PassLeg) => istToDate(date, windowOf(p, leg).start);
export const slotKey = (passId: string, date: string, leg: PassLeg) => `${passId}:${date}:${leg}`;

export interface Slot { date: string; leg: PassLeg; pickupAt: Date }
/** Eligible pickups whose time falls in (from, to]. Pure: the scheduler, the "next ride" card and tests all use it. */
export function slotsBetween(p: PassShape, from: Date, to: Date): Slot[] {
  const out: Slot[] = [];
  for (let d = addDays(ymd(from), -1); d <= addDays(ymd(to), 1); d = addDays(d, 1)) {
    for (const leg of legsFor(p.direction, p.oneWayLeg)) {
      if (!isEligible(p, d, leg).eligible) continue;
      const at = pickupAtOf(p, d, leg);
      if (at > from && at <= to) out.push({ date: d, leg, pickupAt: at });
    }
  }
  return out.sort((a, b) => a.pickupAt.getTime() - b.pickupAt.getTime());
}

/** All pickups a pass would ever make (ignoring skips), for "rides remaining" and refunds. */
export function allSlots(p: PassShape): Slot[] {
  const base = { ...p, status: "ACTIVE" as const, skippedDates: [] as string[] };
  return slotsBetween(base, new Date(istToDate(p.validFrom, "00:00").getTime() - 1), new Date(istToDate(p.validTo, "23:59").getTime() + 1));
}

/** Would two passes of the same rider compete for the same slot? (overlapping dates, a shared weekday and overlapping windows on a shared leg) */
export function passesOverlap(a: PassShape, b: PassShape): boolean {
  if (a.validTo < b.validFrom || b.validTo < a.validFrom) return false;
  if (!a.daysOfWeek.some((d) => b.daysOfWeek.includes(d))) return false;
  const la = legsFor(a.direction, a.oneWayLeg), lb = legsFor(b.direction, b.oneWayLeg);
  return la.some((leg) => lb.includes(leg) && mins(windowOf(a, leg).start) < mins(windowOf(b, leg).end) && mins(windowOf(b, leg).start) < mins(windowOf(a, leg).end));
}

/** The leg's route: morning goes home→office, evening goes office→home. */
export const legRoute = (leg: PassLeg, home: PassPlace, office: PassPlace) => (leg === "MORNING" ? { from: home, to: office } : { from: office, to: home });

// ------------------------------------------------------------------------------------------ API contracts
import { z } from "zod";
// (a local list, not an import from ./index, which re-exports this file: a runtime import cycle would break loading)
const PASS_VEHICLES = ["bike", "auto", "mini", "sedan", "xl"] as const satisfies readonly VehicleType[];

const placeSchema = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), label: z.string().trim().min(1).max(200) });
const windowStr = (kind: "morning" | "evening") => z.string().refine((w) => (COMMUTE.windows[kind].options as readonly string[]).includes(w), "Choose one of the available time windows");
export const passRequestSchema = z.object({
  home: placeSchema, office: placeSchema,
  daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1, "Pick at least one day").max(7).default([...COMMUTE.defaultDays]),
  morningWindow: windowStr("morning").default(`${COMMUTE.windows.morning.default.start}-${COMMUTE.windows.morning.default.end}`),
  eveningWindow: windowStr("evening").default(`${COMMUTE.windows.evening.default.start}-${COMMUTE.windows.evening.default.end}`),
  direction: z.enum(["ROUND_TRIP", "ONE_WAY"]).default("ROUND_TRIP"),
  oneWayLeg: z.enum(["MORNING", "EVENING"]).default("MORNING"),
  vehicleType: z.enum(PASS_VEHICLES).default(COMMUTE.defaultVehicle),
  validFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  periodDays: z.number().int().refine((n) => (COMMUTE.periodOptionsDays as readonly number[]).includes(n), "Choose a valid pass length").default(COMMUTE.defaultPeriodDays),
});
export type PassRequest = z.infer<typeof passRequestSchema>;
export const passPurchaseSchema = passRequestSchema.extend({ paymentMethod: z.enum(["wallet", "upi", "card"]) });
export const passRenewSchema = z.object({ paymentMethod: z.enum(["wallet", "upi", "card"]) });
export const passSkipSchema = z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });

export interface PassBreakdown extends PassPrice {
  fareHomeToOffice: number; fareOfficeToHome: number; payPerRideTotal: number; savings: number;
  validFrom: string; validTo: string; distanceKm: number; surgeNow: number;
}
export type PassRideState = "scheduled" | "booked" | "driver_assigned" | "in_progress" | "completed" | "skipped" | "missed" | "cancelled" | "paused";
export interface PassRideDto {
  passId: string; date: string; leg: PassLeg; pickupAt: string; state: PassRideState; rideId: string | null;
  from: string; to: string; fare: number; escalated: boolean; canSkip: boolean;
  driver?: { name: string; plate: string; rating: number } | null; etaMin?: number | null;
}
export interface CommutePassDto {
  id: string; status: PassStatus; home: PassPlace; office: PassPlace; daysOfWeek: number[]; morningWindow: TimeWindow; eveningWindow: TimeWindow;
  direction: PassDirection; oneWayLeg: PassLeg; vehicleType: VehicleType; farePerRide: number; fareHomeToOffice: number; fareOfficeToHome: number;
  ridesPerDay: number; totalDays: number; totalRides: number; ridesUsed: number; ridesRemaining: number;
  subtotal: number; discountPercent: number; discount: number; price: number; payPerRideValue: number; savings: number;
  validFrom: string; validTo: string; skippedDates: string[]; paymentMethod: string; renewable: boolean; nextRide: PassRideDto | null; createdAt: string;
}
export interface TodayDto { date: string; rides: PassRideDto[]; next: PassRideDto | null; passes: number }
export interface CommuteStats {
  passes: { total: number; active: number; paused: number; expired: number; cancelled: number };
  revenue: number; payPerRideEquivalent: number; revenuePerPass: number; equivalentPerPass: number;
  rides: { booked: number; completed: number; perPass: number };
  renewals: { renewed: number; eligible: number; rate: number | null };
  subsidySpent: number;
  guarantee: { escalations: number; misses: number; recent: { at: string; kind: string; passId: string; note: string | null }[] };
}
