import type { VehicleType } from "./index";

export interface VehicleConfig {
  label: string; emoji: string; capacity: number; blurb: string;
  base: number; perKm: number; perMin: number; minFare: number;
}

/** Rates in INR. Single source of truth for server quotes and UI labels. */
export const VEHICLES: Record<VehicleType, VehicleConfig> = {
  bike:  { label: "Bike",  emoji: "🏍️", capacity: 1, blurb: "Fastest through traffic", base: 20, perKm: 6,  perMin: 1,   minFare: 35 },
  auto:  { label: "Auto",  emoji: "🛺", capacity: 3, blurb: "Affordable everyday ride", base: 30, perKm: 9,  perMin: 1.2, minFare: 50 },
  mini:  { label: "Mini",  emoji: "🚗", capacity: 4, blurb: "Comfy hatchback",          base: 40, perKm: 11, perMin: 1.5, minFare: 70 },
  sedan: { label: "Sedan", emoji: "🚙", capacity: 4, blurb: "Extra room, top-rated",    base: 55, perKm: 14, perMin: 2,   minFare: 100 },
  xl:    { label: "XL",    emoji: "🚐", capacity: 6, blurb: "Groups & luggage",         base: 70, perKm: 18, perMin: 2.5, minFare: 140 },
};

export const BOOKING_FEE = 5;
export const TAX_RATE = 0.05;
export const MAX_SURGE = 2.5;

export interface Promo { code: string; description: string; type: "percent" | "flat"; value: number; cap?: number; minSubtotal?: number }
export const PROMOS: Promo[] = [
  { code: "RAAHA50", description: "50% off, up to ₹100", type: "percent", value: 50, cap: 100, minSubtotal: 80 },
  { code: "PULSE50", description: "50% off, up to ₹100", type: "percent", value: 50, cap: 100, minSubtotal: 80 },
  { code: "WELCOME20", description: "Flat ₹20 off", type: "flat", value: 20 },
];
export const findPromo = (code?: string | null) => (code ? PROMOS.find((p) => p.code === code.trim().toUpperCase()) : undefined);

export interface ExplainLine { label: string; amount: number; note?: string }
export interface FareBreakdown {
  vehicleType: VehicleType;
  distanceKm: number; durationMin: number;
  total: number; low: number; high: number;
  surgeMult: number; discount: number; promoCode: string | null; promoApplied: boolean;
  explain: ExplainLine[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export type RateOverride = Partial<Pick<VehicleConfig, "base" | "perKm" | "perMin" | "minFare">>;

export function computeFare(vehicleType: VehicleType, distanceKm: number, durationMin: number, opts: { surge?: number; promo?: Promo; rates?: RateOverride; maxSurge?: number; bookingFee?: number } = {}): FareBreakdown {
  const v = { ...VEHICLES[vehicleType], ...opts.rates };
  const surge = Math.min(opts.maxSurge ?? MAX_SURGE, Math.max(1, opts.surge ?? 1));
  const distanceCharge = distanceKm * v.perKm;
  const timeCharge = durationMin * v.perMin;
  const raw = v.base + distanceCharge + timeCharge;
  const metered = Math.max(raw, v.minFare);
  const minAdj = metered - raw;
  const surgeAmt = metered * (surge - 1);
  const subtotal = metered * surge;

  let discount = 0;
  const promo = opts.promo;
  if (promo && subtotal >= (promo.minSubtotal ?? 0)) {
    discount = promo.type === "percent" ? Math.min((subtotal * promo.value) / 100, promo.cap ?? Infinity) : Math.min(promo.value, subtotal);
  }
  const bookingFee = opts.bookingFee ?? BOOKING_FEE;
  const taxable = subtotal - discount + bookingFee;
  const tax = taxable * TAX_RATE;
  const total = Math.round(taxable + tax);

  const explain: ExplainLine[] = [
    { label: "Base fare", amount: r2(v.base) },
    { label: "Distance", amount: r2(distanceCharge), note: `${distanceKm.toFixed(1)} km × ₹${v.perKm}` },
    { label: "Time", amount: r2(timeCharge), note: `${Math.round(durationMin)} min × ₹${v.perMin}` },
  ];
  if (minAdj > 0.005) explain.push({ label: "Minimum fare adjustment", amount: r2(minAdj), note: `Minimum fare is ₹${v.minFare}` });
  if (surge > 1) explain.push({ label: "High-demand surge", amount: r2(surgeAmt), note: `${surge.toFixed(1)}× in your area` });
  if (discount > 0) explain.push({ label: `Promo ${promo!.code}`, amount: -r2(discount), note: promo!.description });
  if (bookingFee > 0) explain.push({ label: "Booking fee", amount: bookingFee });
  explain.push({ label: "Taxes (5% GST)", amount: r2(tax) });
  const sum = explain.reduce((s, l) => s + l.amount, 0);
  const rounding = r2(total - sum);
  if (Math.abs(rounding) >= 0.01) explain.push({ label: "Rounding", amount: rounding });

  return {
    vehicleType, distanceKm: r2(distanceKm), durationMin: r2(durationMin), total,
    low: Math.round(total * 0.95), high: Math.round(total * 1.1),
    surgeMult: surge, discount: r2(discount), promoCode: promo?.code ?? null, promoApplied: discount > 0,
    explain,
  };
}
