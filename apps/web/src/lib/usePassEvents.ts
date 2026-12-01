import { useEffect } from "react";
import { notify } from "./notify";
import { getSocket } from "./socket";
import { useAuth } from "../store/auth";

export const PASS_EVENTS = ["pass:booked", "pass:driver_assigned", "pass:escalated", "pass:late", "pass:missed"] as const;
type Toast = (text: string, kind?: "info" | "success" | "error") => void;

/** Commute Pass rides are booked without the rider doing anything, so these notifications are how they find out. */
export function usePassEvents(toast: Toast, enabled: boolean) {
  const connected = useAuth((s) => s.socketConnected);
  useEffect(() => {
    const s = getSocket();
    if (!s || !enabled) return;
    const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
    const booked = (e: { to: string; pickupAt: string }) => { toast(`Commute Pass: ride to ${e.to} booked for ${time(e.pickupAt)}`, "info"); notify("Commute ride booked", `Pickup ${time(e.pickupAt)} → ${e.to}`); };
    const assigned = (e: { driver: { name: string; plate: string } | null; otp: string; pickupAt: string }) => {
      const d = e.driver ? `${e.driver.name} (${e.driver.plate})` : "Your driver";
      toast(`${d} will pick you up at ${time(e.pickupAt)}. Your OTP is ${e.otp}`, "success"); notify("Your commute driver", `${d} · OTP ${e.otp}`);
    };
    const msg = (kind: "info" | "error") => (e: { message: string }) => { toast(e.message, kind); notify("Commute Pass", e.message); };
    const onEsc = msg("info"), onLate = msg("error"), onMissed = msg("error");
    s.on("pass:booked", booked); s.on("pass:driver_assigned", assigned); s.on("pass:escalated", onEsc); s.on("pass:late", onLate); s.on("pass:missed", onMissed);
    return () => { s.off("pass:booked", booked); s.off("pass:driver_assigned", assigned); s.off("pass:escalated", onEsc); s.off("pass:late", onLate); s.off("pass:missed", onMissed); };
  }, [connected, toast, enabled]);
}
