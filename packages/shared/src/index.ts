import { z } from "zod";

export const ROLES = ["passenger", "driver", "admin"] as const;
export type Role = (typeof ROLES)[number];
export const SIGNUP_ROLES = ["passenger", "driver"] as const;

export const VEHICLE_TYPES = ["bike", "auto", "mini", "sedan", "xl"] as const;
export type VehicleType = (typeof VEHICLE_TYPES)[number];

export const DRIVER_STATUSES = ["offline", "online", "on_trip"] as const;
export type DriverStatus = (typeof DRIVER_STATUSES)[number];

export const RIDE_STATUSES = [
  "requested", "searching", "offered", "accepted", "driver_arriving", "arrived",
  "in_progress", "completed", "cancelled_by_rider", "cancelled_by_driver", "no_drivers", "expired",
] as const;
export type RideStatus = (typeof RIDE_STATUSES)[number];

/** Phone in E.164-ish form, or an email. */
const identifier = z.string().trim().min(5).max(120).refine(
  (v) => /^\+?[0-9]{8,15}$/.test(v) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  "Enter a valid phone number or email",
);

export const requestOtpSchema = z.object({ identifier });
export const verifyOtpSchema = z.object({
  identifier,
  otp: z.string().regex(/^[0-9]{6}$/, "OTP must be 6 digits"),
  // Only used on first sign-up. Admin accounts can never be self-created.
  role: z.enum(SIGNUP_ROLES).optional(),
  name: z.string().trim().min(1).max(60).optional(),
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
  plate: z.string().trim().min(3).max(15).optional(),
});
export type VerifyOtpInput = z.infer<typeof verifyOtpSchema>;

export interface PublicUser {
  id: string;
  role: Role;
  name: string;
  phone: string | null;
  email: string | null;
  rating: number;
  walletBalance: number;
}
export interface AuthResponse { token: string; user: PublicUser }

export const ROLE_HOME: Record<Role, string> = {
  passenger: "/passenger",
  driver: "/driver",
  admin: "/admin",
};

/** Socket event names shared by client and server. */
export const SOCKET_EVENTS = {
  hello: "hello",
  driverLocation: "driver:location", // driver -> server
  driverPosition: "driver:position", // server -> passengers/admin
  driverOffline: "driver:offline", // server -> passengers/admin
} as const;

export const locationUpdateSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  heading: z.number().min(0).max(360).optional(),
  speed: z.number().min(0).max(70).optional(), // m/s
});
export type LocationUpdate = z.infer<typeof locationUpdateSchema>;

export interface DriverPosition {
  id: string;
  lat: number;
  lng: number;
  heading: number;
  speed: number;
  vehicleType: VehicleType;
  ts: number;
}

export const nearbyQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
  radiusKm: z.coerce.number().min(0.1).max(25).default(3),
  vehicleType: z.enum(VEHICLE_TYPES).optional(),
});

export * from "./geo";

export function normalizeIdentifier(v: string): string {
  const t = v.trim();
  return t.includes("@") ? t.toLowerCase() : t.replace(/\s|-/g, "");
}

export * from "./pricing";

export const PAYMENT_METHODS = ["cash", "wallet", "upi", "card"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const pt = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const createRideSchema = z.object({
  pickup: pt.extend({ address: z.string().max(300).optional() }),
  drop: pt.extend({ address: z.string().max(300).optional() }),
  vehicleType: z.enum(VEHICLE_TYPES),
  paymentMethod: z.enum(PAYMENT_METHODS),
  promoCode: z.string().trim().max(20).optional(),
  scheduledAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), "Invalid date").optional(),
  idempotencyKey: z.string().min(8).max(80),
});
export type CreateRideInput = z.infer<typeof createRideSchema>;

export const estimateQuerySchema = z.object({
  pickupLat: z.coerce.number().min(-90).max(90), pickupLng: z.coerce.number().min(-180).max(180),
  dropLat: z.coerce.number().min(-90).max(90), dropLng: z.coerce.number().min(-180).max(180),
  promo: z.string().trim().max(20).optional(),
});

export interface GuaranteeOffer { guaranteed: boolean; promisedMin: number | null; confidence: number }
export interface FareOption {
  vehicleType: VehicleType;
  guarantee?: GuaranteeOffer; // Pulse wait-time guarantee, present only when it is on
  fare: import("./pricing").FareBreakdown;
  etaMin: number | null; // pickup ETA from nearest driver; null = none nearby
  driversNearby: number;
}
export interface EstimateResponse {
  route: { distanceKm: number; durationMin: number; source: "osrm" | "fallback" };
  options: FareOption[];
  promo: { code: string; valid: boolean; message: string } | null;
}

export interface RideDto {
  id: string;
  status: RideStatus;
  vehicleType: VehicleType;
  pickup: { lat: number; lng: number; address: string | null };
  drop: { lat: number; lng: number; address: string | null };
  estFare: number | null;
  paymentMethod: PaymentMethod | "pass";
  promoCode: string | null;
  scheduledAt: string | null;
  requestedAt: string;
  otp?: string | null; // only sent to the rider
  // Populated once a driver is assigned / for the relevant audience:
  driver?: DriverInfo | null;
  riderName?: string;
  finalFare?: number | null;
  cancelFee?: number;
  tip?: number;
  acceptedAt?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  driverPosition?: { lat: number; lng: number; heading: number; ts: number } | null;
  match?: MatchInfo | null; // "Why this driver?" (rider only)
  guarantee?: { promisedMin: number; met: boolean | null; credit: number } | null;
}

export interface MatchInfo {
  score: number;
  etaMin: number;
  reasons: string[]; // top plain-language reasons
  factors: { key: string; label: string; value: number; contribution: number }[];
  bonus?: number;
}

export interface DriverInfo { id: string; name: string; rating: number; plate: string; vehicleType: VehicleType }

export interface OfferDto {
  offerId: string;
  rideId: string;
  vehicleType: VehicleType;
  riderName: string;
  pickup: { lat: number; lng: number; address: string | null };
  drop: { lat: number; lng: number; address: string | null };
  pickupDistanceKm: number;
  pickupEtaMin: number;
  estFare: number;
  expiresAt: string; // ISO
  bonus?: number; // ₹ extra when a request has waited a long time
}

export const RIDE_EVENTS = {
  status: "ride:status",
  offer: "ride:offer", // server -> driver
  offerExpired: "ride:offer_expired", // server -> driver
  driverPosition: "ride:driver_position", // server -> rider (matched driver only)
} as const;

export const startRideSchema = z.object({ otp: z.string().regex(/^\d{4}$/, "OTP must be 4 digits") });
export const reasonSchema = z.object({ reason: z.string().max(200).optional() });

/** Rider cancellation fees (₹). Free during the grace window after acceptance. */
export const CANCEL_POLICY = { graceSec: 120, driverArriving: 30, arrived: 50 } as const;
export const ACTIVE_RIDE_STATUSES: readonly RideStatus[] = ["requested", "searching", "offered", "accepted", "driver_arriving", "arrived", "in_progress"];
export const MIN_SCHEDULE_AHEAD_MIN = 15;
export const SEARCH_LEAD_MIN = 10;

// ---------------------------------------------------------------- Phase 5: payments, feedback, safety
export const PLATFORM_FEE_RATE = 0.2;
export const RATING_TAGS = {
  toDriver: ["Great driving", "Clean vehicle", "Polite", "On time", "Felt safe"],
  toRider: ["Polite", "On time at pickup", "Easy pickup"],
} as const;
export const TIP_OPTIONS = [10, 20, 50] as const;
export const RATING_WINDOW_DAYS = 3;

export const rateSchema = z.object({
  stars: z.number().int().min(1).max(5),
  tags: z.array(z.string().max(30)).max(5).default([]),
  comment: z.string().trim().max(300).optional(),
  tip: z.number().min(0).max(500).optional(),
});
export const topupSchema = z.object({ amount: z.number().min(50).max(5000), method: z.enum(["upi", "card"]) });
export const contactSchema = z.object({ name: z.string().trim().min(1).max(40), phone: z.string().regex(/^\+?[0-9]{8,15}$/, "Enter a valid phone number") });
export const sosSchema = z.object({
  lat: z.number().min(-90).max(90).optional(), lng: z.number().min(-180).max(180).optional(), note: z.string().trim().max(200).optional(),
});
export const chatSchema = z.object({ rideId: z.string().min(1).max(40), body: z.string().trim().min(1).max(300) });
export const historyQuerySchema = z.object({
  status: z.enum(["all", "completed", "cancelled"]).default("all"),
  range: z.enum(["7d", "30d", "all"]).default("all"),
  q: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.string().optional(), // ISO cursor (requestedAt)
});

export const CHAT_EVENTS = { send: "chat:send", message: "chat:message" } as const;
export const SAFETY_EVENTS = { sos: "sos:raised", sosResolved: "sos:resolved" } as const;

export interface LedgerItem { id: string; at: string; kind: string; amount: number; method: string | null; note: string | null; rideId: string | null; affectsBalance: boolean }
export interface WalletView { balance: number; entries: LedgerItem[] }
export interface EarningsPeriod { trips: number; gross: number; fees: number; net: number; tips: number; passRides: number; subsidy: number }
export interface EarningsView { today: EarningsPeriod; week: EarningsPeriod; total: EarningsPeriod; balance: number; entries: LedgerItem[] }

export interface HistoryItem {
  id: string; status: RideStatus; vehicleType: VehicleType; at: string;
  pickup: string | null; drop: string | null;
  amount: number | null; cancelFee: number; tip: number;
  counterpart: { name: string; rating: number } | null;
  rated: boolean;
}
export interface HistoryPage { items: HistoryItem[]; nextBefore: string | null }
export interface RideDetail {
  ride: RideDto;
  fare: { label: string; amount: number; note?: string }[] | null;
  trace: [number, number, number][];
  myRating: { stars: number; tags: string[]; comment: string | null } | null;
  payment: { method: PaymentMethod | "pass"; amount: number; status: string; platformFee?: number; driverEarning?: number } | null;
  canRate: boolean;
}
export interface ChatMsg { id: string; rideId: string; fromId: string; fromRole: "passenger" | "driver"; body: string; at: string }
export interface TrustedContactDto { id: string; name: string; phone: string }
export interface SosDto {
  id: string; rideId: string; status: "open" | "resolved"; createdAt: string;
  raisedBy: { id: string; name: string; role: Role }; lat: number | null; lng: number | null; note: string | null;
  notified: string[]; trip: { pickup: string | null; drop: string | null; driver: string | null; rider: string | null; plate: string | null; status: RideStatus };
}
export interface ShareView {
  status: RideStatus; vehicleType: VehicleType;
  driver: { firstName: string; rating: number; plate: string } | null;
  pickup: { lat: number; lng: number; address: string | null }; drop: { lat: number; lng: number; address: string | null };
  driverPosition: { lat: number; lng: number; heading: number; ts: number } | null;
  expiresAt: string;
}

// ---------------------------------------------------------------- Phase 6: simulation, admin, pricing config
export const FLEET_STATES = ["idle", "offered", "pickup", "trip", "reposition"] as const;
export type FleetState = (typeof FLEET_STATES)[number];
/** [id, lat, lng, heading, stateIndex, vehicleIndex] — compact tuple to keep batches small. */
export type FleetTuple = [string, number, number, number, number, number];
export interface FleetCluster { lat: number; lng: number; n: number; by: Record<FleetState, number> }
export interface FleetBatch { t: number; total: number; drivers: FleetTuple[]; clusters?: FleetCluster[] }
export const FLEET_EVENTS = { batch: "fleet:batch", viewport: "viewport:set" } as const;
export const viewportSchema = z.object({
  minLat: z.number().min(-90).max(90), maxLat: z.number().min(-90).max(90),
  minLng: z.number().min(-180).max(180), maxLng: z.number().min(-180).max(180),
  zoom: z.number().int().min(1).max(20).default(13),
});
export type Viewport = z.infer<typeof viewportSchema>;

export const simConfigSchema = z.object({
  drivers: z.number().int().min(1).max(1000).default(100),
  riders: z.number().int().min(1).max(1000).default(50),
  speed: z.number().min(1).max(50).default(5),
  seed: z.number().int().min(0).max(2_147_483_647).default(42),
  requestsPerMin: z.number().min(0.1).max(300).default(12), // virtual minutes, at the daily average
  declineRate: z.number().min(0).max(0.9).default(0.15),
  ignoreRate: z.number().min(0).max(0.5).default(0.05),
  driverCancelRate: z.number().min(0).max(0.5).default(0.03),
  riderCancelRate: z.number().min(0).max(0.5).default(0.05),
  routing: z.enum(["fast", "osrm"]).default("fast"),
  startHour: z.number().min(0).max(23.99).default(8),
});
export type SimConfig = z.infer<typeof simConfigSchema>;
export interface SimStatus {
  running: boolean; paused: boolean; config: SimConfig | null; virtualHour: number; virtualElapsedMin: number;
  drivers: Record<FleetState, number> & { total: number };
  riders: { total: number; active: number };
  counters: { requested: number; completed: number; cancelled: number; noDrivers: number; declined: number; ignored: number; errors: number };
  tick: { lastMs: number; p50: number; p95: number; max: number; intervalMs: number };
}

export interface Kpis {
  windowMin: number; requested: number; matched: number; matchRate: number; completed: number; cancelled: number; cancelRate: number;
  noDrivers: number; avgWaitMin: number | null; avgMatchSec: number | null; activeTrips: number; searching: number;
  onlineDrivers: number; busyDrivers: number; utilisation: number; revenue: number; surge: string; at: number;
}
export interface PerfSample { t: number; heapMb: number; rssMb: number; loopP99Ms: number; tickMs: number; drivers: number; activeRides: number }
export interface PerfReport {
  samples: PerfSample[]; seconds: number; tickP50: number; tickP95: number; tickMax: number; loopP99Max: number;
  heapSlopeMbPerMin: number; heapStartMb: number; heapEndMb: number; pass: boolean; notes: string[];
}

export const pricingConfigSchema = z.object({
  autoSurge: z.boolean(),
  manualSurge: z.number().min(1).max(5).nullable(),
  maxSurge: z.number().min(1).max(5),
  rates: z.partialRecord(z.enum(VEHICLE_TYPES), z.object({
    base: z.number().min(0).max(500), perKm: z.number().min(0).max(100), perMin: z.number().min(0).max(20), minFare: z.number().min(0).max(1000),
  }).partial()).default({}),
});
export type PricingConfig = z.infer<typeof pricingConfigSchema>;

export const DISPUTE_CATEGORIES = ["fare", "route", "conduct", "other"] as const;
export const disputeSchema = z.object({ category: z.enum(DISPUTE_CATEGORIES), message: z.string().trim().min(5).max(500) });
export const resolveDisputeSchema = z.object({ action: z.enum(["refund", "dismiss"]), amount: z.number().min(0).max(5000).optional(), note: z.string().trim().max(300).optional() });
export interface DisputeDto {
  id: string; rideId: string; status: "open" | "resolved" | "dismissed"; category: string; message: string; createdAt: string;
  raisedBy: { id: string; name: string; role: Role }; trip: { pickup: string | null; drop: string | null; fare: number | null }; resolution: string | null; refund: number;
}
export interface PendingDriverDto { id: string; name: string; phone: string | null; email: string | null; vehicleType: VehicleType; plate: string; createdAt: string; approvalStatus: "pending" | "approved" | "rejected"; rejectReason: string | null }
export const rejectDriverSchema = z.object({ reason: z.string().trim().min(3).max(200) });

// ---------------------------------------------------------------- Phase 7: Pulse (predictive pre-positioning + wait-time guarantee)
export const PULSE_EVENTS = { suggest: "reposition:suggest", arrived: "reposition:arrived", cancelled: "reposition:cancelled", breach: "guarantee:breach", compare: "compare:update" } as const;
export const pulseConfigSchema = z.object({ enabled: z.boolean(), guarantee: z.boolean() });
export type PulseConfig = z.infer<typeof pulseConfigSchema>;

export interface RepositionDto { id: string; zone: string; to: { lat: number; lng: number }; distanceKm: number; expectedRides: number; bonus: number; expiresAt: string; status: string }
export interface ZoneForecastDto {
  id: string; center: { lat: number; lng: number }; bounds: { minLat: number; maxLat: number; minLng: number; maxLng: number };
  predicted: number; confidence: number; supply: number; gap: number;
}
export interface ForecastView { at: number; horizonMin: number; enabled: boolean; zones: ZoneForecastDto[]; accuracy: { t: number; predicted: number; actual: number }[] }
export interface PulseScoreDto {
  score: number; fairnessBoost: number; idleMin: number;
  parts: { key: string; label: string; value: number; weight: number }[];
  suggestions: { total: number; accepted: number; arrived: number; bonusEarned: number };
}
export interface PulseStatus {
  config: PulseConfig; suggestions: { total: number; accepted: number; arrived: number; ignored: number; expired: number; bonusPaid: number };
  guarantee: { promised: number; kept: number; breached: number; credits: number; keptRate: number | null };
}

export interface CompareBucket { t: number; waitAvgMin: number; etaAvgMin: number; cancelRate: number; deadKm: number; deadKmPerRide: number; requests: number; matched: number; keptRate: number | null }
export interface CompareSummary {
  policy: string; requests: number; matched: number; completed: number; cancelled: number; unmatched: number;
  etaAvgMin: number; etaP95Min: number; waitAvgMin: number; waitP95Min: number; cancelRate: number;
  deadKm: number; pickupKm: number; repositionKm: number; deadKmPerRide: number;
  promises: number; kept: number; keptRate: number | null; creditsInr: number; badgeRate: number; repositionMoves: number; repositionCompliance: number;
}
export interface CompareVerdict {
  etaImprovementPct: number; waitImprovementPct: number; deadKmImprovementPct: number; cancelImprovementPct: number;
  targets: { eta: number; deadKm: number }; etaMet: boolean; deadKmMet: boolean; keptRate: number | null; keptMet: boolean | null; allMet: boolean;
}
export interface CompareSide { series: CompareBucket[]; summary?: CompareSummary }
export interface CompareResultDto {
  id: string; status: "running" | "done" | "error"; progress: number; startedAt: number; finishedAt?: number; error?: string;
  scenario: { seed: number; drivers: number; hours: number; startHour: number; requestsPerMin: number; declineRate: number; priorScale: number };
  reactive: CompareSide; wait: CompareSide; pulse: CompareSide; verdict?: CompareVerdict; verdictVsWait?: CompareVerdict;
}
export const compareRequestSchema = z.object({
  seed: z.number().int().min(0).max(2_147_483_647).default(42), drivers: z.number().int().min(50).max(1500).default(500),
  hours: z.number().min(1).max(12).default(4), startHour: z.number().min(0).max(23).default(7), requestsPerMin: z.number().min(1).max(60).default(11),
  complianceRate: z.number().min(0.1).max(1).default(0.85), priorScale: z.number().min(0.3).max(3).default(1),
});

export * from "./commute";
