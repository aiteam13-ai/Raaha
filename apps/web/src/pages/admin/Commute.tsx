import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CalendarCheck2, HandCoins, Repeat, TrendingUp, Users } from "lucide-react";
import type { CommuteStats } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { Card, Chip, EmptyState, Skeleton, StatCard, cx } from "../../components/ui";
import { commuteApi } from "../../lib/api";
import { fmtDate, fmtINR, fmtNum, fmtTime } from "../../lib/format";
import { getSocket } from "../../lib/socket";
import { useAuth } from "../../store/auth";

const KIND: Record<string, { label: string; tone: "warn" | "alert" }> = { guarantee_escalated: { label: "Escalated", tone: "warn" }, guarantee_missed: { label: "Missed", tone: "alert" } };

function Bar({ label, value, max, color, sub }: { label: string; value: number; max: number; color: string; sub: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-sm"><span className="font-semibold">{label}</span><span className="font-extrabold tabular-nums">{sub}</span></div>
      <div className="h-3 overflow-hidden rounded-full bg-sand dark:bg-surface-2"><div className={cx("h-full rounded-full", color)} style={{ width: `${max ? Math.max(2, (value / max) * 100) : 0}%` }} /></div>
    </div>
  );
}

export default function Commute() {
  const connected = useAuth((s) => s.socketConnected);
  const [s, setS] = useState<CommuteStats | null>(null);
  const load = useCallback(() => { commuteApi.adminStats().then(setS).catch(() => {}); }, []);
  useEffect(() => { load(); const t = setInterval(load, 10_000); return () => clearInterval(t); }, [load, connected]);
  useEffect(() => { const sock = getSocket(); if (!sock) return; sock.on("pass:escalated", load); sock.on("pass:late", load); return () => { sock.off("pass:escalated", load); sock.off("pass:late", load); }; }, [connected, load]);

  return (
    <AppShell title="Commute Pass" wide>
      {!s ? <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28" />)}</div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 2xl:grid-cols-6">
            <StatCard icon={Users} label="Passes sold" value={fmtNum(s.passes.total)} hint={`${s.passes.active} active · ${s.passes.paused} paused · ${s.passes.expired} expired · ${s.passes.cancelled} cancelled`} />
            <StatCard icon={TrendingUp} label="Pass revenue" value={fmtINR(s.revenue)} hint={`${fmtINR(s.revenuePerPass)} per pass`} />
            <StatCard icon={CalendarCheck2} label="Rides per pass" value={s.rides.perPass.toFixed(1)} hint={`${fmtNum(s.rides.completed)} completed · ${fmtNum(s.rides.booked)} booked`} />
            <StatCard icon={Repeat} label="Renewals" value={s.renewals.rate == null ? "—" : `${Math.round(s.renewals.rate * 100)}%`} tone={s.renewals.rate == null ? undefined : s.renewals.rate >= 0.4 ? "good" : "warn"} hint={`${s.renewals.renewed} of ${s.renewals.eligible} eligible renewed`} />
            <StatCard icon={HandCoins} label="Subsidy spent" value={fmtINR(s.subsidySpent)} hint="discount RAAHA absorbed" />
            <StatCard icon={AlertTriangle} label="Guarantee misses" value={fmtNum(s.guarantee.misses)} tone={s.guarantee.misses === 0 ? "good" : "bad"} hint={`${fmtNum(s.guarantee.escalations)} escalations`} />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="space-y-4">
              <div><h3 className="font-extrabold">Pass revenue vs pay-per-ride</h3><p className="text-xs text-muted">What riders paid for passes, against what the same rides would have cost one by one.</p></div>
              <Bar label="Pass revenue" value={s.revenue} max={Math.max(s.revenue, s.payPerRideEquivalent)} color="bg-saffron" sub={fmtINR(s.revenue)} />
              <Bar label="Pay-per-ride equivalent" value={s.payPerRideEquivalent} max={Math.max(s.revenue, s.payPerRideEquivalent)} color="bg-indigo-deep dark:bg-slate-400" sub={fmtINR(s.payPerRideEquivalent)} />
              <div className="grid grid-cols-2 gap-3 border-t border-line pt-3 text-sm">
                <div><p className="text-xs text-muted">Revenue per pass</p><p className="text-lg font-extrabold tabular-nums">{fmtINR(s.revenuePerPass)}</p></div>
                <div><p className="text-xs text-muted">Pay-per-ride equivalent per pass</p><p className="text-lg font-extrabold tabular-nums">{fmtINR(s.equivalentPerPass)}</p></div>
              </div>
            </Card>
            <Card className="space-y-3">
              <div className="flex items-center justify-between"><div><h3 className="font-extrabold">Guarantee log</h3><p className="text-xs text-muted">Every escalation and every miss, newest first.</p></div><Chip tone={s.guarantee.misses ? "alert" : "success"}>{s.guarantee.misses} missed</Chip></div>
              {s.guarantee.recent.length === 0 ? <EmptyState icon={CalendarCheck2} title="No escalations yet" text="Escalations and misses are logged here." className="py-6" /> : (
                <ul className="divide-y divide-line">
                  {s.guarantee.recent.map((e, i) => (
                    <li key={i} className="flex items-center gap-3 py-2.5 text-sm"><Chip tone={KIND[e.kind]?.tone ?? "warn"}>{KIND[e.kind]?.label ?? e.kind}</Chip><span className="min-w-0 flex-1 truncate text-muted">{e.note ?? "—"}</span><span className="shrink-0 text-xs text-muted">{fmtDate(e.at)}, {fmtTime(e.at)}</span></li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </AppShell>
  );
}
