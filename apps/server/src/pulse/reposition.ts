import { haversineKm, type LatLng } from "@raaha/shared";
import { hungarian } from "../dispatch/batch";
import { ROAD_FACTOR } from "../dispatch/config";
import { zoneCenter, zoneOf, type ZoneId } from "./zones";

export interface IdleDriver { id: string; pos: LatLng; /** minutes since this driver last moved/finished a job (for cooldown) */ idleMin?: number }
export interface RepositionConfig {
  horizonMin: number;       // forecast window the planner reasons about
  maxMoveKm: number;        // never ask a driver to drive further than this
  minDeficit: number;       // ignore zones short by less than this many drivers
  minConfidence: number;    // ignore zones whose forecast we don't trust
  needPerRide: number;      // drivers wanted per forecast ride (a driver serves ≈1 ride per horizon)
  maxMovesPerRound: number; // cap churn per planning round
  bonusBase: number; bonusPerKm: number; bonusMax: number; // ₹
}
export const DEFAULT_REPOSITION: RepositionConfig = {
  // Tuned by grid search on training seeds 1–2 and validated on held-out seeds 101–103 (see README: "How Pulse was tuned").
  horizonMin: 10, maxMoveKm: 5, minDeficit: 0.4, minConfidence: 0.3, needPerRide: 1, maxMovesPerRound: 60,
  bonusBase: 15, bonusPerKm: 12, bonusMax: 80,
};

export interface ZoneSupplyInput { zone: ZoneId; predicted: number; confidence: number }
export interface Move { driverId: string; zone: ZoneId; to: LatLng; distanceKm: number; expectedRides: number; bonus: number }

/**
 * Decide who should move where. A zone is "short" when forecast demand (× confidence) exceeds the idle
 * drivers already there or heading there. Idle drivers in zones with surplus (or no expected demand) are
 * the donors. We solve a min-total-distance assignment of donors to deficit slots (Hungarian algorithm) so
 * drivers move as little as possible, and one slot per missing driver so a zone is never overcrowded.
 */
export function planRepositions(zones: ZoneSupplyInput[], idle: IdleDriver[], inbound: Map<ZoneId, number>, cfg: RepositionConfig = DEFAULT_REPOSITION): Move[] {
  // current supply per zone (idle drivers physically there + already on their way)
  const supply = new Map<ZoneId, number>();
  for (const d of idle) { const z = zoneOf(d.pos); supply.set(z, (supply.get(z) ?? 0) + 1); }
  for (const [z, n] of inbound) supply.set(z, (supply.get(z) ?? 0) + n);

  const need = new Map<ZoneId, number>();
  for (const z of zones) need.set(z.zone, z.predicted * cfg.needPerRide * Math.min(1, z.confidence / Math.max(cfg.minConfidence, 0.01) > 1 ? 1 : z.confidence));

  // slots: one entry per missing driver, most valuable zones first
  const slots: { zone: ZoneId; pred: number; deficit: number }[] = [];
  for (const z of zones) {
    if (z.confidence < cfg.minConfidence) continue;
    const deficit = (need.get(z.zone) ?? 0) - (supply.get(z.zone) ?? 0);
    if (deficit < cfg.minDeficit) continue;
    for (let i = 0; i < Math.min(4, Math.ceil(deficit)); i++) slots.push({ zone: z.zone, pred: z.predicted, deficit });
  }
  if (!slots.length) return [];

  // donors: drivers sitting where there's more supply than forecast demand
  const donors = idle.filter((d) => {
    const z = zoneOf(d.pos);
    return (supply.get(z) ?? 0) - (need.get(z) ?? 0) >= 0.9 && (need.get(z) ?? 0) < 1; // genuinely surplus, not just "a little busy"
  });
  if (!donors.length) return [];

  const BIG = 1e6;
  const cost = slots.map((s) => donors.map((d) => {
    const km = haversineKm(d.pos, zoneCenter(s.zone)) * ROAD_FACTOR;
    return km > cfg.maxMoveKm ? BIG : km - 0.15 * Math.min(6, s.pred); // cheaper to serve juicier zones, but distance dominates
  }));
  const pick = hungarian(cost);

  const chosen: Move[] = [];
  const filled = new Map<ZoneId, number>();
  pick.forEach((j, i) => {
    if (j < 0 || cost[i]![j]! >= BIG) return;
    const s = slots[i]!, d = donors[j]!, to = zoneCenter(s.zone);
    const distanceKm = haversineKm(d.pos, to) * ROAD_FACTOR;
    const have = (supply.get(s.zone) ?? 0) + (filled.get(s.zone) ?? 0);
    filled.set(s.zone, (filled.get(s.zone) ?? 0) + 1);
    chosen.push({
      driverId: d.id, zone: s.zone, to, distanceKm: Math.round(distanceKm * 100) / 100,
      expectedRides: Math.round((s.pred / (have + 1)) * 10) / 10,
      bonus: Math.min(cfg.bonusMax, Math.round(cfg.bonusBase + cfg.bonusPerKm * distanceKm)),
    });
  });
  // shortest, most valuable moves first, capped so a round can't empty the whole city
  return chosen.sort((a, b) => b.expectedRides / (b.distanceKm + 0.5) - a.expectedRides / (a.distanceKm + 0.5)).slice(0, cfg.maxMovesPerRound);
}
