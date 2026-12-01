import { bearingDeg, type LatLng } from "@raaha/shared";
import { ETA_MAX_MIN, FAIRNESS_CAP_MIN, WEIGHTS, type Weights } from "./config";

export interface DriverFeatures {
  etaMin: number;
  rating: number;               // 1–5
  acceptanceRate: number;       // 0–1 (historical → predicted acceptance)
  cancelRate: number;           // 0–1
  position: LatLng;
  heading?: number | null;      // degrees
  speedMps?: number | null;
  idleSince?: Date | null;
  repositionBonus?: number;     // 0–1, set by the Phase 7 pre-position engine
}

export type FactorKey = "eta" | "rating" | "acceptance" | "heading" | "fairness" | "reposition" | "cancelRisk";
export interface Factor { key: FactorKey; label: string; value: number; weight: number; contribution: number }
export interface ScoreResult { score: number; factors: Factor[]; reasons: string[] }

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const LABELS: Record<FactorKey, string> = {
  eta: "Pickup time", rating: "Rating", acceptance: "Acceptance rate", heading: "Heading your way",
  fairness: "Waiting time", reposition: "Pre-positioned", cancelRisk: "Cancellation risk",
};

/** Angular difference in degrees, 0–180. */
const angleDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

export function scoreDriver(f: DriverFeatures, pickup: LatLng, now = Date.now(), w: Weights = WEIGHTS): ScoreResult {
  const moving = (f.speedMps ?? 0) > 1 && f.heading != null;
  const toPickup = bearingDeg(f.position, pickup);
  const idleMin = f.idleSince ? Math.max(0, (now - f.idleSince.getTime()) / 60_000) : 0;

  const v: Record<FactorKey, number> = {
    eta: clamp01(1 - f.etaMin / ETA_MAX_MIN),
    rating: clamp01((f.rating - 1) / 4),
    acceptance: clamp01(f.acceptanceRate),
    heading: moving ? 1 - angleDiff(f.heading!, toPickup) / 180 : 0.5, // unknown/stationary → neutral
    fairness: clamp01(idleMin / FAIRNESS_CAP_MIN),
    reposition: clamp01(f.repositionBonus ?? 0),
    cancelRisk: clamp01(f.cancelRate),
  };
  const factors: Factor[] = (Object.keys(v) as FactorKey[]).map((key) => ({
    key, label: LABELS[key], value: v[key], weight: w[key],
    contribution: (key === "cancelRisk" ? -1 : 1) * w[key] * v[key],
  }));
  const score = factors.reduce((s, x) => s + x.contribution, 0);

  const phrase: Partial<Record<FactorKey, string>> = {
    eta: `${Math.max(1, Math.round(f.etaMin))} min away`,
    rating: `${f.rating.toFixed(1)}★ rated`,
    acceptance: "Reliable — accepts most rides",
    heading: "Already heading your way",
    fairness: "Has been waiting longest for a ride",
    reposition: "Positioned nearby for demand",
  };
  const reasons = factors
    .filter((x) => x.key !== "cancelRisk" && x.value >= 0.5 && x.contribution > 0.02)
    .sort((a, b) => b.contribution - a.contribution)
    .slice(0, 2)
    .map((x) => phrase[x.key]!);
  return { score, factors, reasons };
}
