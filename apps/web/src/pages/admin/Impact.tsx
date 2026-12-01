import { useEffect, useState } from "react";
import type { CompareResultDto, CompareSummary, CompareVerdict } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { LineChart } from "../../components/LineChart";
import { Play } from "lucide-react";
import { Button, Card, inputCls, useToast } from "../../components/ui";
import { ApiError, pulseApi } from "../../lib/api";
import { getSocket } from "../../lib/socket";
import { useAuth } from "../../store/auth";

const C = { reactive: "#C2512E", wait: "#9993B3", pulse: "#4338CA" };
const field = `${inputCls} !min-h-10 !rounded-xl !px-3 !text-sm`;
const hhmm = (sec: number, start: number) => { const h = (start + sec / 3600) % 24; return `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`; };

function Pct({ v, target }: { v: number; target?: number }) {
  const good = v > 0, met = target != null && v >= target;
  return <span className={`font-bold ${good ? "text-peacock" : v < 0 ? "text-terracotta" : ""}`}>{v > 0 ? "−" : v < 0 ? "+" : ""}{Math.abs(v).toFixed(1)}%{target != null && <span className={`ml-1 text-xs font-normal ${met ? "text-peacock" : "text-amber-600"}`}>{met ? `✓ ≥${target}%` : `target ${target}%`}</span>}</span>;
}
function Verdict({ title, sub, v }: { title: string; sub: string; v: CompareVerdict }) {
  return (
    <Card className="space-y-1 text-sm">
      <p className="font-bold">{title}</p><p className="text-xs text-muted">{sub}</p>
      <div className="flex justify-between"><span>Pickup ETA</span><Pct v={v.etaImprovementPct} target={v.targets.eta} /></div>
      <div className="flex justify-between"><span>Dead mileage / ride</span><Pct v={v.deadKmImprovementPct} target={v.targets.deadKm} /></div>
      <div className="flex justify-between"><span>Rider wait (incl. matching)</span><Pct v={v.waitImprovementPct} /></div>
      <div className="flex justify-between"><span>Cancellations</span><Pct v={v.cancelImprovementPct} /></div>
    </Card>
  );
}

export default function Impact() {
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const [res, setRes] = useState<CompareResultDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ drivers: 500, requestsPerMin: 11, hours: 4, seed: 42, complianceRate: 0.85 });

  useEffect(() => { pulseApi.compareLatest().then((r) => { if (r.result) setRes(r.result); }).catch(() => {}); }, []);
  useEffect(() => {
    const s = getSocket(); if (!s) return;
    const on = (r: CompareResultDto) => setRes(r);
    s.on("compare:update", on);
    return () => { s.off("compare:update", on); };
  }, [connected]);

  async function run() {
    setBusy(true);
    try { const r = await pulseApi.compareRun({ ...f, startHour: 7 }); setRes(r.result); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't start the comparison", "error"); }
    finally { setBusy(false); }
  }
  const running = res?.status === "running";
  const set = (k: keyof typeof f, v: number) => setF((x) => ({ ...x, [k]: v }));
  const start = res?.scenario.startHour ?? 7;
  const xs = res?.pulse.series.map((b) => hhmm(b.t, start)) ?? [];
  const lbl: [string, string] | undefined = xs.length > 1 ? [xs[0]!, xs[xs.length - 1]!] : undefined;
  const col = (side: "reactive" | "wait" | "pulse", k: "waitAvgMin" | "cancelRate" | "deadKmPerRide" | "keptRate") => res?.[side].series.map((b) => b[k]) ?? [];
  const sums: [string, CompareSummary | undefined, string][] = [["Drivers chase the surge map", res?.reactive.summary, C.reactive], ["Drivers wait in place", res?.wait.summary, C.wait], ["RAAHA Predict", res?.pulse.summary, C.pulse]];

  return (
    <AppShell title="RAAHA Predict impact" wide>
      <div className="space-y-4">
        <Card className="space-y-3">
          <div>
            <h2 className="text-lg font-bold">Reactive dispatch vs RAAHA Predict — same riders, same drivers, same day</h2>
            <p className="text-sm text-muted">A fast, deterministic model of the city replays one seeded day of demand three ways and measures what changes. It runs the real scoring, batching, forecasting and planning code.</p>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {([["Drivers", "drivers", 50, 1500, 10], ["Requests / min", "requestsPerMin", 1, 60, 1], ["Hours", "hours", 1, 12, 1], ["Seed", "seed", 0, 1e9, 1], ["Drivers who follow tips", "complianceRate", 0.1, 1, 0.05]] as const).map(([label, k, min, max, step]) => (
              <label key={k} className="block text-xs"><span className="text-muted">{label}</span>
                <input type="number" className={field} value={f[k]} min={min} max={max} step={step} disabled={running} onChange={(e) => set(k, Number(e.target.value))} /></label>
            ))}
            <div className="flex items-end"><Button className="w-full" icon={Play} loading={busy} disabled={running} onClick={run}>Run comparison</Button></div>
          </div>
          {running && <div role="progressbar" aria-valuenow={Math.round(res!.progress * 100)} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded bg-sand dark:bg-surface-2"><div className="h-full bg-brand-500 transition-all" style={{ width: `${Math.round(res!.progress * 100)}%` }} /></div>}
          {res?.status === "error" && <p className="text-sm text-terracotta">The comparison failed: {res.error}</p>}
        </Card>

        {res && (
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><LineChart title="Average wait to pickup (minutes)" unit=" min" xLabels={lbl} series={[{ label: "Surge-chasing", color: C.reactive, values: col("reactive", "waitAvgMin") }, { label: "Waiting", color: C.wait, values: col("wait", "waitAvgMin"), dashed: true }, { label: "RAAHA Predict", color: C.pulse, values: col("pulse", "waitAvgMin") }]} /></Card>
            <Card><LineChart title="Cancellations (% of requests)" unit="%" xLabels={lbl} series={[{ label: "Surge-chasing", color: C.reactive, values: col("reactive", "cancelRate") }, { label: "Waiting", color: C.wait, values: col("wait", "cancelRate"), dashed: true }, { label: "RAAHA Predict", color: C.pulse, values: col("pulse", "cancelRate") }]} /></Card>
            <Card><LineChart title="Dead mileage per completed ride (km)" unit=" km" xLabels={lbl} series={[{ label: "Surge-chasing", color: C.reactive, values: col("reactive", "deadKmPerRide") }, { label: "Waiting", color: C.wait, values: col("wait", "deadKmPerRide"), dashed: true }, { label: "RAAHA Predict", color: C.pulse, values: col("pulse", "deadKmPerRide") }]} /></Card>
            <Card><LineChart title="Wait-time promises kept (%)" unit="%" xLabels={lbl} series={[{ label: "RAAHA Predict", color: C.pulse, values: col("pulse", "keptRate") }, { label: "Surge-chasing*", color: C.reactive, values: col("reactive", "keptRate"), dashed: true }]} /><p className="mt-1 text-[11px] text-muted">*Hypothetical: the same promise logic applied to the baseline, to show how often it would have been broken.</p></Card>
          </div>
        )}

        {res?.status === "done" && res.verdict && res.verdictVsWait && (
          <>
            <div className="grid gap-4 md:grid-cols-2">
              <Verdict title="RAAHA Predict vs drivers who chase the surge map" sub="The realistic status quo: uncoordinated drivers rush to where demand was a few minutes ago." v={res.verdict} />
              <Verdict title="RAAHA Predict vs drivers who wait where they are" sub="The most favourable baseline for empty mileage: nobody drives unless they have a passenger." v={res.verdictVsWait} />
            </div>
            <Card className="space-y-1 text-sm">
              <p className="font-bold">How to read this</p>
              <p className="text-muted">Each baseline is a different assumption about what idle drivers do, and the real world sits between them. Against drivers who <b>chase the surge map</b>, RAAHA Predict covers the same ground with far fewer empty kilometres and fewer cancellations. Against drivers who <b>wait in place</b>, RAAHA Predict is much faster for riders but drives more empty kilometres to get there. Neither baseline shows both targets (−25% ETA and −20% dead mileage) at once.</p>
            </Card>
          </>
        )}

        {res?.status === "done" && (
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase text-muted"><tr><th className="py-1 pr-3">{res.scenario.requestsPerMin * 1} req/min · {res.scenario.drivers} drivers · {res.scenario.hours} h</th>{sums.map(([n, , c]) => <th key={n} className="pr-3" style={{ color: c }}>{n}</th>)}</tr></thead>
              <tbody>
                {([["Requests", "requests"], ["Completed", "completed"], ["Avg pickup ETA (min)", "etaAvgMin"], ["P95 pickup ETA (min)", "etaP95Min"], ["Avg rider wait (min)", "waitAvgMin"], ["Cancelled or unserved (%)", "cancelRate"], ["Dead km total", "deadKm"], ["…of which repositioning", "repositionKm"], ["Dead km per ride", "deadKmPerRide"], ["Driver moves", "repositionMoves"], ["Promises kept (%)", "keptRate"], ["Credits paid (₹)", "creditsInr"]] as const).map(([label, k]) => (
                  <tr key={k} className="border-t border-line"><td className="py-1.5 pr-3 text-muted">{label}</td>{sums.map(([n, s]) => <td key={n} className="pr-3 font-medium">{s?.[k] ?? "—"}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </AppShell>
  );
}
