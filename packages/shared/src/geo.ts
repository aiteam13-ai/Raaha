export interface LatLng { lat: number; lng: number }

const R = 6371; // km
const rad = (d: number) => (d * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial bearing a→b in degrees [0,360). */
export function bearingDeg(a: LatLng, b: LatLng): number {
  const y = Math.sin(rad(b.lng - a.lng)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lng - a.lng));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point reached from `a` travelling `km` along `bearing` degrees. */
export function destinationPoint(a: LatLng, bearing: number, km: number): LatLng {
  const d = km / R, brg = rad(bearing), lat1 = rad(a.lat), lng1 = rad(a.lng);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg));
  const lng2 = lng1 + Math.atan2(Math.sin(brg) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: deg(lat2), lng: ((deg(lng2) + 540) % 360) - 180 };
}

export function pathLengthKm(path: LatLng[]): number {
  let t = 0;
  for (let i = 1; i < path.length; i++) t += haversineKm(path[i - 1]!, path[i]!);
  return t;
}

/** Position and heading after travelling `km` along a polyline (clamped to the end). */
export function pointAlong(path: LatLng[], km: number): { pos: LatLng; heading: number; done: boolean } {
  if (path.length === 0) throw new Error("empty path");
  if (path.length === 1) return { pos: path[0]!, heading: 0, done: true };
  let left = Math.max(0, km);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!, seg = haversineKm(a, b);
    if (left <= seg) {
      const f = seg === 0 ? 0 : left / seg;
      return { pos: { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f }, heading: bearingDeg(a, b), done: false };
    }
    left -= seg;
  }
  const last = path[path.length - 1]!;
  return { pos: last, heading: bearingDeg(path[path.length - 2]!, last), done: true };
}

/** Straight-line route used when the routing service is unreachable. */
export function fallbackRoute(from: LatLng, to: LatLng) {
  const distanceKm = haversineKm(from, to) * 1.35; // road factor
  return { distanceKm, durationMin: (distanceKm / 25) * 60, geometry: [from, to], source: "fallback" as const };
}

export interface RouteInfo {
  distanceKm: number;
  durationMin: number;
  geometry: LatLng[];
  source: "osrm" | "fallback";
}
