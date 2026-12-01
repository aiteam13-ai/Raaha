import { useEffect, useState } from "react";
import { Activity, Ban, CarFront, CheckCircle2, Clock, Gauge, IndianRupee, MapPinned, TrendingUp, Zap } from "lucide-react";
import type { ForecastView, Kpis } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { FleetMap } from "../../components/FleetMap";
import { SimPanel } from "../../components/SimPanel";
import { Sparkline } from "../../components/Sparkline";
import { Skeleton, StatCard } from "../../components/ui";
import { PulsePanel } from "../../components/PulsePanel";
import { pulseApi } from "../../lib/api";
import { fmtINR, fmtNum } from "../../lib/format";
import { useAdminFeed } from "../../lib/useAdminFeed";

const pct = (n: number) => `${Math.round(n * 100)}%`;
type Tone = "good" | "warn" | "bad" | undefined;
const band = (v: number, good: number, warn: number, higherIsBetter = true): Tone => (higherIsBetter ? (v >= good ? "good" : v >= warn ? "warn" : "bad") : v <= good ? "good" : v <= warn ? "warn" : "bad");

function KpiGrid({ k, history }: { k: Kpis | null; history: ReturnType<typeof useAdminFeed>["history"] }) {
  if (!k) return <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>;
  const spark = (vals: (number | null)[], c: string, label: string) => <Sparkline values={vals} color={c} label={label} />;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-5 2xl:grid-cols-9">
      <StatCard icon={CarFront} label="Online drivers" value={fmtNum(k.onlineDrivers)} hint={`${fmtNum(k.busyDrivers)} busy`} />
      <StatCard icon={Gauge} label="Utilisation" value={pct(k.utilisation)} tone={k.onlineDrivers ? band(k.utilisation, 0.5, 0.25) : undefined} hint="busy ÷ online" spark={spark(history.map((h) => h.utilisation * 100), "#0F766E", "Utilisation")} />
      <StatCard icon={Activity} label="Active trips" value={fmtNum(k.activeTrips)} hint={`${fmtNum(k.searching)} searching`} spark={spark(history.map((h) => h.activeTrips), "#C2512E", "Active trips")} />
      <StatCard icon={Clock} label="Avg wait" value={k.avgWaitMin == null ? "—" : `${k.avgWaitMin} min`} tone={k.avgWaitMin == null ? undefined : band(k.avgWaitMin, 5, 10, false)} hint={k.avgMatchSec == null ? "request → pickup" : `match in ${k.avgMatchSec}s`} spark={spark(history.map((h) => h.avgWaitMin), "#4338CA", "Average wait")} />
      <StatCard icon={CheckCircle2} label="Match rate" value={pct(k.matchRate)} tone={k.requested ? band(k.matchRate, 0.85, 0.6) : undefined} hint={`${fmtNum(k.matched)}/${fmtNum(k.requested)} · last ${k.windowMin} min`} />
      <StatCard icon={Ban} label="Cancellations" value={pct(k.cancelRate)} tone={k.requested ? band(k.cancelRate, 0.1, 0.25, false) : undefined} hint={`${fmtNum(k.cancelled)} cancelled · ${fmtNum(k.noDrivers)} no driver`} />
      <StatCard icon={TrendingUp} label="Completed" value={fmtNum(k.completed)} hint={`last ${k.windowMin} min`} />
      <StatCard icon={IndianRupee} label="Revenue" value={fmtINR(k.revenue)} hint="fares completed" />
      <StatCard icon={Zap} label="Surge" value={k.surge} hint="pricing mode" />
    </div>
  );
}

export default function Live() {
  const { kpis, sim, setSim, batch, history } = useAdminFeed();
  const [showForecast, setShowForecast] = useState(false);
  const [forecast, setForecast] = useState<ForecastView | null>(null);
  // The forecast is polled (every 10 s) while the overlay or the accuracy chart is wanted; it's cheap server-side.
  useEffect(() => {
    const load = () => pulseApi.forecast(10).then(setForecast).catch(() => {});
    load(); const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, []);
  return (
    <AppShell title="Live operations" wide>
      <div className="space-y-4">
        <KpiGrid k={kpis} history={history} />
        <div className="grid gap-4 xl:grid-cols-[1fr_400px]">
          <div className="space-y-2">
            <FleetMap batch={batch} forecast={showForecast ? forecast : null} showForecast={showForecast} onShowForecast={setShowForecast} className="h-[62dvh] min-h-96" />
            <p className="flex items-center gap-1.5 text-xs text-muted"><MapPinned className="h-3.5 w-3.5" aria-hidden />Only the drivers inside this view are streamed.</p>
          </div>
          <div className="space-y-4"><PulsePanel showForecast={showForecast} onShowForecast={setShowForecast} forecast={forecast} /><SimPanel sim={sim} onStatus={setSim} /></div>
        </div>
      </div>
    </AppShell>
  );
}
