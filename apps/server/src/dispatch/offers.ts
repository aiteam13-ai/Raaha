import type { OfferDto } from "@raaha/shared";

export interface Offer { id: string; rideId: string; driverId: string; payload: OfferDto; timer: NodeJS.Timeout }

/**
 * In-memory book of pending offers and driver holds.
 * `claim` is synchronous and exclusive, so accept / decline / timeout / cancel can never all win.
 */
export class OfferBook {
  private byId = new Map<string, Offer>();
  private byRide = new Map<string, Offer>();
  private holds = new Map<string, string>(); // driverId -> rideId (reserved while an offer is pending/being sent)

  isHeld(driverId: string) { return this.holds.has(driverId); }
  /** Reserve a driver for a ride. Returns false if already reserved. */
  hold(driverId: string, rideId: string): boolean {
    if (this.holds.has(driverId)) return false;
    this.holds.set(driverId, rideId);
    return true;
  }
  release(driverId: string) { this.holds.delete(driverId); }

  add(o: Omit<Offer, "timer">, ttlMs: number, onExpire: (offerId: string) => void): Offer {
    const timer = setTimeout(() => onExpire(o.id), ttlMs);
    timer.unref?.();
    const offer: Offer = { ...o, timer };
    this.byId.set(o.id, offer); this.byRide.set(o.rideId, offer);
    return offer;
  }

  private remove(o: Offer): Offer {
    clearTimeout(o.timer);
    this.byId.delete(o.id);
    if (this.byRide.get(o.rideId) === o) this.byRide.delete(o.rideId);
    return o;
  }

  /** Exclusively take an offer if it's still pending for that driver (accept / decline path). */
  claim(offerId: string, driverId: string): Offer | null {
    const o = this.byId.get(offerId);
    return o && o.driverId === driverId ? this.remove(o) : null;
  }
  /** Take an offer by id regardless of driver (timeout path). */
  take(offerId: string): Offer | null {
    const o = this.byId.get(offerId);
    return o ? this.remove(o) : null;
  }
  /** Take the pending offer for a ride (cancel path). */
  takeForRide(rideId: string): Offer | null {
    const o = this.byRide.get(rideId);
    return o ? this.remove(o) : null;
  }
  hasOfferForRide(rideId: string) { return this.byRide.has(rideId); }
  pendingFor(driverId: string): OfferDto | null {
    for (const o of this.byId.values()) if (o.driverId === driverId) return o.payload;
    return null;
  }
  stop() { for (const o of [...this.byId.values()]) this.remove(o); this.holds.clear(); }
}
