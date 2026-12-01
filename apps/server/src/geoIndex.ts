import { haversineKm, type DriverPosition, type LatLng, type VehicleType } from "@raaha/shared";

const CELL = 0.01; // degrees ≈ 1.1 km
const cellKey = (cx: number, cy: number) => `${cx}:${cy}`;
const cellOf = (p: LatLng) => [Math.floor(p.lat / CELL), Math.floor(p.lng / CELL)] as const;

/** In-memory grid-bucket geo index. Swappable for Redis GEO later without changing callers. */
export class GeoIndex {
  private items = new Map<string, DriverPosition>();
  private cells = new Map<string, Set<string>>();

  upsert(p: DriverPosition) {
    const prev = this.items.get(p.id);
    const [cx, cy] = cellOf(p);
    const key = cellKey(cx, cy);
    if (prev) {
      const [px, py] = cellOf(prev);
      const pk = cellKey(px, py);
      if (pk !== key) this.removeFromCell(pk, p.id);
    }
    let set = this.cells.get(key);
    if (!set) this.cells.set(key, (set = new Set()));
    set.add(p.id);
    this.items.set(p.id, p);
  }

  remove(id: string): boolean {
    const prev = this.items.get(id);
    if (!prev) return false;
    const [cx, cy] = cellOf(prev);
    this.removeFromCell(cellKey(cx, cy), id);
    return this.items.delete(id);
  }

  get(id: string) { return this.items.get(id); }
  get size() { return this.items.size; }
  all() { return [...this.items.values()]; }

  /** Drivers within radiusKm of center, nearest first. */
  nearby(center: LatLng, radiusKm: number, vehicleType?: VehicleType): (DriverPosition & { distanceKm: number })[] {
    const dLat = radiusKm / 111;
    const dLng = radiusKm / (111 * Math.max(0.01, Math.cos((center.lat * Math.PI) / 180)));
    const [x0, y0] = cellOf({ lat: center.lat - dLat, lng: center.lng - dLng });
    const [x1, y1] = cellOf({ lat: center.lat + dLat, lng: center.lng + dLng });
    const out: (DriverPosition & { distanceKm: number })[] = [];
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        const set = this.cells.get(cellKey(x, y));
        if (!set) continue;
        for (const id of set) {
          const d = this.items.get(id)!;
          if (vehicleType && d.vehicleType !== vehicleType) continue;
          const distanceKm = haversineKm(center, d);
          if (distanceKm <= radiusKm) out.push({ ...d, distanceKm });
        }
      }
    }
    return out.sort((a, b) => a.distanceKm - b.distanceKm);
  }

  /** All drivers inside a lat/lng box (inclusive). */
  inBounds(b: { minLat: number; maxLat: number; minLng: number; maxLng: number }): DriverPosition[] {
    const [x0, y0] = cellOf({ lat: b.minLat, lng: b.minLng }), [x1, y1] = cellOf({ lat: b.maxLat, lng: b.maxLng });
    const out: DriverPosition[] = [];
    // A very wide box has more cells than drivers: scan drivers instead.
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > this.items.size) {
      for (const d of this.items.values()) if (d.lat >= b.minLat && d.lat <= b.maxLat && d.lng >= b.minLng && d.lng <= b.maxLng) out.push(d);
      return out;
    }
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const set = this.cells.get(cellKey(x, y));
      if (!set) continue;
      for (const id of set) { const d = this.items.get(id)!; if (d.lat >= b.minLat && d.lat <= b.maxLat && d.lng >= b.minLng && d.lng <= b.maxLng) out.push(d); }
    }
    return out;
  }

  private removeFromCell(key: string, id: string) {
    const set = this.cells.get(key);
    if (!set) return;
    set.delete(id);
    if (set.size === 0) this.cells.delete(key);
  }
}
