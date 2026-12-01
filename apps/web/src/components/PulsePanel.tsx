import { useCallback, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import type { ForecastView, PulseStatus } from "@raaha/shared";
import { ApiError, pulseApi } from "../lib/api";
import { fmtINR } from "../lib/format";
import { LineChart } from "./LineChart";
import { Button, Card, Toggle, useToast } from "./ui";

function Row({ label, sub, on, busy, onChange }: { label: string; sub: string; on: boolean; busy: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className={`flex items-center justify-between gap-3 rounded-2xl border-2 p-3 transition ${on ? "border-saffron bg-brand-50 dark:bg-saffron/10" : "border-line"}`}>
      <span><span className="block text-sm font-bold">{label}</span><span className="block text-xs text-muted">{sub}</span></span>
      <Toggle checked={on} disabled={busy} onChange={onChange} label={label} />
    </div>
  );
}

/** Live-page controls for RAAHA Predict: switches, outcome counters, and forecast accuracy. */
export function PulsePanel({ showForecast, onShowForecast, forecast }: { showForecast: boolean; onShowForecast: (v: boolean) => void; forecast: ForecastView | null }) {
  const toast = useToast();
  const [st, setSt] = useState<PulseStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { pulseApi.status().then(setSt).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, [load]);

  async function set(next: { enabled: boolean; guarantee: boolean }) {
    setBusy(true);
    try { setSt(await pulseApi.setConfig(next)); toast(next.enabled ? "RAAHA Predict is on" : "RAAHA Predict is off", "success"); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't update RAAHA Predict", "error"); }
    finally { setBusy(false); }
  }
  const c = st?.config ?? { enabled: false, guarantee: true };
  const acc = forecast?.accuracy ?? [];
  const stat = (v: string, l: string) => <div className="rounded-2xl bg-sand/60 p-2.5 dark:bg-surface-2"><div className="text-lg font-extrabold tabular-nums">{v}</div><div className="text-muted">{l}</div></div>;
  return (
    <Card className="space-y-3">
      <h3 className="flex items-center gap-2 font-extrabold"><Sparkles className="h-4 w-4 text-saffron" aria-hidden />RAAHA Predict</h3>
      <Row label="Predictive pre-positioning" sub="Suggest idle drivers move toward zones about to get busy" on={c.enabled} busy={busy || !st} onChange={(v) => set({ enabled: v, guarantee: c.guarantee })} />
      <Row label="Wait-time guarantee" sub="Promise a pickup time when confident; credit riders when we're >2 min late" on={c.guarantee} busy={busy || !st || !c.enabled} onChange={(v) => set({ enabled: c.enabled, guarantee: v })} />
      <div className="flex items-center justify-between rounded-2xl bg-sand/60 px-4 py-2.5 dark:bg-surface-2"><span className="text-sm font-semibold">Show demand heatmap on the map</span><Toggle checked={showForecast} onChange={onShowForecast} label="Show demand heatmap" /></div>
      {st && (
        <div className="grid grid-cols-2 gap-2 text-center text-xs">
          {stat(String(st.suggestions.total), "tips sent (24 h)")}
          {stat(`${st.suggestions.total ? Math.round((st.suggestions.accepted / st.suggestions.total) * 100) : 0}%`, `followed · ${st.suggestions.arrived} arrived`)}
          {stat(fmtINR(Math.round(st.suggestions.bonusPaid)), "bonuses paid")}
          {stat(st.guarantee.keptRate == null ? "—" : `${st.guarantee.keptRate}%`, `promises kept · ${st.guarantee.breached} broken`)}
        </div>
      )}
      {acc.length > 1 && <LineChart title="Forecast vs actual requests (per 5 min)" height={110} series={[{ label: "Forecast", color: "#4338CA", values: acc.map((a) => a.predicted), dashed: true }, { label: "Actual", color: "#0F766E", values: acc.map((a) => a.actual) }]} />}
      {st && st.guarantee.credits > 0 && <p className="text-xs text-muted">{fmtINR(Math.round(st.guarantee.credits))} credited to riders for late pickups.</p>}
      <Button variant="ghost" size="sm" onClick={load}>Refresh</Button>
    </Card>
  );
}
