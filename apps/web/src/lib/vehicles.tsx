import { Bike, Car, CarFront, Users, type LucideIcon } from "lucide-react";
import type { VehicleType } from "@raaha/shared";

/** Auto-rickshaw first: it's the everyday ride. Display names only; the vehicle ids and fares are unchanged. */
export const RIDE_ORDER: VehicleType[] = ["auto", "bike", "mini", "sedan", "xl"];
export const RIDE_NAME: Record<VehicleType, string> = { auto: "Auto", bike: "Bike", mini: "Cab Economy", sedan: "Cab Premium", xl: "Cab XL" };

export function AutoIcon({ className = "h-6 w-6" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 15V9.5C3 7 5 5 7.5 5H14l3.5 4.5H20a1 1 0 0 1 1 1V15" /><path d="M3 15h18" /><path d="M9 5v5.5h8.5" />
      <circle cx="7" cy="17.5" r="2" /><circle cx="17.5" cy="17.5" r="2" />
    </svg>
  );
}
const ICON: Record<VehicleType, LucideIcon | typeof AutoIcon> = { auto: AutoIcon, bike: Bike, mini: Car, sedan: CarFront, xl: Users };
export function VehicleIcon({ type, className = "h-6 w-6" }: { type: VehicleType; className?: string }) {
  const I = ICON[type] as LucideIcon;
  return <I className={className} aria-hidden />;
}
