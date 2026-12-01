import type { LatLng } from "@raaha/shared";
import { haversineKm } from "@raaha/shared";
import { CITY_KMH, ROAD_FACTOR } from "./config";

/** Straight-line distance inflated by a road factor, at city speed. */
export const fallbackEtaSec = (km: number) => Math.round(((km * ROAD_FACTOR) / CITY_KMH) * 3600);

interface Entry { sec: number; exp: number }
export interface EtaOptions { osrmUrl?: string; fetcher?: typeof fetch; ttlMs?: number; max?: number; timeoutMs?: number }

/**
 * Pickup ETAs from many drivers to one point in a single OSRM /table call.
 * Results are cached (LRU + TTL, ~10 m grid) and any failure falls back to haversine × road factor.
 */
export class EtaService {
  private cache = new Map<string, Entry>();
  hits = 0; misses = 0; fallbacks = 0;
  /** Skip the network entirely and use the haversine estimate (large simulations). */
  offline = false;
  private o: Required<EtaOptions>;

  constructor(o: EtaOptions = {}) {
    this.o = {
      osrmUrl: o.osrmUrl ?? process.env.OSRM_URL ?? "https://router.project-osrm.org",
      fetcher: o.fetcher ?? fetch, ttlMs: o.ttlMs ?? 30_000, max: o.max ?? 5000, timeoutMs: o.timeoutMs ?? 2500,
    };
  }

  private key(a: LatLng, b: LatLng) { return `${a.lat.toFixed(4)},${a.lng.toFixed(4)}>${b.lat.toFixed(4)},${b.lng.toFixed(4)}`; }
  private get(k: string): number | undefined {
    const e = this.cache.get(k);
    if (!e) return undefined;
    if (Date.now() > e.exp) { this.cache.delete(k); return undefined; }
    this.cache.delete(k); this.cache.set(k, e); // refresh LRU position
    return e.sec;
  }
  private set(k: string, sec: number) {
    if (this.cache.size >= this.o.max) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(k, { sec, exp: Date.now() + this.o.ttlMs });
  }

  /** ETA in seconds for each origin → dest. Order matches `origins`. */
  async etas(origins: LatLng[], dest: LatLng): Promise<number[]> {
    if (this.offline) return origins.map((o) => fallbackEtaSec(haversineKm(o, dest)));
    const out: number[] = new Array(origins.length);
    const miss: number[] = [];
    origins.forEach((o, i) => {
      const hit = this.get(this.key(o, dest));
      if (hit !== undefined) { out[i] = hit; this.hits++; } else { miss.push(i); this.misses++; }
    });
    for (let s = 0; s < miss.length; s += 90) { // OSRM public server limits table size
      const idx = miss.slice(s, s + 90);
      const res = await this.table(idx.map((i) => origins[i]!), dest);
      idx.forEach((i, k) => {
        const v = res[k];
        if (v == null) { out[i] = fallbackEtaSec(haversineKm(origins[i]!, dest)); this.fallbacks++; }
        else { out[i] = v; this.set(this.key(origins[i]!, dest), v); }
      });
    }
    return out;
  }

  private async table(origins: LatLng[], dest: LatLng): Promise<(number | null)[]> {
    try {
      const coords = [dest, ...origins].map((p) => `${p.lng},${p.lat}`).join(";");
      const sources = origins.map((_, i) => i + 1).join(";");
      const url = `${this.o.osrmUrl}/table/v1/driving/${coords}?sources=${sources}&destinations=0&annotations=duration`;
      const res = await this.o.fetcher(url, { signal: AbortSignal.timeout(this.o.timeoutMs) });
      if (!res.ok) throw new Error(`osrm ${res.status}`);
      const j = (await res.json()) as { durations?: (number | null)[][] };
      if (!j.durations || j.durations.length !== origins.length) throw new Error("bad table");
      return j.durations.map((row) => row[0] ?? null);
    } catch {
      return origins.map(() => null); // → per-origin haversine fallback
    }
  }
}
