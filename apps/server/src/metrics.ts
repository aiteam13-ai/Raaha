import type { Kpis } from "@raaha/shared";
import { prisma } from "./db";
import type { DispatchService } from "./dispatch";
import type { LocationService } from "./location";
import { pricing } from "./pricing";

const ACTIVE = ["accepted", "driver_arriving", "arrived", "in_progress"];
const r1 = (n: number) => Math.round(n * 10) / 10;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** Operations KPIs over a trailing window (requests are counted by when they were made). Cached briefly. */
export class KpiService {
  private cache = new Map<number, { at: number; v: Kpis }>();
  constructor(private loc?: LocationService, private dispatch?: DispatchService, private ttlMs = 1500) {}

  async compute(windowMin = 30): Promise<Kpis> {
    const hit = this.cache.get(windowMin);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.v;
    const since = new Date(Date.now() - windowMin * 60_000);
    const [rows, activeTrips, searching] = await Promise.all([
      prisma.ride.findMany({ where: { requestedAt: { gte: since }, scheduledAt: null }, select: { status: true, requestedAt: true, acceptedAt: true, startedAt: true, finalFare: true } }),
      prisma.ride.count({ where: { status: { in: ACTIVE } } }),
      prisma.ride.count({ where: { status: { in: ["searching", "offered"] } } }),
    ]);
    const requested = rows.length;
    const matched = rows.filter((r) => r.acceptedAt).length;
    const completed = rows.filter((r) => r.status === "completed").length;
    const cancelled = rows.filter((r) => r.status.startsWith("cancelled")).length;
    const noDrivers = rows.filter((r) => r.status === "no_drivers").length;
    const wait = mean(rows.filter((r) => r.startedAt).map((r) => (r.startedAt!.getTime() - r.requestedAt.getTime()) / 60_000));
    const match = mean(rows.filter((r) => r.acceptedAt).map((r) => (r.acceptedAt!.getTime() - r.requestedAt.getTime()) / 1000));
    const online = this.loc?.index.size ?? 0;
    const busy = this.loc && this.dispatch ? this.loc.index.all().filter((d) => this.dispatch!.isBusy(d.id)).length : 0;
    const v: Kpis = {
      windowMin, requested, matched, matchRate: requested ? matched / requested : 0, completed, cancelled, cancelRate: requested ? cancelled / requested : 0,
      noDrivers, avgWaitMin: wait == null ? null : r1(wait), avgMatchSec: match == null ? null : r1(match), activeTrips, searching,
      onlineDrivers: online, busyDrivers: busy, utilisation: online ? busy / online : 0,
      revenue: Math.round(rows.reduce((s, r) => s + (r.status === "completed" ? r.finalFare ?? 0 : 0), 0)), surge: pricing.describe(), at: Date.now(),
    };
    this.cache.set(windowMin, { at: Date.now(), v });
    return v;
  }
}
