import { monitorEventLoopDelay } from "node:perf_hooks";
import type { PerfReport, PerfSample } from "@raaha/shared";

const mb = (n: number) => Math.round((n / 1048576) * 10) / 10;
const pct = (xs: number[], p: number) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))]!; };

/** Samples memory, event-loop lag and simulation tick cost; produces a pass/fail performance report. */
export class PerfMonitor {
  samples: PerfSample[] = [];
  private tickMs: number[] = [];
  private h = monitorEventLoopDelay({ resolution: 10 });
  private timer?: NodeJS.Timeout;
  private startedAt = 0;
  constructor(private ctx: () => { drivers: number; activeRides: number }, private intervalMs = 5000, private maxSamples = 4000) {}

  start() {
    if (this.timer) return;
    this.startedAt = Date.now(); this.samples = []; this.tickMs = []; this.h.reset(); this.h.enable();
    this.timer = setInterval(() => this.sample(), this.intervalMs);
    this.timer.unref?.();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; this.h.disable(); }
  recordTick(ms: number) { this.tickMs.push(ms); if (this.tickMs.length > 20_000) this.tickMs.splice(0, 10_000); }

  private sample() {
    (globalThis as { gc?: () => void }).gc?.(); // present when run with --expose-gc: removes GC sawtooth noise from the trend
    const m = process.memoryUsage();
    const recent = this.tickMs.slice(-Math.max(1, Math.round(this.intervalMs / 1000)));
    const c = this.ctx();
    this.samples.push({ t: Date.now(), heapMb: mb(m.heapUsed), rssMb: mb(m.rss), loopP99Ms: Math.round(this.h.percentile(99) / 1e4) / 100, tickMs: Math.round(recent[recent.length - 1] ?? 0), drivers: c.drivers, activeRides: c.activeRides });
    this.h.reset();
    if (this.samples.length > this.maxSamples) this.samples.splice(0, this.samples.length - this.maxSamples);
  }

  /** Least-squares slope of heap vs time (MB/min), ignoring the first `warmupSec` of the run. */
  report(tickIntervalMs: number, warmupSec = 60): PerfReport {
    const steady = this.samples.filter((s) => s.t - this.startedAt >= warmupSec * 1000);
    const pts = steady.length >= 3 ? steady : this.samples;
    let slope = 0;
    if (pts.length >= 3) {
      const t0 = pts[0]!.t, xs = pts.map((p) => (p.t - t0) / 60_000), ys = pts.map((p) => p.heapMb);
      const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
      const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
      slope = den ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0) / den : 0;
    }
    const tickP50 = pct(this.tickMs, 0.5), tickP95 = pct(this.tickMs, 0.95), tickMax = Math.max(0, ...this.tickMs);
    const loopP99Max = Math.max(0, ...this.samples.map((s) => s.loopP99Ms));
    const notes: string[] = [];
    const lagOk = tickP95 < tickIntervalMs * 0.5, loopOk = loopP99Max < 500, memOk = slope < 2;
    if (!lagOk) notes.push(`tick p95 ${tickP95.toFixed(0)} ms is over half the ${tickIntervalMs} ms interval`);
    if (!loopOk) notes.push(`event-loop p99 peaked at ${loopP99Max} ms`);
    if (!memOk) notes.push(`heap grows ${slope.toFixed(2)} MB/min`);
    return {
      samples: this.samples.slice(-240), seconds: Math.round((Date.now() - this.startedAt) / 1000), tickP50, tickP95, tickMax, loopP99Max,
      heapSlopeMbPerMin: Math.round(slope * 100) / 100, heapStartMb: pts[0]?.heapMb ?? 0, heapEndMb: pts[pts.length - 1]?.heapMb ?? 0,
      pass: lagOk && loopOk && memOk, notes,
    };
  }
}
