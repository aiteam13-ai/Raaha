import { useEffect, useRef, useState } from "react";
import { FLEET_EVENTS, type FleetBatch, type Kpis, type SimStatus } from "@raaha/shared";
import { adminApi } from "./api";
import { getSocket } from "./socket";
import { useAuth } from "../store/auth";

export interface KpiPoint { at: number; avgWaitMin: number | null; activeTrips: number; utilisation: number; searching: number }

/** Live admin data: KPIs + simulation status pushed every 3 s, plus the viewport-filtered fleet snapshot. */
export function useAdminFeed() {
  const connected = useAuth((s) => s.socketConnected);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [sim, setSim] = useState<SimStatus | null>(null);
  const [batch, setBatch] = useState<FleetBatch | null>(null);
  const [history, setHistory] = useState<KpiPoint[]>([]);
  const pushed = useRef(0);

  useEffect(() => {
    adminApi.kpis().then(setKpis).catch(() => {});
    adminApi.sim().then((r) => setSim(r.status)).catch(() => {});
  }, [connected]);

  useEffect(() => {
    const s = getSocket();
    if (!s) return;
    const onKpis = (k: Kpis) => {
      setKpis(k);
      setHistory((h) => [...h.slice(-59), { at: k.at, avgWaitMin: k.avgWaitMin, activeTrips: k.activeTrips, utilisation: k.utilisation, searching: k.searching }]);
      pushed.current++;
    };
    const onSim = (x: SimStatus) => setSim(x);
    const onBatch = (b: FleetBatch) => setBatch(b);
    s.on("admin:kpis", onKpis); s.on("sim:status", onSim); s.on(FLEET_EVENTS.batch, onBatch);
    return () => { s.off("admin:kpis", onKpis); s.off("sim:status", onSim); s.off(FLEET_EVENTS.batch, onBatch); };
  }, [connected]);

  return { kpis, sim, setSim, batch, history };
}
