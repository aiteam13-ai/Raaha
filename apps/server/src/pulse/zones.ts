import type { LatLng } from "@raaha/shared";
import { CITY_CENTER } from "../sim/demand";

/**
 * Square grid over the city used for demand forecasting. 1 km zones by default: 500 m cells are too sparse
 * to forecast at city-scale request volumes (a cell sees well under one request per 10 minutes).
 */
export const ZONE_KM = Number(process.env.ZONE_KM ?? 1);
const KM_LAT = 111.2;
const KM_LNG = 111.2 * Math.cos((12.97 * Math.PI) / 180); // fixed reference latitude: fine at city scale
const ORIGIN = { lat: CITY_CENTER.lat - 15 / KM_LAT, lng: CITY_CENTER.lng - 15 / KM_LNG }; // 30 × 30 km box

export type ZoneId = string; // "row:col"
export const zoneOf = (p: LatLng): ZoneId =>
  `${Math.floor(((p.lat - ORIGIN.lat) * KM_LAT) / ZONE_KM)}:${Math.floor(((p.lng - ORIGIN.lng) * KM_LNG) / ZONE_KM)}`;

export const parseZone = (id: ZoneId): [number, number] => { const [r, c] = id.split(":"); return [Number(r), Number(c)]; };

export function zoneCenter(id: ZoneId): LatLng {
  const [r, c] = parseZone(id);
  return { lat: ORIGIN.lat + ((r + 0.5) * ZONE_KM) / KM_LAT, lng: ORIGIN.lng + ((c + 0.5) * ZONE_KM) / KM_LNG };
}

export function neighbours(id: ZoneId): ZoneId[] {
  const [r, c] = parseZone(id), out: ZoneId[] = [];
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) if (dr || dc) out.push(`${r + dr}:${c + dc}`);
  return out;
}

/** Zone ids whose centre is within `radiusKm` of a point. */
export function zonesNear(p: LatLng, radiusKm: number): ZoneId[] {
  const [r0, c0] = parseZone(zoneOf(p)), span = Math.ceil(radiusKm / ZONE_KM) + 1, out: ZoneId[] = [];
  for (let r = r0 - span; r <= r0 + span; r++) for (let c = c0 - span; c <= c0 + span; c++) {
    const id = `${r}:${c}`, z = zoneCenter(id);
    if (Math.hypot((z.lat - p.lat) * KM_LAT, (z.lng - p.lng) * KM_LNG) <= radiusKm) out.push(id);
  }
  return out;
}

/** The rectangle a zone covers, for map overlays. */
export function zoneBounds(id: ZoneId) {
  const c = zoneCenter(id);
  return { minLat: c.lat - ZONE_KM / 2 / KM_LAT, maxLat: c.lat + ZONE_KM / 2 / KM_LAT, minLng: c.lng - ZONE_KM / 2 / KM_LNG, maxLng: c.lng + ZONE_KM / 2 / KM_LNG };
}
