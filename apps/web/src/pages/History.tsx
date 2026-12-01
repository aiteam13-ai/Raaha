import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CarFront, MapPin, RotateCcw, Search, Star } from "lucide-react";
import { DISPUTE_CATEGORIES, PLATFORM_FEE_RATE, type HistoryItem, type RideDetail, type RideDto } from "@raaha/shared";
import { AppShell } from "../components/Shell";
import { RateSheet } from "../components/RateSheet";
import { ReceiptButtons } from "../components/ReceiptButtons";
import { ReplayMap } from "../components/ReplayMap";
import { RouteThumb } from "../components/RouteThumb";
import { Button, Chip, EmptyState, Select, Sheet, Skeleton, inputCls, useToast, type Tone } from "../components/ui";
import { ApiError, disputeApi, historyApi } from "../lib/api";
import { fmtINR, fmtDate, fmtTime } from "../lib/format";
import { useT } from "../lib/i18n";
import { RIDE_NAME, VehicleIcon } from "../lib/vehicles";

const TONE: Record<string, Tone> = { completed: "success", cancelled_by_rider: "alert", cancelled_by_driver: "warn", no_drivers: "neutral", expired: "neutral" };
const when = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;

export default function History({ role }: { role: "passenger" | "driver" }) {
  const toast = useToast();
  const nav = useNavigate();
  const t = useT();
  const [status, setStatus] = useState("all");
  const [range, setRange] = useState("all");
  const [q, setQ] = useState("");
  const [dq, setDq] = useState("");
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [detail, setDetail] = useState<RideDetail | null>(null);
  const [rating, setRating] = useState<RideDto | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [rCat, setRCat] = useState<string>("fare");
  const [rMsg, setRMsg] = useState("");
  const [rBusy, setRBusy] = useState(false);

  useEffect(() => { const x = setTimeout(() => setDq(q), 350); return () => clearTimeout(x); }, [q]);

  const load = useCallback(async (before?: string) => {
    setLoading(true);
    try {
      const p = await historyApi.list(role, { status, range, q: dq, before });
      setItems((cur) => (before ? [...cur, ...p.items] : p.items));
      setNext(p.nextBefore);
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't load history", "error"); }
    finally { setLoading(false); }
  }, [role, status, range, dq, toast]);
  useEffect(() => { void load(); }, [load]);

  async function open(id: string) {
    try { setDetail(await historyApi.detail(id)); } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't load this trip", "error"); }
  }
  /** Book the same trip again: fetch its coordinates, then hand them to the Ride screen. */
  async function rebook(id: string) {
    try { const d = await historyApi.detail(id); nav("/passenger", { state: { rebook: { pickup: { label: d.ride.pickup.address ?? "Pickup", lat: d.ride.pickup.lat, lng: d.ride.pickup.lng }, drop: { label: d.ride.drop.address ?? "Drop", lat: d.ride.drop.lat, lng: d.ride.drop.lng } } } }); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't load this trip", "error"); }
  }

  async function report() {
    if (!reporting) return;
    setRBusy(true);
    try { await disputeApi.report(reporting, rCat, rMsg.trim()); toast("Thanks — our team will review this trip", "success"); setReporting(null); setRMsg(""); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't send your report", "error"); }
    finally { setRBusy(false); }
  }

  const d = detail;
  const filtered = status !== "all" || range !== "all" || dq !== "";
  return (
    <AppShell title={role === "driver" ? "Trip history" : t("nav.trips")}>
      <div className="space-y-3">
        <div className="relative"><Search className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden /><input className={`${inputCls} pl-11`} aria-label="Search trips" placeholder="Search by address…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1" role="group" aria-label="Filters">
          {([["all", "All"], ["completed", "Completed"], ["cancelled", "Cancelled"]] as const).map(([v, l]) => <Chip key={v} selected={status === v} onClick={() => setStatus(v)}>{l}</Chip>)}
          <span className="mx-1 h-6 w-px shrink-0 bg-line" aria-hidden />
          {([["all", "All time"], ["30d", "30 days"], ["7d", "7 days"]] as const).map(([v, l]) => <Chip key={v} tone="info" selected={range === v} onClick={() => setRange(v)}>{l}</Chip>)}
        </div>

        {!loading && items.length === 0 && (
          <EmptyState icon={CarFront} title={filtered ? "No trips match" : t("trips.empty")} text={filtered ? "Try clearing the filters." : role === "passenger" ? "Book a ride and it will show up here." : "Go online to start earning."}
            action={filtered ? <Button variant="outline" size="sm" onClick={() => { setStatus("all"); setRange("all"); setQ(""); }}>Clear filters</Button> : <Button onClick={() => nav(role === "passenger" ? "/passenger" : "/driver")}>{role === "passenger" ? "Book a ride" : "Go online"}</Button>} />
        )}
        <ul className="space-y-2.5">
          {items.map((it) => (
            <li key={it.id} className="rounded-[1.25rem] border border-line bg-surface p-3 shadow-soft">
              <button onClick={() => open(it.id)} className="flex w-full items-start gap-3 text-left">
                <RouteThumb seed={it.id} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="flex items-center gap-1 text-xs text-muted"><VehicleIcon type={it.vehicleType} className="h-3.5 w-3.5" />{RIDE_NAME[it.vehicleType]} · {when(it.at)}</p>
                    <p className="font-extrabold tabular-nums">{it.amount != null ? fmtINR(it.amount) : "—"}</p>
                  </div>
                  <p className="truncate text-sm font-medium">{it.pickup ?? "—"}</p>
                  <p className="flex items-center gap-1 truncate text-sm text-muted"><MapPin className="h-3.5 w-3.5 shrink-0 text-saffron" aria-hidden />{it.drop ?? "—"}</p>
                </div>
              </button>
              <div className="mt-2.5 flex flex-wrap items-center gap-2">
                <Chip tone={TONE[it.status] ?? "neutral"}>{it.status.replace(/_/g, " ")}</Chip>
                {it.tip > 0 && <Chip tone="success">+{fmtINR(it.tip)} tip</Chip>}
                {it.counterpart && <span className="text-xs text-muted">{role === "passenger" ? "Driver" : "Rider"}: {it.counterpart.name} · ★ {it.counterpart.rating.toFixed(1)}</span>}
                <span className="ml-auto flex gap-1.5">
                  {it.status === "completed" && !it.rated && <Button size="sm" variant="secondary" icon={Star} onClick={() => open(it.id)}>Rate</Button>}
                  {role === "passenger" && <Button size="sm" variant="outline" icon={RotateCcw} onClick={() => rebook(it.id)}>{t("trips.rebook")}</Button>}
                </span>
              </div>
            </li>
          ))}
        </ul>
        {loading && <div className="space-y-2.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-28" />)}</div>}
        {next && !loading && <Button variant="outline" className="w-full" onClick={() => load(next)}>Load more</Button>}
      </div>

      <Sheet open={!!d} onClose={() => setDetail(null)} title="Trip details">
        {d && (
          <div className="space-y-4 text-sm">
            <div>
              <p className="text-xs text-muted">{when(d.ride.requestedAt)} · {d.ride.status.replace(/_/g, " ")}</p>
              <p className="mt-1 font-medium">{d.ride.pickup.address ?? "Pickup"}</p><p className="flex items-center gap-1 text-muted"><MapPin className="h-3.5 w-3.5 text-saffron" aria-hidden />{d.ride.drop.address ?? "Drop"}</p>
              {(role === "passenger" ? d.ride.driver : null) && <p className="mt-1 text-muted">{d.ride.driver!.name} · {d.ride.driver!.plate}</p>}
              {role === "driver" && d.ride.riderName && <p className="mt-1 text-muted">Rider: {d.ride.riderName}</p>}
            </div>
            {d.ride.status === "completed" && <ReplayMap key={d.ride.id} trace={d.trace} pickup={d.ride.pickup} drop={d.ride.drop} />}
            {d.fare && (
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-wide text-muted">Fare</p>
                {d.fare.map((l) => <div key={l.label} className="flex justify-between"><span>{l.label}</span><span className={l.amount < 0 ? "text-peacock" : ""}>{fmtINR(l.amount, { decimals: 2 })}</span></div>)}
                <div className="flex justify-between border-t border-line pt-1 font-extrabold"><span>Total</span><span>{fmtINR(d.ride.finalFare ?? 0)}</span></div>
                {(d.ride.tip ?? 0) > 0 && <div className="flex justify-between text-peacock"><span>Tip</span><span>{fmtINR(d.ride.tip ?? 0)}</span></div>}
              </div>
            )}
            {d.ride.status === "cancelled_by_rider" && (d.ride.cancelFee ?? 0) > 0 && <p>Cancellation fee: <b>{fmtINR(d.ride.cancelFee ?? 0)}</b></p>}
            {d.payment && (
              <div className="rounded-2xl bg-sand/60 p-3 dark:bg-surface-2">
                <p>Paid by <b>{d.payment.method === "pass" ? "Commute Pass" : d.payment.method}</b> · {d.payment.status}</p>
                {role === "driver" && d.payment.driverEarning != null && <p className="text-xs text-muted">You earned {fmtINR(d.payment.driverEarning, { decimals: 2 })} after a {fmtINR(d.payment.platformFee ?? 0, { decimals: 2 })} platform fee ({Math.round(PLATFORM_FEE_RATE * 100)}%).</p>}
              </div>
            )}
            {d.myRating && <p>Your rating: <span className="text-saffron">{"★".repeat(d.myRating.stars)}</span>{d.myRating.tags.length > 0 && <span className="text-muted"> · {d.myRating.tags.join(", ")}</span>}</p>}
            {d.canRate && <Button className="w-full" icon={Star} onClick={() => { setRating(d.ride); setDetail(null); }}>Rate this trip</Button>}
            {role === "passenger" && d.ride.status === "completed" && <ReceiptButtons rideId={d.ride.id} />}
            {["completed", "cancelled_by_rider", "cancelled_by_driver"].includes(d.ride.status) && <button className="min-h-10 text-sm font-medium text-muted underline" onClick={() => { setReporting(d.ride.id); setDetail(null); }}>Report an issue with this trip</button>}
          </div>
        )}
      </Sheet>
      <Sheet open={!!reporting} onClose={() => setReporting(null)} title="Report an issue">
        <form className="space-y-3 text-sm" onSubmit={(e) => { e.preventDefault(); void report(); }}>
          <Select label="What's it about?" value={rCat} onChange={(e) => setRCat(e.target.value)}>
            {DISPUTE_CATEGORIES.map((c) => <option key={c} value={c}>{{ fare: "Fare or charges", route: "Route taken", conduct: "Behaviour / conduct", other: "Something else" }[c]}</option>)}
          </Select>
          <label className="block font-semibold">Tell us what happened
            <textarea className={`${inputCls} mt-1.5 py-3 font-normal`} rows={4} minLength={5} maxLength={500} value={rMsg} onChange={(e) => setRMsg(e.target.value)} required />
          </label>
          <Button type="submit" className="w-full" loading={rBusy} disabled={rMsg.trim().length < 5}>Send report</Button>
        </form>
      </Sheet>
      <RateSheet ride={rating} role={role} onClose={() => setRating(null)} onRated={() => void load()} />
    </AppShell>
  );
}
