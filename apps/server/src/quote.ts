import { VEHICLE_TYPES, computeFare, findPromo, type EstimateResponse, type LatLng } from "@raaha/shared";
import { haversineKm } from "@raaha/shared";
import { getRoute } from "./geoProxy";
import type { LocationService } from "./location";
import { pricing } from "./pricing";
import type { PulseService } from "./pulse/service";

const ROAD_FACTOR = 1.35, CITY_KMH = 25;
export const etaMinutes = (km: number) => Math.max(1, Math.ceil(((km * ROAD_FACTOR) / CITY_KMH) * 60));

export async function quote(pickup: LatLng, drop: LatLng, promoCode: string | undefined, loc?: LocationService, pulse?: PulseService): Promise<EstimateResponse> {
  const route = await getRoute(pickup, drop);
  const promo = findPromo(promoCode);
  const surge = await pricing.surgeFor(pickup, loc);
  const nearby = loc?.availableNearby(pickup, 5) ?? [];
  const options = await Promise.all(VEHICLE_TYPES.map(async (vt) => {
    const mine = nearby.filter((d) => d.vehicleType === vt);
    return {
      vehicleType: vt,
      fare: computeFare(vt, route.distanceKm, route.durationMin, { surge, promo, rates: pricing.rates(vt), maxSurge: pricing.cfg.maxSurge }),
      etaMin: mine[0] ? etaMinutes(mine[0].distanceKm) : null,
      driversNearby: mine.length,
      ...(pulse ? { guarantee: await pulse.guaranteeFor(pickup, vt) } : {}),
    };
  }));
  let promoInfo: EstimateResponse["promo"] = null;
  if (promoCode?.trim()) {
    promoInfo = promo
      ? { code: promo.code, valid: true, message: promo.description }
      : { code: promoCode.trim().toUpperCase(), valid: false, message: "That promo code isn't valid" };
  }
  return { route: { distanceKm: route.distanceKm, durationMin: route.durationMin, source: route.source }, options, promo: promoInfo };
}

export const tooClose = (a: LatLng, b: LatLng) => haversineKm(a, b) < 0.1;
