import { useCallback, useEffect, useState } from "react";
import { Route as RouteIcon } from "lucide-react";
import { RIDE_EVENTS, type RideDto } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { Card, Chip, EmptyState, Select, type Tone } from "../../components/ui";
import { rideApi } from "../../lib/api";
import { fmtINR, fmtTime } from "../../lib/format";
import { RIDE_NAME } from "../../lib/vehicles";
import { getSocket } from "../../lib/socket";
import { useAuth } from "../../store/auth";

type Row = RideDto & { riderName: string };
const TONE: Record<string, Tone> = { completed: "success", cancelled_by_rider: "alert", cancelled_by_driver: "warn", no_drivers: "neutral", in_progress: "info", searching: "warn" };
export default function Rides() {
  const connected = useAuth((s) => s.socketConnected);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState("all");
  const load = useCallback(() => { rideApi.adminList().then((r) => setRows(r.rides)).catch(() => {}); }, []);
  useEffect(load, [load, connected]);
  useEffect(() => {
    const s = getSocket(); if (!s) return;
    let t: ReturnType<typeof setTimeout>;
    const on = () => { clearTimeout(t); t = setTimeout(load, 1000); }; // coalesce bursts (a busy simulation emits many events)
    s.on(RIDE_EVENTS.status, on);
    return () => { clearTimeout(t); s.off(RIDE_EVENTS.status, on); };
  }, [connected, load]);
  const shown = status === "all" ? rows : rows.filter((r) => r.status === status);
  const statuses = ["all", ...new Set(rows.map((r) => r.status))];
  return (
    <AppShell title="Recent rides">
      <Card className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-sm text-muted">Last 50 rides, live.</p>
          <Select aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)} className="w-52">
            {statuses.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}
          </Select>
        </div>
        {shown.length === 0 ? <EmptyState icon={RouteIcon} title="No rides yet" text="Rides appear here the moment they are requested." /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-muted"><tr><th className="py-2 pr-3">Rider</th><th className="pr-3">Status</th><th className="pr-3">Vehicle</th><th className="pr-3 text-right">Fare</th><th className="pl-3">Requested</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.id} className="border-t border-line">
                    <td className="py-2.5 pr-3 font-medium">{r.riderName}</td>
                    <td className="pr-3"><Chip tone={TONE[r.status] ?? "neutral"}>{r.status.replace(/_/g, " ")}</Chip></td>
                    <td className="pr-3">{RIDE_NAME[r.vehicleType]}</td><td className="pr-3 text-right font-bold tabular-nums">{fmtINR(r.finalFare ?? r.estFare ?? 0)}{r.paymentMethod === "pass" && <span className="ml-1 text-xs font-medium text-muted">pass</span>}</td>
                    <td className="pl-3 text-muted">{fmtTime(r.scheduledAt ?? r.requestedAt)}{r.scheduledAt ? " (sched.)" : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </AppShell>
  );
}
