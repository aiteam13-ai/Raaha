/** Tunable dispatch policy. All weights live here so they can be tuned and A/B tested in one place. */
export const WEIGHTS = {
  eta: 0.40,        // pickup proximity (road ETA)
  rating: 0.15,     // driver quality
  acceptance: 0.15, // predicted acceptance probability
  heading: 0.10,    // already moving toward the pickup
  fairness: 0.10,   // idle the longest → boost
  reposition: 0.10, // pre-positioned for this zone (Phase 7)
  cancelRisk: 0.20, // penalty
} as const;
export type Weights = { [K in keyof typeof WEIGHTS]: number };

export const RADII_KM = [1, 2, 4] as const;     // expanding search
export const ESCALATED_RADIUS_KM = 8;           // added after escalation
export const MIN_CANDIDATES = 3;                // stop expanding once we have a real choice
export const ETA_MAX_MIN = 15;                  // ETA at/above this scores 0
export const FAIRNESS_CAP_MIN = 20;             // idle time that earns the full fairness boost
export const BATCH_GREEDY_LIMIT = 60;           // above this many simultaneous requests, skip Hungarian
export const DECLINE_COOLDOWN_MS = 15_000;      // a driver who just declined isn't re-offered right away
export const ROAD_FACTOR = 1.35;
export const CITY_KMH = 25;
