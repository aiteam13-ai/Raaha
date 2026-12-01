import { useEffect, useState } from "react";
import { ChevronDown, Pause, Play, RotateCcw } from "lucide-react";
import type { PerfReport, SimConfig, SimStatus } from "@raaha/shared";
import { adminApi, ApiError } from "../lib/api";
import { Button, Card, Chip, SegmentedControl, useToast, inputCls } from "./ui";

const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${String(Math.floor((h % 1) * 60)).padStart(2, "0")}`;
const field = `${inputCls} !min-h-10 !rounded-xl !px-3 !text-sm`;

function Num({ label, value, onChange, step = 1, min, max, disabled }: { label: string; value: number; onChange: (n: number) => void; step?: number; min?: number; max?: number; disabled?: boolean }) {
  return (
    <label className="block text-xs">
      <span className="font-semibold text-muted">{label}</span>
      <input type="number" className={field} value={Number.isFinite(value) ? value : ""} step={step} min={min} max={max} disabled={disabled} onChange={(e) => onChange(e.target.value === "" ? NaN : Number(e.target.value))} />
    </label>
  );
}

export function SimPanel({ sim, onStatus }: { sim: SimStatus | null; onStatus: (s: SimStatus) => void }) {
  const toast = useToast();
  const [cfg, setCfg] = useState<SimConfig>({ drivers: 100, riders: 50, speed: 5, seed: 42, requestsPerMin: 12, declineRate: 0.15, ignoreRate: 0.05, driverCancelRate: 0.03, riderCancelRate: 0.05, routing: "fast", startHour: 8 });
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [perf, setPerf] = useState<PerfReport | null>(null);
  const running = !!sim?.running;
  const has = !!sim && sim.drivers.total > 0;

  useEffect(() => { if (sim?.config) setCfg(sim.config); }, [sim?.config?.seed, sim?.config?.drivers]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!running) return;
    const load = () => adminApi.simPerf().then((r) => setPerf(r.report)).catch(() => {});
    load(); const t = setInterval(load, 10_000);
    return () => clearInterval(t);
  }, [running]);

  async function act(fn: () => Promise<{ status: SimStatus }>, ok?: string) {
    setBusy(true);
    try { onStatus((await fn()).status); if (ok) toast(ok, "success"); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Simulation request failed", "error"); }
    finally { setBusy(false); setConfirmReset(false); }
  }
  const set = <K extends keyof SimConfig>(k: K, v: SimConfig[K]) => setCfg((c) => ({ ...c, [k]: v }));
  const valid = [cfg.drivers, cfg.riders, cfg.requestsPerMin, cfg.seed, cfg.startHour].every(Number.isFinite);
  const speed = sim?.config?.speed ?? cfg.speed;

  return (
    <Card className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="font-extrabold">Simulation</h3>
        <Chip tone={running ? "success" : "neutral"} dot>{running ? "Running" : sim?.paused ? "Paused" : "Stopped"}</Chip>
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <Num label="Drivers" value={cfg.drivers} min={1} max={1000} onChange={(n) => set("drivers", n)} disabled={running || has} />
        <Num label="Riders" value={cfg.riders} min={1} max={1000} onChange={(n) => set("riders", n)} disabled={running || has} />
        <Num label="Requests / min (avg)" value={cfg.requestsPerMin} step={1} min={0.1} max={300} onChange={(n) => set("requestsPerMin", n)} disabled={running} />
        <Num label="Seed" value={cfg.seed} min={0} onChange={(n) => set("seed", n)} disabled={running || has} />
        <Num label="Start hour (0–24)" value={cfg.startHour} step={0.5} min={0} max={23.5} onChange={(n) => set("startHour", n)} disabled={running || has} />
        <label className="block text-xs"><span className="font-semibold text-muted">Routing</span>
          <select className={field} value={cfg.routing} onChange={(e) => set("routing", e.target.value as SimConfig["routing"])} disabled={running}>
            <option value="fast">Fast (estimated roads)</option><option value="osrm">Real roads (OSRM, small fleets)</option>
          </select>
        </label>
      </div>
      {has && !running && <p className="text-xs text-muted">Drivers, riders, seed and start hour are locked until you reset.</p>}

      <div>
        <p className="mb-1.5 text-xs font-semibold text-muted">Speed (virtual time)</p>
        <SegmentedControl label="Simulation speed" value={String(speed)} onChange={(v) => (running ? void act(() => adminApi.simSpeed(Number(v))) : set("speed", Number(v)))}
          options={[1, 5, 20, 50].map((s) => ({ value: String(s), label: `${s}×` }))} />
      </div>

      <details className="group rounded-2xl border border-line px-3 text-xs">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between font-semibold text-muted">Behaviour (probabilities)<ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden /></summary>
        <div className="grid grid-cols-2 gap-2.5 pb-3">
          <Num label="Driver declines" value={cfg.declineRate} step={0.05} min={0} max={0.9} onChange={(n) => set("declineRate", n)} disabled={running} />
          <Num label="Driver ignores" value={cfg.ignoreRate} step={0.01} min={0} max={0.5} onChange={(n) => set("ignoreRate", n)} disabled={running} />
          <Num label="Driver cancels" value={cfg.driverCancelRate} step={0.01} min={0} max={0.5} onChange={(n) => set("driverCancelRate", n)} disabled={running} />
          <Num label="Rider cancels" value={cfg.riderCancelRate} step={0.01} min={0} max={0.5} onChange={(n) => set("riderCancelRate", n)} disabled={running} />
        </div>
      </details>

      <div className="grid grid-cols-3 gap-2">
        <Button icon={Play} size="sm" loading={busy && !running} disabled={running || busy || !valid} onClick={() => act(() => adminApi.simStart(cfg), "Simulation started")}>{sim?.paused ? "Resume" : "Start"}</Button>
        <Button icon={Pause} size="sm" variant="secondary" disabled={!running || busy} onClick={() => act(() => adminApi.simStop(), "Paused")}>Pause</Button>
        {confirmReset
          ? <Button variant="danger" size="sm" disabled={busy} onClick={() => act(() => adminApi.simReset(), "Simulation data cleared")}>Confirm</Button>
          : <Button icon={RotateCcw} size="sm" variant="secondary" disabled={!has || busy || running} onClick={() => setConfirmReset(true)}>Reset</Button>}
      </div>
      {!running && <button className="min-h-10 text-xs font-semibold text-indigo-deep underline underline-offset-2 disabled:opacity-40 dark:text-saffron" onClick={() => set("seed", Math.floor(Math.random() * 1_000_000))} disabled={has}>New random seed</button>}

      {sim && has && (
        <div className="space-y-3 border-t border-line pt-3 text-xs">
          <div className="flex items-center justify-between rounded-2xl bg-indigo-deep px-4 py-2.5 text-white dark:bg-surface-2"><span className="text-white/70">Virtual clock</span><b className="text-base tabular-nums">{hhmm(sim.virtualHour)} <span className="text-xs font-medium text-white/70">+{sim.virtualElapsedMin} min</span></b></div>
          <div className="grid grid-cols-4 gap-1.5 text-center">
            {(["idle", "offered", "pickup", "trip"] as const).map((k) => <div key={k} className="rounded-2xl bg-sand/60 py-1.5 dark:bg-surface-2"><div className="text-sm font-extrabold tabular-nums">{sim.drivers[k]}</div><div className="text-muted">{k}</div></div>)}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-muted">
            <span>riders active <b className="text-ink">{sim.riders.active}/{sim.riders.total}</b></span><span>requested <b className="text-ink">{sim.counters.requested}</b></span><span>done <b className="text-ink">{sim.counters.completed}</b></span>
            <span>cancelled <b className="text-ink">{sim.counters.cancelled}</b></span><span>no drivers <b className="text-ink">{sim.counters.noDrivers}</b></span>
            <span className={sim.counters.errors ? "text-terracotta" : ""}>errors <b>{sim.counters.errors}</b></span>
          </div>
          <div className="flex justify-between"><span className="text-muted">Tick time (p95 / budget)</span><b>{sim.tick.p95} / {sim.tick.intervalMs} ms</b></div>
          {perf && running && (
            <div className={`rounded-2xl p-2.5 ${perf.pass ? "bg-emerald-50 dark:bg-emerald-900/20" : "bg-brand-50 dark:bg-saffron/10"}`}>
              <b>{perf.pass ? "Healthy" : "Check performance"}</b> · heap {perf.heapEndMb} MB ({perf.heapSlopeMbPerMin >= 0 ? "+" : ""}{perf.heapSlopeMbPerMin} MB/min) · loop lag p99 {perf.loopP99Max} ms
              {perf.notes.length > 0 && <div className="text-amber-700 dark:text-saffron">{perf.notes.join("; ")}</div>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
