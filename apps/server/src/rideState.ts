import type { RideStatus } from "@raaha/shared";

/** Allowed ride status transitions (PRD §7). Anything else is rejected. */
export const TRANSITIONS: Record<RideStatus, readonly RideStatus[]> = {
  requested: ["searching", "cancelled_by_rider", "expired"],
  searching: ["offered", "no_drivers", "cancelled_by_rider", "expired"],
  offered: ["accepted", "searching", "no_drivers", "cancelled_by_rider"],
  accepted: ["driver_arriving", "cancelled_by_rider", "cancelled_by_driver"],
  driver_arriving: ["arrived", "cancelled_by_rider", "cancelled_by_driver"],
  arrived: ["in_progress", "cancelled_by_rider", "cancelled_by_driver"],
  in_progress: ["completed"],
  completed: [], cancelled_by_rider: [], cancelled_by_driver: [], no_drivers: [], expired: [],
};

export const canTransition = (from: RideStatus, to: RideStatus) => TRANSITIONS[from].includes(to);
export const isTerminal = (s: RideStatus) => TRANSITIONS[s].length === 0;

export class TransitionError extends Error {
  constructor(public from: RideStatus, public to: RideStatus) { super(`Illegal ride transition ${from} → ${to}`); }
}
export function assertTransition(from: RideStatus, to: RideStatus) {
  if (!canTransition(from, to)) throw new TransitionError(from, to);
}
