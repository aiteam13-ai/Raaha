import { computeFare, type LatLng, type VehicleType } from "@raaha/shared";
import { getRoute } from "../geoProxy";
import type { LocationService } from "../location";
import { pricing } from "../pricing";

export interface LegFares {
  fareHomeToOffice: number; fareOfficeToHome: number;       // pass fares: no booking ("search") fee, no surge
  payHomeToOffice: number; payOfficeToHome: number;         // what the same trips cost booked one by one right now
  distanceKm: number; durationMin: number; surgeNow: number;
}

/** Route fares from the EXISTING estimator (same route lookup and fare engine as a normal quote). */
export async function legFares(home: LatLng, office: LatLng, vt: VehicleType, loc?: LocationService): Promise<LegFares> {
  const [there, back] = await Promise.all([getRoute(home, office), getRoute(office, home)]);
  const [surgeA, surgeB] = await Promise.all([pricing.surgeFor(home, loc), pricing.surgeFor(office, loc)]);
  const base = { rates: pricing.rates(vt), maxSurge: pricing.cfg.maxSurge };
  const pass = (r: typeof there) => computeFare(vt, r.distanceKm, r.durationMin, { ...base, surge: 1, bookingFee: 0 }).total;
  const normal = (r: typeof there, surge: number) => computeFare(vt, r.distanceKm, r.durationMin, { ...base, surge }).total;
  return {
    fareHomeToOffice: pass(there), fareOfficeToHome: pass(back), payHomeToOffice: normal(there, surgeA), payOfficeToHome: normal(back, surgeB),
    distanceKm: Math.round(there.distanceKm * 10) / 10, durationMin: Math.round(there.durationMin), surgeNow: Math.max(surgeA, surgeB),
  };
}
