import type { Server } from "socket.io";
import { PULSE_EVENTS, compareRequestSchema, type CompareResultDto } from "@raaha/shared";
import { prisma } from "../db";
import { HttpError } from "../rides";
import { runComparison, type CompareResult } from "./compare";
import { DEFAULT_SCENARIO, DEFAULT_TUNING } from "./world";
import type { z } from "zod";

const KEY = "compare:last";
const dto = (r: CompareResult): CompareResultDto => r as unknown as CompareResultDto;

/** Runs the reactive-vs-Pulse comparison in the background (one at a time) and streams progress to admins. */
export class CompareService {
  private jobs = new Map<string, CompareResult>();
  private latestId: string | null = null;
  private running = false;
  constructor(private io?: Server) {}

  async start(input: z.infer<typeof compareRequestSchema>): Promise<CompareResultDto> {
    if (this.running) throw new HttpError(409, "A comparison is already running");
    this.running = true;
    const sc = { ...DEFAULT_SCENARIO, seed: input.seed, drivers: input.drivers, hours: input.hours, startHour: input.startHour, requestsPerMin: input.requestsPerMin, priorScale: input.priorScale };
    const tune = { ...DEFAULT_TUNING, complianceRate: input.complianceRate };
    let first: CompareResult | undefined;
    let last = 0;
    const done = runComparison(sc, tune, (r) => {
      first ??= r; this.jobs.set(r.id, r); this.latestId = r.id;
      if (Date.now() - last > 250 || r.status === "done") { last = Date.now(); this.io?.to("role:admin").emit(PULSE_EVENTS.compare, dto(r)); }
    });
    // wait for the first progress callback so the caller gets an id immediately
    await new Promise<void>((res) => { const t = setInterval(() => { if (first) { clearInterval(t); res(); } }, 5); });
    void done.then(async (r) => {
      this.jobs.set(r.id, r);
      await prisma.config.upsert({ where: { key: KEY }, create: { key: KEY, valueJson: JSON.stringify(r) }, update: { valueJson: JSON.stringify(r) } }).catch(() => {});
    }).catch((e) => { if (first) { first.status = "error"; first.error = String(e?.message ?? e); this.io?.to("role:admin").emit(PULSE_EVENTS.compare, dto(first)); } }).finally(() => { this.running = false; });
    return dto(first!);
  }

  get(id: string): CompareResultDto | null { const r = this.jobs.get(id); return r ? dto(r) : null; }

  async latest(): Promise<CompareResultDto | null> {
    if (this.latestId && this.jobs.has(this.latestId)) return dto(this.jobs.get(this.latestId)!);
    const row = await prisma.config.findUnique({ where: { key: KEY } }).catch(() => null);
    return row ? (JSON.parse(row.valueJson) as CompareResultDto) : null;
  }
}
