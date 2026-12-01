import { useEffect, useRef, useState } from "react";
import { Banknote, CalendarClock, CheckCircle2, CreditCard, Smartphone, Tag, UserRound, Wallet, type LucideIcon } from "lucide-react";
import { MIN_SCHEDULE_AHEAD_MIN, VEHICLES, type EstimateResponse, type FareOption, type PaymentMethod, type RideDto, type VehicleType } from "@raaha/shared";
import { ApiError, rideApi, type Place } from "../lib/api";
import { fmtINR } from "../lib/format";
import { RIDE_NAME, RIDE_ORDER, VehicleIcon } from "../lib/vehicles";
import { Button, Chip, Sheet, Skeleton, Toggle, cx, inputCls, useToast } from "./ui";

const PAY: Record<PaymentMethod, { label: string; icon: LucideIcon }> = {
  wallet: { label: "Wallet", icon: Wallet }, upi: { label: "UPI", icon: Smartphone }, cash: { label: "Cash", icon: Banknote }, card: { label: "Card", icon: CreditCard },
};
/** The ways to pay for a ride. */
const PAY_ORDER: PaymentMethod[] = ["cash", "upi", "card", "wallet"];

function localInputValue(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function Booking({ pickup, drop, onBooked }: { pickup: Place; drop: Place; onBooked: (r: RideDto) => void }) {
  const toast = useToast();
  const [est, setEst] = useState<EstimateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [vehicle, setVehicle] = useState<VehicleType>("auto");
  const [promoInput, setPromoInput] = useState("");
  const [promo, setPromo] = useState("");
  const [pay, setPay] = useState<PaymentMethod>("cash");
  const [later, setLater] = useState(false);
  const [when, setWhen] = useState(() => localInputValue(new Date(Date.now() + 30 * 60_000)));
  const [explain, setExplain] = useState<FareOption | null>(null);
  const [busy, setBusy] = useState(false);
  const idemKey = useRef(crypto.randomUUID());

  // Re-quote when the trip or promo changes. Stale responses are aborted.
  useEffect(() => {
    const ctl = new AbortController();
    setLoading(true);
    rideApi.estimate(pickup, drop, promo || undefined, ctl.signal)
      .then(setEst).catch((e) => { if (e.name !== "AbortError") toast(e.message ?? "Couldn't get fares", "error"); })
      .finally(() => !ctl.signal.aborted && setLoading(false));
    return () => ctl.abort();
  }, [pickup, drop, promo, toast]);

  // New trip details => new idempotency key (a retry of the same submit reuses the old one).
  useEffect(() => { idemKey.current = crypto.randomUUID(); }, [pickup, drop, vehicle, pay, promo, later, when]);

  const options = est ? [...est.options].sort((a, b) => RIDE_ORDER.indexOf(a.vehicleType) - RIDE_ORDER.indexOf(b.vehicleType)) : [];
  const selected = est?.options.find((o) => o.vehicleType === vehicle);
  const minWhen = localInputValue(new Date(Date.now() + MIN_SCHEDULE_AHEAD_MIN * 60_000));

  async function request() {
    if (!selected) return;
    setBusy(true);
    try {
      const { ride } = await rideApi.create({
        pickup: { lat: pickup.lat, lng: pickup.lng, address: pickup.label },
        drop: { lat: drop.lat, lng: drop.lng, address: drop.label },
        vehicleType: vehicle, paymentMethod: pay, promoCode: promo || undefined,
        scheduledAt: later ? new Date(when).toISOString() : undefined,
        idempotencyKey: idemKey.current,
      });
      onBooked(ride);
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't book your ride", "error"); }
    finally { setBusy(false); }
  }

  return (
    <div className="space-y-4">
      <div role="radiogroup" aria-label="Choose a ride" className="space-y-2">
        {loading && !est && [0, 1, 2].map((i) => <Skeleton key={i} className="h-[4.5rem]" />)}
        {options.map((o) => {
          const v = VEHICLES[o.vehicleType];
          const on = o.vehicleType === vehicle;
          return (
            <button key={o.vehicleType} role="radio" aria-checked={on} onClick={() => setVehicle(o.vehicleType)}
              className={cx("flex min-h-[4.5rem] w-full items-center gap-3 rounded-[1.25rem] border-2 p-3 text-left transition", on ? "border-saffron bg-brand-50 dark:bg-saffron/10" : "border-line bg-surface hover:border-saffron/50", loading && "opacity-60")}>
              <span className={cx("grid h-12 w-12 shrink-0 place-items-center rounded-2xl", on ? "bg-saffron text-indigo-deep" : "bg-sand text-indigo-deep dark:bg-surface-2 dark:text-ink")}><VehicleIcon type={o.vehicleType} className="h-6 w-6" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5 font-bold">{RIDE_NAME[o.vehicleType]}<span className="inline-flex items-center gap-0.5 text-xs font-medium text-muted"><UserRound className="h-3 w-3" aria-hidden />{v.capacity}</span></span>
                <span className="block truncate text-xs text-muted">{o.etaMin ? `${o.etaMin} min away` : "No drivers nearby yet"} · {v.blurb}</span>
                {o.guarantee?.guaranteed && <Chip tone="success" icon={CheckCircle2} className="mt-1" ><span title="If your pickup is more than 2 minutes later than promised, we credit your wallet">Guaranteed pickup ≤ {o.guarantee.promisedMin} min</span></Chip>}
              </span>
              <span className="text-right">
                <span className="block text-lg font-extrabold tabular-nums">{fmtINR(o.fare.total)}</span>
                {o.fare.promoApplied && <span className="block text-xs font-semibold text-peacock">−{fmtINR(o.fare.discount)} promo</span>}
                <span className="block text-[11px] text-muted">{fmtINR(o.fare.low)}–{fmtINR(o.fare.high)}</span>
              </span>
            </button>
          );
        })}
      </div>
      {est?.route.source === "fallback" && <p className="text-xs text-amber-700 dark:text-saffron">Routing is offline — fares are estimated from straight-line distance.</p>}
      {selected && <button className="min-h-10 text-sm font-semibold text-indigo-deep underline underline-offset-2 dark:text-saffron" onClick={() => setExplain(selected)}>Explain my fare</button>}

      <div>
        <p className="mb-1.5 text-sm font-semibold">Pay with</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Payment method">
          {PAY_ORDER.map((m) => <Chip key={m} icon={PAY[m].icon} selected={pay === m} onClick={() => setPay(m)}>{PAY[m].label}</Chip>)}
        </div>
      </div>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setPromo(promoInput.trim().toUpperCase()); }}>
        <div className="relative flex-1"><Tag className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden /><input className={`${inputCls} pl-11`} aria-label="Promo code" placeholder="Promo code (try RAAHA50)" value={promoInput} onChange={(e) => setPromoInput(e.target.value)} maxLength={20} /></div>
        <Button type="submit" variant="secondary">Apply</Button>
      </form>
      {est?.promo && <p className={`text-xs font-medium ${est.promo.valid ? "text-peacock" : "text-terracotta"}`}>{est.promo.valid ? `✓ ${est.promo.code}: ${est.promo.message}` : est.promo.message}</p>}

      <div className="flex items-center justify-between gap-3 rounded-2xl bg-sand/60 px-4 py-3 dark:bg-surface-2">
        <span className="flex items-center gap-2 text-sm font-semibold"><CalendarClock className="h-4 w-4" aria-hidden />Schedule for later</span>
        <Toggle checked={later} onChange={setLater} label="Schedule for later" />
      </div>
      {later && <input type="datetime-local" className={inputCls} aria-label="Pickup time" min={minWhen} value={when} onChange={(e) => setWhen(e.target.value)} />}

      <div className="sticky bottom-0 -mx-4 -mb-4 bg-gradient-to-t from-surface via-surface to-transparent px-4 pb-4 pt-3">
        <Button size="lg" className="w-full" loading={busy} disabled={!selected || loading} onClick={request}>
          {later ? "Schedule" : "Book"} {selected ? RIDE_NAME[selected.vehicleType] : "ride"}{selected ? ` · ${fmtINR(selected.fare.total)}` : ""}
        </Button>
      </div>

      <Sheet open={!!explain} onClose={() => setExplain(null)} title="Your fare, explained">
        {explain && (
          <div className="space-y-2 text-sm">
            {explain.fare.explain.map((l) => (
              <div key={l.label} className="flex justify-between gap-3">
                <span>{l.label}{l.note && <span className="block text-xs text-muted">{l.note}</span>}</span>
                <span className={cx("font-semibold tabular-nums", l.amount < 0 && "text-peacock")}>{fmtINR(l.amount, { decimals: 2 })}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-line pt-2 text-base font-extrabold"><span>Total</span><span>{fmtINR(explain.fare.total)}</span></div>
            <p className="text-xs text-muted">Final fare is based on the actual trip distance and time.</p>
          </div>
        )}
      </Sheet>
    </div>
  );
}
