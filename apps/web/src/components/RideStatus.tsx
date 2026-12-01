import { useEffect, useState, type ReactNode } from "react";
import { CalendarClock, CalendarCheck2, CheckCircle2, Clock, Flag, MapPin, Navigation, PartyPopper, SearchX, Star, ThumbsUp, TimerOff, XCircle, Frown, type LucideIcon } from "lucide-react";
import { CANCEL_POLICY, VEHICLES, haversineKm, type RideDto } from "@raaha/shared";
import { ApiError, rideApi } from "../lib/api";
import { fmtINR, fmtTime } from "../lib/format";
import { RIDE_NAME, VehicleIcon } from "../lib/vehicles";
import { Avatar, Button, Chip, Modal, Sheet, cx, useToast } from "./ui";

type Pos = { lat: number; lng: number } | null;
const etaMin = (km: number) => Math.max(1, Math.ceil(((km * 1.35) / 25) * 60));

function Radar({ type, title, sub }: { type: RideDto["vehicleType"]; title: string; sub: string }) {
  return (
    <div className="py-3 text-center" role="status" aria-live="polite">
      <div className="relative mx-auto h-24 w-24">
        <span className="absolute inset-0 animate-ping-soft rounded-full bg-saffron/40" />
        <span className="absolute inset-0 animate-ping-soft rounded-full bg-saffron/30 [animation-delay:.6s]" />
        <span className="absolute inset-4 grid place-items-center rounded-full bg-saffron text-indigo-deep shadow-soft"><VehicleIcon type={type} className="h-7 w-7" /></span>
      </div>
      <p className="mt-3 text-lg font-extrabold">{title}</p>
      <p className="text-sm text-muted">{sub}</p>
    </div>
  );
}

function Banner({ tone, icon: Icon, title, sub }: { tone: "brand" | "green" | "red" | "amber"; icon: LucideIcon; title: string; sub?: string }) {
  const c = { brand: "bg-brand-50 text-amber-800 dark:bg-saffron/10 dark:text-saffron", green: "bg-emerald-50 text-peacock dark:bg-emerald-900/30 dark:text-emerald-200", red: "bg-red-50 text-terracotta dark:bg-red-900/30 dark:text-red-200", amber: "bg-brand-50 text-amber-800 dark:bg-saffron/10 dark:text-saffron" }[tone];
  return (
    <div className="flex items-center gap-3 rounded-[1.25rem] bg-sand/60 p-3.5 dark:bg-surface-2" role="status" aria-live="polite">
      <span className={cx("grid h-11 w-11 shrink-0 place-items-center rounded-full", c)}><Icon className="h-5 w-5" aria-hidden /></span>
      <div className="min-w-0"><p className="font-extrabold leading-tight">{title}</p>{sub && <p className="text-sm text-muted">{sub}</p>}</div>
    </div>
  );
}

export function RideStatusCard({ ride, driverPos, onCancelled, onDismiss, onRate, extras }: { ride: RideDto; driverPos: Pos; onCancelled: () => void; onDismiss: () => void; onRate?: () => void; extras?: ReactNode }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState(false);
  const [askCancel, setAskCancel] = useState(false);
  const [, force] = useState(0);
  useEffect(() => { const t = setInterval(() => force((n) => n + 1), 5000); return () => clearInterval(t); }, []); // re-evaluate fee window
  const st = ride.status;
  const terminal = ["completed", "cancelled_by_driver", "cancelled_by_rider", "no_drivers", "expired"].includes(st);
  const cancellable = ["requested", "searching", "offered", "accepted", "driver_arriving", "arrived"].includes(st);
  const isPass = ride.paymentMethod === "pass";

  const toPickup = driverPos ? etaMin(haversineKm(driverPos, ride.pickup)) : null;
  const toDrop = driverPos ? etaMin(haversineKm(driverPos, ride.drop)) : null;

  // Fee that would apply if the rider cancelled right now (mirrors the server policy; pass rides never charge one).
  let fee = 0;
  if (!isPass) {
    if (st === "arrived") fee = CANCEL_POLICY.arrived;
    else if ((st === "accepted" || st === "driver_arriving") && ride.acceptedAt && (Date.now() - new Date(ride.acceptedAt).getTime()) / 1000 > CANCEL_POLICY.graceSec) fee = CANCEL_POLICY.driverArriving;
  }

  async function cancel() {
    setBusy(true);
    try { await rideApi.cancel(ride.id); toast("Ride cancelled", "info"); setAskCancel(false); onCancelled(); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't cancel", "error"); }
    finally { setBusy(false); }
  }

  const scheduled = st === "requested" && ride.scheduledAt;
  const g = ride.guarantee;
  const dueBy = g && ["requested", "searching", "offered", "accepted", "driver_arriving"].includes(st) ? new Date(new Date(ride.requestedAt).getTime() + g.promisedMin * 60_000) : null;
  const fare = st === "completed" ? ride.finalFare : ride.estFare;
  return (
    <div className="space-y-3">
      {isPass && <Chip tone="info" icon={CalendarCheck2}>Commute Pass · fixed fare</Chip>}
      {g && g.met === false && <div className="rounded-2xl bg-brand-50 p-3 text-center text-sm dark:bg-saffron/10" role="status"><b>We're running late — {fmtINR(g.credit)} has been added to your wallet.</b></div>}
      {g && g.met === true && st !== "completed" && <Chip tone="success" icon={ThumbsUp}>Pickup promise kept</Chip>}
      {dueBy && g!.met == null && <div className="flex items-center gap-2 rounded-2xl bg-emerald-50 p-2.5 text-sm text-emerald-900 dark:bg-emerald-900/30 dark:text-emerald-200"><Clock className="h-4 w-4 shrink-0" aria-hidden /><span><b>Guaranteed pickup</b> by {fmtTime(dueBy)} — or we credit your wallet</span></div>}
      {scheduled && <Banner tone="brand" icon={CalendarClock} title="Ride scheduled" sub={`${new Date(ride.scheduledAt!).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} · we'll start searching ~10 min before`} />}
      {(st === "searching" || st === "offered" || (st === "requested" && !scheduled)) && (
        <Radar type={ride.vehicleType} title="Finding your driver…" sub={`Looking for the best ${RIDE_NAME[ride.vehicleType].toLowerCase()} nearby`} />
      )}
      {st === "driver_arriving" && <Banner tone="brand" icon={Navigation} title={toPickup ? `Driver arriving in ~${toPickup} min` : "Driver is on the way"} sub="Share your OTP when they arrive" />}
      {st === "arrived" && <Banner tone="green" icon={MapPin} title="Your driver has arrived" sub="Tell them your OTP to start the trip" />}
      {st === "in_progress" && <Banner tone="brand" icon={Flag} title={toDrop ? `On your way · ~${toDrop} min to destination` : "Trip in progress"} sub="Sit back and enjoy the ride" />}
      {st === "completed" && <Banner tone="green" icon={PartyPopper} title={`Trip complete · ${fmtINR(fare ?? 0)}`} sub={isPass ? "Covered by your Commute Pass" : ride.paymentMethod === "cash" ? "Please pay your driver in cash" : `Paid via ${ride.paymentMethod}`} />}
      {st === "cancelled_by_driver" && <Banner tone="amber" icon={Frown} title="Your driver cancelled" sub="Sorry about that — you won't be charged. Book again to find another driver." />}
      {st === "no_drivers" && <Banner tone="amber" icon={SearchX} title="No drivers nearby right now" sub="We couldn't find a driver close to you. Please try again in a moment." />}
      {st === "expired" && <Banner tone="amber" icon={TimerOff} title="Request expired" />}
      {st === "cancelled_by_rider" && <Banner tone="red" icon={XCircle} title="Ride cancelled" sub={ride.cancelFee ? `Cancellation fee: ${fmtINR(ride.cancelFee)}` : "No charge"} />}

      {ride.driver && !["cancelled_by_driver", "cancelled_by_rider"].includes(st) && (
        <div className="flex items-center gap-3 rounded-[1.25rem] border border-line bg-surface p-3 shadow-soft">
          <Avatar name={ride.driver.name} size={48} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold">{ride.driver.name} <span className="inline-flex items-center gap-0.5 text-sm font-semibold text-amber-600"><Star className="h-3.5 w-3.5 fill-current" aria-hidden />{ride.driver.rating.toFixed(1)}</span></p>
            <p className="flex items-center gap-1 text-sm text-muted"><VehicleIcon type={ride.driver.vehicleType} className="h-4 w-4" />{RIDE_NAME[ride.driver.vehicleType]}</p>
          </div>
          <span className="rounded-lg border-2 border-indigo-deep bg-saffron px-2.5 py-1 text-sm font-black tracking-wider text-indigo-deep">{ride.driver.plate}</span>
        </div>
      )}
      {ride.driver && ride.match && !["cancelled_by_driver", "cancelled_by_rider"].includes(st) && (
        <button className="min-h-10 text-sm font-semibold text-indigo-deep underline underline-offset-2 dark:text-saffron" onClick={() => setWhy(true)}>Why this driver?</button>
      )}
      <Sheet open={why && !!ride.match} onClose={() => setWhy(false)} title="Why this driver?">
        {ride.match && (
          <div className="space-y-3 text-sm">
            <ul className="space-y-1.5">
              {ride.match.reasons.length ? ride.match.reasons.map((r) => <li key={r} className="flex gap-2"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-peacock" aria-hidden />{r}</li>) : <li>Best overall match for your pickup.</li>}
            </ul>
            <div className="space-y-2 border-t border-line pt-3">
              <p className="text-xs font-bold uppercase tracking-wide text-muted">How we scored them</p>
              {ride.match.factors.filter((f) => f.key !== "reposition" || f.value > 0).map((f) => {
                const neg = f.contribution < 0;
                return (
                  <div key={f.key}>
                    <div className="flex justify-between text-xs"><span>{f.label}</span><span className={neg ? "text-terracotta" : "text-muted"}>{neg ? "−" : "+"}{Math.abs(f.contribution * 100).toFixed(0)} pts</span></div>
                    <div className="h-1.5 overflow-hidden rounded bg-sand dark:bg-surface-2"><div className={`h-full ${neg ? "bg-terracotta" : "bg-saffron"}`} style={{ width: `${Math.round(f.value * 100)}%` }} /></div>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-muted">We balance pickup time with driver rating, reliability and fairness, and match all nearby riders together so everyone waits less.</p>
          </div>
        )}
      </Sheet>

      <dl className="space-y-2 rounded-[1.25rem] border border-line bg-surface p-3.5 text-sm">
        <div className="flex gap-2.5"><dt aria-label="Pickup" className="mt-1"><span className="block h-3 w-3 rounded-full border-[3px] border-indigo-deep dark:border-ink" /></dt><dd className="line-clamp-2">{ride.pickup.address ?? "Pickup"}</dd></div>
        <div className="flex gap-2.5"><dt aria-label="Drop" className="mt-0.5"><MapPin className="h-4 w-4 text-saffron" aria-hidden /></dt><dd className="line-clamp-2">{ride.drop.address ?? "Drop"}</dd></div>
        <div className="flex justify-between border-t border-line pt-2">
          <dt className="text-muted">{st === "completed" ? "Final fare" : "Est. fare"} · {isPass ? "Commute Pass" : ride.paymentMethod}</dt><dd className="font-extrabold tabular-nums">{fmtINR(fare ?? 0)}</dd>
        </div>
        {ride.promoCode && <p className="text-xs font-medium text-peacock">Promo {ride.promoCode} applied</p>}
      </dl>

      {["driver_arriving", "arrived", "accepted"].includes(st) && ride.otp && (
        <div className="rounded-[1.25rem] bg-indigo-deep p-3.5 text-center text-white dark:bg-surface-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-white/70">Your ride OTP</p>
          <p className="mt-1 flex justify-center gap-2">{ride.otp.split("").map((d, i) => <span key={i} className="grid h-12 w-10 place-items-center rounded-xl bg-white/10 text-2xl font-black tabular-nums">{d}</span>)}</p>
        </div>
      )}
      {["searching", "offered", "requested"].includes(st) && ride.otp && <p className="text-xs text-muted">Ride OTP (share with driver at pickup): <b className="tracking-widest text-ink">{ride.otp}</b></p>}

      {extras}
      {st === "completed" && onRate && <Button variant="secondary" className="w-full" icon={Star} onClick={onRate}>Rate &amp; tip your driver</Button>}
      {cancellable && (
        <>
          {fee > 0 && <p className="text-xs text-amber-700 dark:text-saffron">Cancelling now costs {fmtINR(fee)}.</p>}
          <Button variant="outline" className="w-full !text-terracotta" onClick={() => setAskCancel(true)}>Cancel ride</Button>
        </>
      )}
      {terminal && <Button className="w-full" size="lg" onClick={onDismiss}>{st === "completed" ? "Done" : "Book another ride"}</Button>}
      <Modal open={askCancel} onClose={() => setAskCancel(false)} title="Cancel this ride?"
        footer={<><Button variant="ghost" onClick={() => setAskCancel(false)}>Keep ride</Button><Button variant="danger" loading={busy} onClick={cancel}>Cancel ride</Button></>}>
        {fee ? `A ${fmtINR(fee)} cancellation fee applies.` : isPass ? "Pass rides can be cancelled free of charge, and a cancelled ride is not used up from your pass." : "You won't be charged."}
      </Modal>
    </div>
  );
}
