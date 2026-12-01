import type { DriverPosition, LatLng, VehicleType } from "@raaha/shared";
import { RADII_KM, MIN_CANDIDATES } from "./config";

export interface Candidate { id: string; pos: DriverPosition; distanceKm: number }
export type NearbyFn = (center: LatLng, radiusKm: number, vehicleType: VehicleType) => (DriverPosition & { distanceKm: number })[];

export interface CandidateContext {
  radiiKm?: readonly number[];
  minCount?: number;
  /** Drivers that already saw (and passed on) this ride. */
  exclude: ReadonlySet<string>;
  isBusy: (id: string) => boolean;
  recentlyDeclined?: (id: string) => boolean;
}

/**
 * Expanding-radius candidate search: try 1 km, then 2 km, then 4 km …, stopping as soon as
 * there are enough candidates to make scoring meaningful. Filters out busy, excluded and recently-declined drivers.
 */
export function generateCandidates(nearby: NearbyFn, pickup: LatLng, vehicleType: VehicleType, ctx: CandidateContext): Candidate[] {
  const radii = ctx.radiiKm ?? RADII_KM;
  const min = ctx.minCount ?? MIN_CANDIDATES;
  let found: Candidate[] = [];
  for (const r of radii) {
    found = nearby(pickup, r, vehicleType)
      .filter((d) => !ctx.exclude.has(d.id) && !ctx.isBusy(d.id) && !ctx.recentlyDeclined?.(d.id))
      .map((d) => ({ id: d.id, pos: d, distanceKm: d.distanceKm }));
    if (found.length >= min) break;
  }
  return found;
}
