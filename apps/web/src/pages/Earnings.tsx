import { useEffect, useMemo, useState } from "react";
import { BadgeIndianRupee, CalendarCheck2, HandCoins, Info } from "lucide-react";
import { PLATFORM_FEE_RATE, type EarningsPeriod, type EarningsView, type HistoryItem } from "@raaha/shared";
import { AppShell } from "../components/Shell";
import { Card, Chip, Skeleton, StatCard, cx } from "../components/ui";
import { historyApi, walletApi } from "../lib/api";
import { fmtINR } from "../lib/format";
import { useT } from "../lib/i18n";
import { LedgerList } from "./Account";

/** 7 bars, one per day, from the driver's own completed trips (fare minus the platform fee). */
function WeekChart({ items }: { items: HistoryItem[] }) {
  const days = useMemo(() => {
    const out: { key: string; label: string; v: number }[] = [];
    for (let i = 6; i >= 0; i--) { const d = new Date(Date.now() - i * 86_400_000); out.push({ key: d.toDateString(), label: d.toLocaleDateString("en-IN", { weekday: "short" }).slice(0, 2), v: 0 }); }
    for (const it of items) if (it.status === "completed" && it.amount != null) { const day = out.find((d) => d.key === new Date(it.at).toDateString()); if (day) day.v += it.amount * (1 - PLATFORM_FEE_RATE) + it.tip; }
    return out;
  }, [items]);
  const max = Math.max(1, ...days.map((d) => d.v));
  return (
    <div role="img" aria-label={`Earnings over the last 7 days: ${days.map((d) => `${d.label} ${fmtINR(d.v)}`).join(", ")}`}>
      <div className="flex h-36 items-end gap-2">
        {days.map((d, i) => (
          <div key={d.key} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
            <span className="text-[10px] font-semibold tabular-nums text-muted">{d.v ? fmtINR(d.v) : ""}</span>
            <div className={cx("w-full rounded-t-xl", i === 6 ? "bg-saffron" : "bg-saffron/45")} style={{ height: `${Math.max(4, (d.v / max) * 100)}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-2">{days.map((d) => <span key={d.key} className="flex-1 text-center text-xs font-semibold text-muted">{d.label}</span>)}</div>
    </div>
  );
}

function Period({ title, p }: { title: string; p: EarningsPeriod }) {
  return <StatCard label={title} value={fmtINR(p.net)} hint={`${p.trips} trip${p.trips === 1 ? "" : "s"}${p.tips > 0 ? ` · tips ${fmtINR(p.tips)}` : ""}`} />;
}

export default function Earnings() {
  const t = useT();
  const [e, setE] = useState<EarningsView | null>(null);
  const [week, setWeek] = useState<HistoryItem[]>([]);
  useEffect(() => {
    walletApi.earnings().then(setE).catch(() => {});
    (async () => { // up to 5 pages of the last 7 days
      let before: string | undefined; const all: HistoryItem[] = [];
      for (let i = 0; i < 5; i++) { const p = await historyApi.list("driver", { status: "completed", range: "7d", before }); all.push(...p.items); if (!p.nextBefore) break; before = p.nextBefore; }
      setWeek(all);
    })().catch(() => {});
  }, []);
  return (
    <AppShell title={t("nav.earnings")}>
      {!e ? <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /></div> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3"><Period title={t("earn.today")} p={e.today} /><Period title={t("earn.week")} p={e.week} /></div>
          <Card><div className="mb-3 flex items-center justify-between"><h3 className="font-extrabold">Last 7 days</h3><Chip tone="neutral">after {Math.round(PLATFORM_FEE_RATE * 100)}% fee</Chip></div><WeekChart items={week} /></Card>
          <div className="grid grid-cols-2 gap-3"><Period title="All time" p={e.total} />
            <StatCard label="Account balance" tone={e.balance < 0 ? "bad" : undefined} value={fmtINR(e.balance, { decimals: 2 })} icon={BadgeIndianRupee} /></div>
          {(e.total.passRides > 0) && (
            <Card tone="sand" className="space-y-2">
              <div className="flex items-center gap-2"><CalendarCheck2 className="h-5 w-5 text-peacock" aria-hidden /><h3 className="font-extrabold">Commute Pass rides</h3></div>
              <div className="grid grid-cols-3 gap-2 text-center text-sm">
                {([["Today", e.today], ["7 days", e.week], ["All time", e.total]] as const).map(([l, p]) => <div key={l} className="rounded-2xl bg-surface p-2"><p className="text-xs text-muted">{l}</p><p className="font-extrabold tabular-nums">{p.passRides} ride{p.passRides === 1 ? "" : "s"}</p><p className="text-xs text-peacock">+{fmtINR(p.subsidy, { decimals: 2 })} covered</p></div>)}
              </div>
              <p className="flex items-start gap-1.5 text-xs text-muted"><HandCoins className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />Pass riders pay a discounted fare. You are paid the normal fare in full — RAAHA covers the difference (the “covered” amounts above) as a subsidy.</p>
            </Card>
          )}
          <Card className="flex gap-2 text-xs text-muted"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden /><p>Wallet, UPI and card trips credit your balance. On cash trips you keep the cash and the {Math.round(PLATFORM_FEE_RATE * 100)}% platform fee is deducted here, so it can be negative.</p></Card>
          <Card><h3 className="mb-1 font-extrabold">Recent activity</h3><LedgerList entries={e.entries} /></Card>
        </div>
      )}
    </AppShell>
  );
}
