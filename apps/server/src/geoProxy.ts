import { fallbackRoute, type LatLng, type RouteInfo } from "@raaha/shared";

const UA = "RAAHARideApp/0.1 (hackathon prototype)";
const OSRM = process.env.OSRM_URL ?? "https://router.project-osrm.org";
const NOMINATIM = process.env.NOMINATIM_URL ?? "https://nominatim.openstreetmap.org";

class TtlCache<V> {
  private m = new Map<string, { v: V; exp: number }>();
  constructor(private ttlMs: number, private max = 500) {}
  get(k: string): V | undefined {
    const e = this.m.get(k);
    if (!e) return undefined;
    if (Date.now() > e.exp) { this.m.delete(k); return undefined; }
    return e.v;
  }
  set(k: string, v: V) {
    if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value!);
    this.m.set(k, { v, exp: Date.now() + this.ttlMs });
  }
}

export interface Place { label: string; lat: number; lng: number }

const routeCache = new TtlCache<RouteInfo>(10 * 60_000);
const searchCache = new TtlCache<Place[]>(60 * 60_000);
const reverseCache = new TtlCache<Place>(60 * 60_000);

// Nominatim's usage policy: max 1 request/second. Serialize and space calls.
let nominatimChain: Promise<unknown> = Promise.resolve();
function nominatimFetch(path: string): Promise<unknown> {
  const run = nominatimChain.then(async () => {
    const res = await fetch(`${NOMINATIM}${path}`, { headers: { "User-Agent": UA, "Accept-Language": "en" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`nominatim ${res.status}`);
    return res.json();
  });
  nominatimChain = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, 1000)));
  return run;
}

const r5 = (n: number) => n.toFixed(5);

/** When true, routes are straight-line estimates (no OSRM calls). Used by large simulations. */
export const routing = { offline: false };

export async function getRoute(from: LatLng, to: LatLng): Promise<RouteInfo> {
  if (routing.offline) return fallbackRoute(from, to);
  const key = `${r5(from.lat)},${r5(from.lng)}>${r5(to.lat)},${r5(to.lng)}`;
  const hit = routeCache.get(key);
  if (hit) return hit;
  try {
    const url = `${OSRM}/route/v1/driving/${from.lng},${from.lat};${to.lng},${to.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(4000) });
    if (!res.ok) throw new Error(`osrm ${res.status}`);
    const j = (await res.json()) as { routes?: { distance: number; duration: number; geometry: { coordinates: [number, number][] } }[] };
    const r = j.routes?.[0];
    if (!r) throw new Error("no route");
    const info: RouteInfo = {
      distanceKm: r.distance / 1000, durationMin: r.duration / 60, source: "osrm",
      geometry: r.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
    };
    routeCache.set(key, info);
    return info;
  } catch {
    return fallbackRoute(from, to); // not cached so we retry OSRM next time
  }
}

export async function searchPlaces(q: string, near?: LatLng): Promise<Place[]> {
  const key = `${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lng.toFixed(1)}` : ""}`;
  const hit = searchCache.get(key);
  if (hit) return hit;
  try {
    const view = near ? `&viewbox=${near.lng - 0.5},${near.lat + 0.5},${near.lng + 0.5},${near.lat - 0.5}` : "";
    const rows = (await nominatimFetch(`/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}${view}`)) as { display_name: string; lat: string; lon: string }[];
    const out = rows.map((r) => ({ label: r.display_name, lat: Number(r.lat), lng: Number(r.lon) }));
    searchCache.set(key, out);
    return out;
  } catch { return []; }
}

export async function reversePlace(p: LatLng): Promise<Place> {
  const key = `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;
  const hit = reverseCache.get(key);
  if (hit) return hit;
  try {
    const r = (await nominatimFetch(`/reverse?format=jsonv2&lat=${p.lat}&lon=${p.lng}`)) as { display_name?: string };
    const out = { label: r.display_name ?? `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`, lat: p.lat, lng: p.lng };
    reverseCache.set(key, out);
    return out;
  } catch { return { label: `${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`, lat: p.lat, lng: p.lng }; }
}
