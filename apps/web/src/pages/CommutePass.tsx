import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowRight, CalendarCheck2, CalendarClock, CalendarOff, Check, ChevronLeft, Pause, Play, Plus, RefreshCw, ShieldCheck, Star, XCircle } from "lucide-react";
import { COMMUTE, commuteDates, legsFor, ymd, type CommutePassDto, type PassBreakdown, type PassRideDto, type PassRideState, type TodayDto } from "@raaha/shared";
import { AppShell } from "../components/Shell";
import { RoutePicker } from "../components/RoutePicker";
import { Button, Card, Chip, EmptyState, Modal, SegmentedControl, Select, Sheet, Skeleton, Toggle, cx, useToast, type Tone } from "../components/ui";
import { ApiError, commuteApi, walletApi, type PassDraft, type Place } from "../lib/api";
import { fmtDate, fmtINR, fmtTime, shortPlace } from "../lib/format";
import { useT } from "../lib/i18n";
import { getSocket } from "../lib/socket";
import { RIDE_NAME, RIDE_ORDER, VehicleIcon } from "../lib/vehicles";
import { useAuth } from "../store/auth";

const DAYS: { v: number; l: string; full: string }[] = [{ v: 1, l: "M", full: "Monday" }, { v: 2, l: "T", full: "Tuesday" }, { v: 3, l: "W", full: "Wednesday" }, { v: 4, l: "T", full: "Thursday" }, { v: 5, l: "F", full: "Friday" }, { v: 6, l: "S", full: "Saturday" }, { v: 0, l: "S", full: "Sunday" }];
const STATE: Record<PassRideState, { label: string; tone: Tone }> = {
  scheduled: { label: "Scheduled", tone: "neutral" }, booked: { label: "Finding your driver", tone: "warn" }, driver_assigned: { label: "Driver assigned", tone: "success" },
  in_progress: { label: "On the way", tone: "info" }, completed: { label: "Completed", tone: "success" }, skipped: { label: "Skipped", tone: "neutral" },
  missed: { label: "Missed", tone: "alert" }, cancelled: { label: "Cancelled", tone: "neutral" }, paused: { label: "Paused", tone: "neutral" },
};
const PASS_TONE: Record<string, Tone> = { ACTIVE: "success", PAUSED: "warn", EXPIRED: "neutral", CANCELLED: "alert" };
const win = (w: { start: string; end: string }) => `${w.start}–${w.end}`;
const periodLabel = (d: number) => (d % 7 === 0 ? `${d / 7} weeks` : `${d} days`);
const dayLabel = (iso: string) => fmtDate(`${iso}T12:00:00+05:30`, { weekday: "short", day: "numeric", month: "short" });

/* ------------------------------------------------------------------ Today */
function RideRow({ r, onSkip, busy }: { r: PassRideDto; onSkip?: () => void; busy?: boolean }) {
  const st = STATE[r.state];
  return (
    <li className="rounded-2xl border border-line bg-surface p-3.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-lg font-extrabold tabular-nums">{fmtTime(r.pickupAt)}<span className="ml-2 text-xs font-semibold uppercase tracking-wide text-muted">{r.leg === "MORNING" ? "Morning" : "Evening"}</span></p>
          <p className="flex items-center gap-1 truncate text-sm text-muted"><span className="truncate">{shortPlace(r.from)}</span><ArrowRight className="h-3 w-3 shrink-0" aria-hidden /><span className="truncate">{shortPlace(r.to)}</span></p>
        </div>
        <Chip tone={st.tone}>{st.label}</Chip>
      </div>
      {r.driver && (
        <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm"><b>{r.driver.name}</b><span className="inline-flex items-center gap-0.5 text-amber-600"><Star className="h-3.5 w-3.5 fill-current" aria-hidden />{r.driver.rating.toFixed(1)}</span><span className="rounded-md border-2 border-indigo-deep bg-saffron px-1.5 text-xs font-black tracking-wider text-indigo-deep">{r.driver.plate}</span>{r.etaMin != null && <span className="text-muted">~{r.etaMin} min away</span>}</p>
      )}
      {r.escalated && !r.driver && r.state === "booked" && <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-saffron"><ShieldCheck className="h-3.5 w-3.5" aria-hidden />Priority search is on, your ride is guaranteed.</p>}
      {onSkip && r.canSkip && <Button variant="outline" size="sm" className="mt-2.5" icon={CalendarOff} loading={busy} onClick={onSkip}>Skip this ride day</Button>}
    </li>
  );
}

/* ------------------------------------------------------------------ Pass card */
function PassCard({ p, onChange }: { p: CommutePassDto; onChange: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [skipOpen, setSkipOpen] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const [renew, setRenew] = useState(false);
  const act = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); toast(ok, "success"); onChange(); } catch (e) { toast(e instanceof ApiError ? e.message : "Something went wrong", "error"); } finally { setBusy(false); } };
  const active = p.status === "ACTIVE";
  const used = p.totalRides ? (p.ridesUsed / p.totalRides) * 100 : 0;
  const today = ymd(new Date());
  const upcoming = useMemo(() => commuteDates(p.validFrom, p.validTo, p.daysOfWeek).filter((d) => d >= today), [p, today]);
  const legs = legsFor(p.direction, p.oneWayLeg);
  const refund = Math.round((p.price / Math.max(1, p.totalRides)) * p.ridesRemaining);
  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-base font-extrabold"><span className="truncate">{p.home.label.split(",")[0]}</span><ArrowRight className="h-4 w-4 shrink-0 text-saffron" aria-hidden /><span className="truncate">{p.office.label.split(",")[0]}</span></p>
          <p className="flex items-center gap-1.5 text-xs text-muted"><VehicleIcon type={p.vehicleType} className="h-3.5 w-3.5" />{RIDE_NAME[p.vehicleType]} · {p.direction === "ROUND_TRIP" ? "Round trip" : `One way (${p.oneWayLeg === "MORNING" ? "morning" : "evening"})`}</p>
        </div>
        <Chip tone={PASS_TONE[p.status] ?? "neutral"} dot>{p.status.charAt(0) + p.status.slice(1).toLowerCase()}</Chip>
      </div>
      <div className="flex flex-wrap gap-1.5" aria-label="Commute days">
        {DAYS.map((d) => <span key={d.full} title={d.full} className={cx("grid h-8 w-8 place-items-center rounded-full text-xs font-bold", p.daysOfWeek.includes(d.v) ? "bg-saffron text-indigo-deep" : "bg-sand text-muted dark:bg-surface-2")}>{d.l}</span>)}
        <span className="ml-1 self-center text-xs text-muted">{legs.includes("MORNING") && win(p.morningWindow)}{legs.length === 2 && " · "}{legs.includes("EVENING") && win(p.eveningWindow)}</span>
      </div>
      <div>
        <div className="mb-1 flex justify-between text-xs"><span className="font-semibold">{p.ridesUsed} of {p.totalRides} rides used</span><span className="text-muted">Valid till {fmtDate(`${p.validTo}T12:00:00+05:30`, { day: "numeric", month: "short", year: "numeric" })}</span></div>
        <div className="h-2 overflow-hidden rounded-full bg-sand dark:bg-surface-2" role="progressbar" aria-valuenow={p.ridesUsed} aria-valuemin={0} aria-valuemax={p.totalRides}><div className="h-full rounded-full bg-peacock" style={{ width: `${used}%` }} /></div>
      </div>
      <div className="flex items-center justify-between rounded-2xl bg-emerald-50 px-3 py-2 text-sm dark:bg-emerald-900/25"><span>Paid {fmtINR(p.price)}</span><b className="text-peacock">You save {fmtINR(p.savings)}</b></div>
      {p.skippedDates.length > 0 && <p className="text-xs text-muted">Skipped: {p.skippedDates.map((d) => fmtDate(`${d}T12:00:00+05:30`)).join(", ")}</p>}
      <div className="flex flex-wrap gap-2">
        {active && <Button size="sm" variant="secondary" icon={CalendarOff} onClick={() => setSkipOpen(true)}>Skip a day</Button>}
        {active && <Button size="sm" variant="outline" icon={Pause} loading={busy} onClick={() => act(() => commuteApi.pause(p.id), "Pass paused")}>Pause</Button>}
        {p.status === "PAUSED" && <Button size="sm" icon={Play} loading={busy} onClick={() => act(() => commuteApi.resume(p.id), "Pass resumed")}>Resume</Button>}
        {p.renewable && <Button size="sm" icon={RefreshCw} onClick={() => setRenew(true)}>Renew</Button>}
        {(active || p.status === "PAUSED") && <Button size="sm" variant="ghost" icon={XCircle} className="!text-terracotta" onClick={() => setAskCancel(true)}>Cancel pass</Button>}
      </div>

      <Sheet open={skipOpen} onClose={() => setSkipOpen(false)} title="Skip a day">
        <p className="mb-3 text-sm text-muted">No ride will be booked on a skipped day. Skipped days aren't refunded, but you can un-skip them any time before pickup.</p>
        <ul className="max-h-72 space-y-1.5 overflow-y-auto">
          {upcoming.map((d) => { const sk = p.skippedDates.includes(d); return (
            <li key={d} className="flex items-center justify-between rounded-2xl bg-sand/50 px-3 py-2 dark:bg-surface-2"><span className="text-sm font-semibold">{dayLabel(d)}{d === today && <span className="ml-1 text-xs text-muted">(today)</span>}</span>
              <Toggle checked={sk} label={`Skip ${dayLabel(d)}`} disabled={busy} onChange={(v) => act(() => (v ? commuteApi.skip(p.id, d) : commuteApi.unskip(p.id, d)), v ? "Day skipped" : "Day restored")} /></li>
          ); })}
          {upcoming.length === 0 && <li className="text-sm text-muted">No upcoming commute days left in this pass.</li>}
        </ul>
      </Sheet>
      <Modal open={askCancel} onClose={() => setAskCancel(false)} title="Cancel this pass?" footer={<><Button variant="ghost" onClick={() => setAskCancel(false)}>Keep pass</Button><Button variant="danger" loading={busy} onClick={() => act(async () => { await commuteApi.cancel(p.id); setAskCancel(false); }, "Pass cancelled and refunded")}>Cancel pass</Button></>}>
        Booked rides are released. The {p.ridesRemaining} unused rides are refunded to your RAAHA wallet (about {fmtINR(refund)}); skipped days are not refunded.
      </Modal>
      <RenewSheet open={renew} onClose={() => setRenew(false)} pass={p} onDone={() => { setRenew(false); onChange(); }} />
    </Card>
  );
}

function PaymentPick({ value, onChange, balance, price }: { value: "wallet" | "upi" | "card"; onChange: (v: "wallet" | "upi" | "card") => void; balance: number; price: number }) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold">Pay with</p>
      <SegmentedControl label="Payment method" value={value} onChange={onChange} options={[{ value: "upi", label: "UPI" }, { value: "wallet", label: "Wallet" }, { value: "card", label: "Card" }]} />
      <p className="text-xs text-muted">{value === "wallet" ? (balance >= price ? `Wallet balance ${fmtINR(balance, { decimals: 2 })}` : `Wallet has ${fmtINR(balance, { decimals: 2 })}. Add money first or pick UPI.`) : "Payments are simulated. No real money moves."}</p>
    </div>
  );
}
function RenewSheet({ open, onClose, pass, onDone }: { open: boolean; onClose: () => void; pass: CommutePassDto; onDone: () => void }) {
  const toast = useToast();
  const [pay, setPay] = useState<"wallet" | "upi" | "card">("upi");
  const [balance, setBalance] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) walletApi.get().then((w) => setBalance(w.balance)).catch(() => {}); }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Renew your pass">
      <div className="space-y-4">
        <p className="text-sm text-muted">Same route, days and times, starting the day after this pass ends. The price is recalculated at today's fares.</p>
        <PaymentPick value={pay} onChange={setPay} balance={balance} price={pass.price} />
        <Button size="lg" className="w-full" loading={busy} onClick={async () => { setBusy(true); try { await commuteApi.renew(pass.id, pay); toast("Pass renewed", "success"); onDone(); } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't renew", "error"); } finally { setBusy(false); } }}>Renew pass</Button>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ Builder */
function Row({ label, value, strong, tone }: { label: string; value: string; strong?: boolean; tone?: "good" }) {
  return <div className={cx("flex justify-between gap-3 py-1.5 text-sm", strong && "border-t border-line pt-2.5 text-base font-extrabold")}><span className={strong ? "" : "text-muted"}>{label}</span><span className={cx("font-semibold tabular-nums", tone === "good" && "text-peacock")}>{value}</span></div>;
}
function Builder({ onClose, onBought }: { onClose: () => void; onBought: () => void }) {
  const toast = useToast();
  const [home, setHome] = useState<Place | null>(null);
  const [office, setOffice] = useState<Place | null>(null);
  const [days, setDays] = useState<number[]>([...COMMUTE.defaultDays]);
  const [morning, setMorning] = useState(`${COMMUTE.windows.morning.default.start}-${COMMUTE.windows.morning.default.end}`);
  const [evening, setEvening] = useState(`${COMMUTE.windows.evening.default.start}-${COMMUTE.windows.evening.default.end}`);
  const [direction, setDirection] = useState<"ROUND_TRIP" | "ONE_WAY">("ROUND_TRIP");
  const [leg, setLeg] = useState<"MORNING" | "EVENING">("MORNING");
  const [vehicle, setVehicle] = useState<(typeof RIDE_ORDER)[number]>(COMMUTE.defaultVehicle);
  const [period, setPeriod] = useState<number>(COMMUTE.defaultPeriodDays);
  const [pay, setPay] = useState<"wallet" | "upi" | "card">("upi");
  const [q, setQ] = useState<PassBreakdown | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [balance, setBalance] = useState(0);
  useEffect(() => { walletApi.get().then((w) => setBalance(w.balance)).catch(() => {}); }, []);

  const draft = useMemo<PassDraft | null>(() => (home && office && days.length ? { home: { lat: home.lat, lng: home.lng, label: home.label }, office: { lat: office.lat, lng: office.lng, label: office.label }, daysOfWeek: days, morningWindow: morning, eveningWindow: evening, direction, oneWayLeg: leg, vehicleType: vehicle, periodDays: period } : null), [home, office, days, morning, evening, direction, leg, vehicle, period]);

  // The server prices it (existing fare estimator); the quote refreshes whenever the route, days or direction change.
  useEffect(() => {
    if (!draft) { setQ(null); setErr(days.length ? null : "Pick at least one commute day"); return; }
    const ctl = new AbortController();
    setLoading(true); setErr(null);
    const t = setTimeout(() => commuteApi.quote(draft, ctl.signal).then((r) => setQ(r.breakdown)).catch((e) => { if (e.name !== "AbortError") { setQ(null); setErr(e.message); } }).finally(() => !ctl.signal.aborted && setLoading(false)), 300);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [draft, days.length]);

  async function buy() {
    if (!draft) return;
    setBusy(true);
    try { await commuteApi.buy(draft, pay); toast("Commute Pass activated. Your rides will book themselves.", "success"); onBought(); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't buy the pass", "error"); }
    finally { setBusy(false); }
  }
  const toggleDay = (v: number) => setDays((d) => (d.includes(v) ? d.filter((x) => x !== v) : [...d, v]));
  return (
    <div className="space-y-5">
      <button onClick={onClose} className="flex min-h-10 items-center gap-1 text-sm font-semibold text-muted hover:text-ink"><ChevronLeft className="h-4 w-4" aria-hidden />Back to my passes</button>
      <div><h2 className="text-xl font-extrabold">Buy a Commute Pass</h2><p className="text-sm text-muted">Fixed fare, no surge, {COMMUTE.discountPercent}% off. Your driver is booked for you before every ride.</p></div>

      <section aria-label="Route" className="space-y-2"><h3 className="font-extrabold">1 · Your route</h3><RoutePicker home={home} office={office} onHome={setHome} onOffice={setOffice} /></section>

      <section aria-label="Days" className="space-y-2">
        <h3 className="font-extrabold">2 · Days</h3>
        <div className="flex gap-1.5" role="group" aria-label="Commute days">
          {DAYS.map((d) => { const on = days.includes(d.v); return <button key={d.full} type="button" aria-pressed={on} aria-label={d.full} onClick={() => toggleDay(d.v)} className={cx("grid h-12 flex-1 place-items-center rounded-full text-sm font-bold transition active:scale-95", on ? "bg-saffron text-indigo-deep" : "bg-sand text-muted dark:bg-surface-2")}>{d.l}</button>; })}
        </div>
        <p className="text-xs text-muted">Weekdays by default. Tap Sat or Sun to add them.</p>
      </section>

      <section aria-label="Times" className="space-y-3">
        <h3 className="font-extrabold">3 · Times &amp; trip</h3>
        <SegmentedControl label="Direction" value={direction} onChange={setDirection} options={[{ value: "ROUND_TRIP", label: "Round trip" }, { value: "ONE_WAY", label: "One way" }]} />
        {direction === "ONE_WAY" && <SegmentedControl label="Which leg" value={leg} onChange={setLeg} options={[{ value: "MORNING", label: "Home → Office" }, { value: "EVENING", label: "Office → Home" }]} />}
        <div className="grid grid-cols-2 gap-3">
          {(direction === "ROUND_TRIP" || leg === "MORNING") && <Select label="Morning pickup" value={morning} onChange={(e) => setMorning(e.target.value)}>{COMMUTE.windows.morning.options.map((o) => <option key={o} value={o}>{o.replace("-", "–")}</option>)}</Select>}
          {(direction === "ROUND_TRIP" || leg === "EVENING") && <Select label="Evening pickup" value={evening} onChange={(e) => setEvening(e.target.value)}>{COMMUTE.windows.evening.options.map((o) => <option key={o} value={o}>{o.replace("-", "–")}</option>)}</Select>}
        </div>
        <p className="text-xs text-muted">Your driver arrives at the start of the window.</p>
        <div><p className="mb-1.5 text-sm font-semibold">Pass length</p><SegmentedControl label="Pass length" value={String(period)} onChange={(v) => setPeriod(Number(v))} options={COMMUTE.periodOptionsDays.map((d) => ({ value: String(d), label: periodLabel(d) }))} /></div>
        <div><p className="mb-1.5 text-sm font-semibold">Vehicle</p><div className="flex flex-wrap gap-2">{RIDE_ORDER.map((v) => <Chip key={v} icon={undefined} selected={vehicle === v} onClick={() => setVehicle(v)}><VehicleIcon type={v} className="h-3.5 w-3.5" />{RIDE_NAME[v]}</Chip>)}</div></div>
      </section>

      <section aria-label="Price" className="space-y-2">
        <h3 className="font-extrabold">4 · Price</h3>
        {loading && !q && <Skeleton className="h-52" />}
        {err && !q && <p className="rounded-2xl bg-sand/60 p-3 text-sm text-muted dark:bg-surface-2" role="status">{home && office ? err : "Choose your home and office to see the price."}</p>}
        {q && (
          <Card tone="sand" className={cx("space-y-0.5", loading && "opacity-60")}>
            <Row label={direction === "ROUND_TRIP" ? "Fare per ride (home → office / office → home)" : "Fare per ride"} value={direction === "ROUND_TRIP" && q.fareHomeToOffice !== q.fareOfficeToHome ? `${fmtINR(q.fareHomeToOffice)} / ${fmtINR(q.fareOfficeToHome)}` : fmtINR(q.farePerRide)} />
            <Row label="Rides per day" value={String(q.ridesPerDay)} />
            <Row label="Number of days" value={`${q.days} (${fmtDate(`${q.validFrom}T12:00:00+05:30`)} – ${fmtDate(`${q.validTo}T12:00:00+05:30`)})`} />
            <Row label={`Subtotal (${q.rides} rides)`} value={fmtINR(q.subtotal)} />
            <Row label={`Discount (${q.discountPercent}%)`} value={`−${fmtINR(q.discount)}`} tone="good" />
            <Row label="Final price" value={fmtINR(q.price)} strong />
            <div className="mt-2 rounded-2xl bg-emerald-50 p-3 text-sm dark:bg-emerald-900/25"><b className="text-peacock">You save {fmtINR(q.savings)}</b> compared with paying per ride ({fmtINR(q.payPerRideTotal)} with booking fees and today's surge).</div>
            <p className="pt-1 text-xs text-muted">Fixed fare: no search fee, no surge, no comparison shopping. If we can't find a driver, your ride doesn't count against the pass.</p>
          </Card>
        )}
      </section>

      <PaymentPick value={pay} onChange={setPay} balance={balance} price={q?.price ?? 0} />
      <Button size="lg" className="w-full" icon={Check} loading={busy} disabled={!q || loading || (pay === "wallet" && balance < (q?.price ?? 0))} onClick={buy}>{q ? `Pay ${fmtINR(q.price)} · Activate pass` : "Activate pass"}</Button>
    </div>
  );
}

/* ------------------------------------------------------------------ Page */
export default function CommutePass() {
  const t = useT();
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const [today, setToday] = useState<TodayDto | null>(null);
  const [passes, setPasses] = useState<CommutePassDto[] | null>(null);
  const [building, setBuilding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    commuteApi.today().then(setToday).catch(() => {});
    commuteApi.list().then((r) => setPasses(r.passes)).catch((e) => toast(e instanceof Error ? e.message : "Couldn't load your passes", "error"));
  }, [toast]);
  useEffect(load, [load, connected]);
  useEffect(() => { // refresh when the scheduler books or assigns a ride
    const s = getSocket(); if (!s) return;
    const on = () => load();
    const evs = ["pass:booked", "pass:driver_assigned", "pass:escalated", "pass:late", "pass:missed", "ride:status"];
    evs.forEach((e) => s.on(e, on));
    return () => { evs.forEach((e) => s.off(e, on)); };
  }, [connected, load]);

  async function skipRide(r: PassRideDto) {
    setBusy(`${r.passId}${r.leg}`);
    try { await commuteApi.skip(r.passId, r.date); toast("Skipped. No ride will be booked that day", "success"); load(); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't skip", "error"); }
    finally { setBusy(null); }
  }

  if (building) return <AppShell title={t("pass.title")}><Builder onClose={() => setBuilding(false)} onBought={() => { setBuilding(false); load(); }} /></AppShell>;
  const live = (passes ?? []).filter((p) => p.status === "ACTIVE" || p.status === "PAUSED");
  const past = (passes ?? []).filter((p) => p.status === "EXPIRED" || p.status === "CANCELLED");
  return (
    <AppShell title={t("pass.title")}>
      <div className="space-y-5">
        {today && today.passes > 0 && (
          <section aria-label={t("pass.today")} className="space-y-2.5">
            <h2 className="flex items-center gap-2 text-lg font-extrabold"><CalendarClock className="h-5 w-5 text-saffron" aria-hidden />{t("pass.today")}</h2>
            {today.next && (
              <Card tone="gradient" className="p-4"><p className="text-xs font-semibold uppercase tracking-wide text-white/85">Next auto-booked pickup</p><p className="mt-0.5 text-2xl font-extrabold tabular-nums">{fmtTime(today.next.pickupAt)}</p><p className="text-sm text-white/90">{today.next.date === today.date ? "Today" : dayLabel(today.next.date)} · {shortPlace(today.next.from)} → {shortPlace(today.next.to)}</p></Card>
            )}
            {today.rides.length > 0 ? <ul className="space-y-2">{today.rides.map((r) => <RideRow key={`${r.passId}${r.leg}`} r={r} busy={busy === `${r.passId}${r.leg}`} onSkip={() => skipRide(r)} />)}</ul> : <p className="rounded-2xl bg-sand/60 p-3 text-sm text-muted dark:bg-surface-2">No commute rides today.</p>}
          </section>
        )}

        <section aria-label="My passes" className="space-y-3">
          <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">My passes</h2><Button size="sm" icon={Plus} onClick={() => setBuilding(true)}>{t("pass.buy")}</Button></div>
          {passes === null && <Skeleton className="h-48" />}
          {passes !== null && live.length === 0 && (
            <EmptyState icon={CalendarCheck2} title="Never book your commute again" text={`A Commute Pass books your daily ride for you at a fixed fare, ${COMMUTE.discountPercent}% cheaper than paying per ride, with a guaranteed driver.`} action={<Button icon={Plus} onClick={() => setBuilding(true)}>{t("pass.buy")}</Button>} />
          )}
          {live.map((p) => <PassCard key={p.id} p={p} onChange={load} />)}
        </section>

        {past.length > 0 && (
          <section aria-label="Past passes" className="space-y-3"><h2 className="text-lg font-extrabold text-muted">Past passes</h2>{past.map((p) => <PassCard key={p.id} p={p} onChange={load} />)}</section>
        )}
      </div>
    </AppShell>
  );
}
