import { destinationPoint, haversineKm, type LatLng, type VehicleType } from "@raaha/shared";
import type { Rng } from "./rng";

export const CITY_CENTER: LatLng = { lat: 12.9759, lng: 77.6055 }; // Bengaluru
export const CITY_RADIUS_KM = 9;

/** Hour-of-day bump on a 24 h circle (so a 22:00 peak wraps past midnight). */
const bump = (h: number, mu: number, sigma: number) => { const d = Math.min(Math.abs(h - mu), 24 - Math.abs(h - mu)); return Math.exp(-(d * d) / (2 * sigma * sigma)); };

export interface Hotspot { id: string; name: string; at: LatLng; radiusKm: number; weight: (hour: number) => number }

/** Where demand comes from, by time of day. */
export const HOTSPOTS: Hotspot[] = [
  { id: "office", name: "Manyata Tech Park", at: { lat: 13.0475, lng: 77.6205 }, radiusKm: 1.0, weight: (h) => 1.0 * bump(h, 9, 1.4) + 1.2 * bump(h, 18, 1.6) + 0.1 },
  { id: "station", name: "City Railway Station", at: { lat: 12.9784, lng: 77.5716 }, radiusKm: 0.7, weight: (h) => 0.9 * bump(h, 7.5, 2) + 1.0 * bump(h, 20, 2.5) + 0.2 },
  { id: "mall", name: "Phoenix Marketcity", at: { lat: 12.9958, lng: 77.6969 }, radiusKm: 0.8, weight: (h) => 0.9 * bump(h, 13, 2) + 1.1 * bump(h, 19, 2.5) + 0.1 },
  { id: "nightlife", name: "Indiranagar 12th Main", at: { lat: 12.9719, lng: 77.6412 }, radiusKm: 0.6, weight: (h) => 1.3 * bump(h, 22, 2) + 0.8 * bump(h, 0.5, 2) + 0.05 },
  { id: "residential", name: "Koramangala", at: { lat: 12.9352, lng: 77.6245 }, radiusKm: 1.4, weight: (h) => 0.9 * bump(h, 8, 1.5) + 0.9 * bump(h, 21, 2) + 0.3 },
];

/** Citywide demand multiplier (≈0.3 overnight … ≈1.5 at the rush-hour peaks). */
export function intensity(hour: number): number {
  return 0.3 + 0.9 * bump(hour, 9, 1.8) + 1.0 * bump(hour, 18.5, 2) + 0.35 * bump(hour, 13, 2.5) + 0.3 * bump(hour, 22, 1.8);
}

export const hotspotWeights = (hour: number) => HOTSPOTS.map((h) => h.weight(hour));

const jitter = (rng: Rng, c: LatLng, radiusKm: number): LatLng => destinationPoint(c, rng.float(0, 360), Math.sqrt(rng.next()) * radiusKm);
const uniformCity = (rng: Rng) => jitter(rng, CITY_CENTER, CITY_RADIUS_KM);

export function samplePickup(rng: Rng, hour: number): { at: LatLng; name: string } {
  if (rng.chance(0.25)) return { at: uniformCity(rng), name: "Sim pickup" }; // background demand everywhere
  const h = HOTSPOTS[rng.weighted(hotspotWeights(hour))]!;
  return { at: jitter(rng, h.at, h.radiusKm), name: h.name };
}

/** Drop-offs go to another hotspot 55% of the time, otherwise anywhere in the city; never closer than 1.2 km. */
export function sampleDrop(rng: Rng, from: LatLng): { at: LatLng; name: string } {
  for (let i = 0; i < 8; i++) {
    const useHot = rng.chance(0.55);
    const h = useHot ? rng.pick(HOTSPOTS) : null;
    const at = h ? jitter(rng, h.at, h.radiusKm) : uniformCity(rng);
    if (haversineKm(from, at) >= 1.2) return { at, name: h?.name ?? "Sim drop" };
  }
  return { at: destinationPoint(from, rng.float(0, 360), 3), name: "Sim drop" };
}

const VEHICLE_MIX: [VehicleType, number][] = [["mini", 0.38], ["auto", 0.25], ["bike", 0.2], ["sedan", 0.12], ["xl", 0.05]];
export const sampleVehicle = (rng: Rng): VehicleType => VEHICLE_MIX[rng.weighted(VEHICLE_MIX.map((v) => v[1]))]![0];
export const FLEET_MIX = VEHICLE_MIX;
const PAYMENTS = [["cash", 0.5], ["upi", 0.3], ["wallet", 0.2]] as const;
export const samplePayment = (rng: Rng) => PAYMENTS[rng.weighted(PAYMENTS.map((p) => p[1]))]![0];
export const BASE_SPEED_KMH: Record<VehicleType, number> = { bike: 30, auto: 26, mini: 28, sedan: 28, xl: 26 };

/** Initial driver positions: half clustered around the current hotspots, half spread across the city. */
export function sampleDriverStart(rng: Rng, hour: number): LatLng {
  if (rng.chance(0.5)) return uniformCity(rng);
  const h = HOTSPOTS[rng.weighted(hotspotWeights(hour))]!;
  return jitter(rng, h.at, h.radiusKm * 2);
}
