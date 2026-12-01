import { MAX_SURGE, pricingConfigSchema, type LatLng, type PricingConfig, type RateOverride, type VehicleType } from "@raaha/shared";
import { prisma } from "./db";
import type { LocationService } from "./location";

const KEY = "pricing";
export const DEFAULT_PRICING: PricingConfig = { autoSurge: false, manualSurge: null, maxSurge: MAX_SURGE, rates: {} };
const ZONE_DEG = 0.02; // ~2 km zones for demand/supply
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Admin-editable pricing: per-vehicle rate overrides and surge.
 * Surge is either a manual global multiplier, or automatic: zone demand (waiting requests) / supply (idle drivers),
 * smoothed per zone so prices don't flicker. Disabled by default.
 */
export class PricingService {
  cfg: PricingConfig = { ...DEFAULT_PRICING, rates: {} };
  private zones = new Map<string, number>();

  async load() {
    const row = await prisma.config.findUnique({ where: { key: KEY } }).catch(() => null);
    if (!row) return this.cfg;
    const parsed = pricingConfigSchema.safeParse(JSON.parse(row.valueJson));
    if (parsed.success) this.cfg = parsed.data;
    return this.cfg;
  }

  async save(next: PricingConfig, adminId?: string) {
    this.cfg = next;
    this.zones.clear();
    const valueJson = JSON.stringify(next);
    await prisma.config.upsert({ where: { key: KEY }, create: { key: KEY, valueJson, updatedBy: adminId }, update: { valueJson, updatedBy: adminId } });
    return this.cfg;
  }

  rates(vt: VehicleType): RateOverride | undefined { return this.cfg.rates[vt]; }

  /** Human label for dashboards. */
  describe(): string {
    if (this.cfg.manualSurge != null) return `manual ${this.cfg.manualSurge.toFixed(1)}×`;
    return this.cfg.autoSurge ? "auto" : "off";
  }

  async surgeFor(p: LatLng, loc?: LocationService): Promise<number> {
    const c = this.cfg;
    if (c.manualSurge != null) return Math.min(c.maxSurge, Math.max(1, c.manualSurge));
    if (!c.autoSurge) return 1;
    const zx = Math.floor(p.lat / ZONE_DEG), zy = Math.floor(p.lng / ZONE_DEG);
    const key = `${zx}:${zy}`;
    const demand = await prisma.ride.count({
      where: { status: { in: ["searching", "offered"] }, pickupLat: { gte: p.lat - ZONE_DEG, lte: p.lat + ZONE_DEG }, pickupLng: { gte: p.lng - ZONE_DEG, lte: p.lng + ZONE_DEG } },
    });
    const supply = loc?.availableNearby(p, 2).length ?? 0;
    const raw = 1 + 0.25 * Math.max(0, demand / Math.max(1, supply) - 1);          // 1 waiting request per idle driver = no surge
    const smoothed = (this.zones.get(key) ?? 1) * 0.7 + raw * 0.3;                // EMA: no flicker
    this.zones.set(key, smoothed);
    return Math.min(c.maxSurge, Math.max(1, r1(smoothed)));
  }
}

/** Process-wide instance (loaded at boot; tests use the defaults). */
export const pricing = new PricingService();
