import L from "leaflet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ACTIVE_RIDE_STATUSES, PLATFORM_FEE_RATE, PULSE_EVENTS, RIDE_EVENTS, SOCKET_EVENTS, VEHICLES, destinationPoint, pointAlong, type LatLng, type OfferDto, type PulseScoreDto, type RepositionDto, type RideDto } from "@raaha/shared";
import { AppShell } from "../components/Shell";
import { CircleCheck, Crosshair, Locate, MapPin, Navigation, Route, Satellite, Timer, Wifi, WifiOff } from "lucide-react";
import { Button, Card, Chip, Modal, SegmentedControl, Sheet, Toggle, cx, inputCls, useToast } from "../components/ui";
import { fmtINR } from "../lib/format";
import { useT } from "../lib/i18n";
import { RIDE_NAME, VehicleIcon } from "../lib/vehicles";
import { ApiError, driverApi, geoApi, pulseApi, tripApi } from "../lib/api";
import { DEFAULT_CENTER, SmoothMarker, meIcon, pinIcon, routeLine, toLL, useGeolocation, useLeafletMap } from "../lib/map";
import { getSocket } from "../lib/socket";
import { useAuth } from "../store/auth";
import { RateSheet } from "../components/RateSheet";
import { SafetyBar } from "../components/SafetyBar";
import { enableNotifications, notify } from "../lib/notify";
import { useChat } from "../lib/useChat";
import { PulseScoreCard, TipCard } from "../components/PulseDriver";

const TICK_MS = 2000;
const SIM_KMH = 30;

interface Fix extends LatLng { heading: number; speed: number }
const inr = (n: number | null | undefined) => fmtINR(n ?? 0);

function useCountdown(expiresAt?: string) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!expiresAt) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((new Date(expiresAt).getTime() - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 250);
    return () => clearInterval(t);
  }, [expiresAt]);
  return left;
}

function OfferCard({ offer, onAccept, onDecline, busy }: { offer: OfferDto; onAccept: () => void; onDecline: () => void; busy: boolean }) {
  const left = useCountdown(offer.expiresAt);
  const total = useRef(Math.max(1, Math.round((new Date(offer.expiresAt).getTime() - Date.now()) / 1000) || 15)).current;
  const R = 26, C = 2 * Math.PI * R;
  return (
    <div className="space-y-3 rounded-[1.25rem] border-2 border-saffron bg-brand-50 p-4 dark:bg-saffron/10">
      <div className="flex items-center gap-3">
        <div className="relative h-16 w-16 shrink-0" role="timer" aria-label={`${left} seconds left`}>
          <svg viewBox="0 0 64 64" className="-rotate-90"><circle cx="32" cy="32" r={R} fill="none" stroke="currentColor" strokeOpacity=".15" strokeWidth="6" /><circle cx="32" cy="32" r={R} fill="none" stroke="#F59E0B" strokeWidth="6" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - Math.min(1, left / Math.max(total, left)))} style={{ transition: "stroke-dashoffset .3s linear" }} /></svg>
          <span className="absolute inset-0 grid place-items-center text-xl font-black tabular-nums">{left}</span>
        </div>
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-lg font-extrabold"><VehicleIcon type={offer.vehicleType} className="h-5 w-5" />New ride request</p>
          <p className="text-sm text-muted">{offer.riderName} · {offer.pickupDistanceKm} km away · ~{offer.pickupEtaMin} min</p>
        </div>
      </div>
      <dl className="space-y-2 rounded-2xl bg-surface p-3 text-sm">
        <div className="flex gap-2.5"><dt aria-label="Pickup" className="mt-1"><span className="block h-3 w-3 rounded-full border-[3px] border-indigo-deep dark:border-ink" /></dt><dd className="line-clamp-2">{offer.pickup.address ?? "Pickup"}</dd></div>
        <div className="flex gap-2.5"><dt aria-label="Drop" className="mt-0.5"><MapPin className="h-4 w-4 text-saffron" aria-hidden /></dt><dd className="line-clamp-2">{offer.drop.address ?? "Drop"}</dd></div>
        <div className="flex justify-between border-t border-line pt-2"><dt className="text-muted">Estimated fare</dt><dd className="text-lg font-extrabold tabular-nums">{inr(offer.estFare)}</dd></div>
        {offer.bonus ? <div className="flex justify-between text-peacock"><dt>High-demand bonus</dt><dd className="font-bold">+{inr(offer.bonus)}</dd></div> : null}
      </dl>
      <div className="grid grid-cols-[1fr_2fr] gap-2">
        <Button variant="outline" size="lg" disabled={busy} onClick={onDecline}>Decline</Button>
        <Button size="lg" loading={busy} disabled={left === 0} onClick={onAccept}>Accept</Button>
      </div>
    </div>
  );
}

export default function Driver() {
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const { ref, map } = useLeafletMap(DEFAULT_CENTER);
  const [online, setOnline] = useState(false);
  const [approved, setApproved] = useState(true);
  const [declined, setDeclined] = useState<string | null>(null);
  const [mode, setMode] = useState<"gps" | "sim">("gps");
  const [simMult, setSimMult] = useState(1);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(0);
  const [offer, setOffer] = useState<OfferDto | null>(null);
  const [ride, setRide] = useState<RideDto | null>(null);
  const [summary, setSummary] = useState<RideDto | null>(null);
  const [rateRider, setRateRider] = useState<RideDto | null>(null);
  const [repo, setRepo] = useState<RepositionDto | null>(null);
  const [score, setScore] = useState<PulseScoreDto | null>(null);
  const [pulseOn, setPulseOn] = useState(false);
  const [otp, setOtp] = useState("");
  const [navInfo, setNavInfo] = useState<{ km: number; min: number } | null>(null);
  const { pos: gps, error: gpsError } = useGeolocation(true);

  const fix = useRef<Fix | null>(null);
  const me = useRef<SmoothMarker | null>(null);
  const wanderLine = useRef<L.FeatureGroup | null>(null);
  const navLine = useRef<L.FeatureGroup | null>(null);
  const targetPin = useRef<L.Marker | null>(null);
  const home = useRef<LatLng>(DEFAULT_CENTER);
  const anchor = useRef<LatLng | null>(null); // idle simulation roams around here instead of drifting away

  const active = ride && ACTIVE_RIDE_STATUSES.includes(ride.status) ? ride : null;
  const chat = useChat(active?.id ?? null, !!active);
  // Where the driver should be heading right now.
  const heading = !active && repo?.status === "accepted" ? repo : null; // following a Pulse pre-position tip
  const target: LatLng | null = useMemo(() => {
    if (active) return active.status === "in_progress" ? active.drop : active.pickup;
    return heading ? heading.to : null;
  }, [active?.id, active?.status, heading?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const targetKey = active ? `${active.id}:${active.status === "in_progress" ? "drop" : "pickup"}` : heading ? `tip:${heading.id}` : "none";

  const place = useCallback((f: Fix) => {
    fix.current = f;
    if (!map) return;
    if (!me.current) me.current = new SmoothMarker(map, f, meIcon());
    else me.current.moveTo(f, TICK_MS);
  }, [map]);

  // Restore full state (online, active ride, pending offer) on load and after every reconnect.
  useEffect(() => {
    driverApi.me().then((d) => {
      setOnline(d.online || !!d.activeRide); setApproved(d.approved); setDeclined(d.approvalStatus === "rejected" ? d.rejectReason ?? "contact support" : null);
      setRide(d.activeRide); setOffer(d.pendingOffer); setRepo(d.reposition ?? null);
      if (d.lat != null && d.lng != null) home.current = { lat: d.lat, lng: d.lng };
    }).catch(() => {});
  }, [connected]);

  const loadScore = useCallback(() => { pulseApi.score().then((r) => { setScore(r.pulse); setPulseOn(r.enabled); }).catch(() => {}); }, []);
  useEffect(() => { loadScore(); }, [loadScore, connected]);

  // Realtime: offers and ride status.
  useEffect(() => {
    const s = getSocket();
    if (!s) return;
    const onOffer = (o: OfferDto) => { setOffer(o); notify("New ride request", `${o.pickupDistanceKm} km away · ${fmtINR(o.estFare)}`); try { navigator.vibrate?.(200); } catch { /* ignore */ } };
    const onExpired = ({ offerId }: { offerId: string }) => setOffer((o) => (o?.offerId === offerId ? null : o));
    const onStatus = (r: RideDto) => {
      setRide((cur) => {
        if (cur && cur.id !== r.id) return cur;
        return r;
      });
      if (r.status === "completed") setSummary(r);
      if (r.status === "cancelled_by_rider") toast(r.cancelFee ? `Rider cancelled — fee ${inr(r.cancelFee)} applies` : "The rider cancelled this ride", "info");
    };
    const onApproval = (e: { approved: boolean; reason: string | null }) => { setApproved(e.approved); setDeclined(e.approved ? null : e.reason ?? "contact support"); toast(e.approved ? "You're approved — you can go online!" : "Your application was declined", e.approved ? "success" : "error"); };
    const onTip = (t: RepositionDto) => { setRepo(t); notify("Busy area ahead", `Move ${t.distanceKm} km · +${fmtINR(t.bonus)} bonus`); };
    const onTipGone = ({ id }: { id: string }) => setRepo((cur) => (cur?.id === id ? null : cur));
    const onArrived = ({ id, bonus }: { id: string; bonus: number }) => { setRepo((cur) => (cur?.id === id ? null : cur)); toast(`You're in position — ${fmtINR(bonus)} bonus added`, "success"); notify("Bonus earned", `${fmtINR(bonus)} for pre-positioning`); loadScore(); };
    s.on(PULSE_EVENTS.suggest, onTip); s.on(PULSE_EVENTS.cancelled, onTipGone); s.on(PULSE_EVENTS.arrived, onArrived);
    s.on("driver:approval", onApproval);
    s.on(RIDE_EVENTS.offer, onOffer); s.on(RIDE_EVENTS.offerExpired, onExpired); s.on(RIDE_EVENTS.status, onStatus);
    return () => { s.off(PULSE_EVENTS.suggest, onTip); s.off(PULSE_EVENTS.cancelled, onTipGone); s.off(PULSE_EVENTS.arrived, onArrived); s.off("driver:approval", onApproval); s.off(RIDE_EVENTS.offer, onOffer); s.off(RIDE_EVENTS.offerExpired, onExpired); s.off(RIDE_EVENTS.status, onStatus); };
  }, [connected, toast, loadScore]);

  // GPS mode: follow the device.
  useEffect(() => {
    if (mode !== "gps" || !gps) return;
    home.current = gps;
    place({ ...gps, heading: fix.current?.heading ?? 0, speed: 0 });
  }, [mode, gps, place]);
  useEffect(() => { if (mode === "gps" && gpsError) toast(`${gpsError} — try "Simulate drive"`, "info"); }, [mode, gpsError, toast]);

  // Navigation: route line + distance/ETA to the current target (pickup or drop).
  useEffect(() => {
    navLine.current?.remove(); navLine.current = null; targetPin.current?.remove(); targetPin.current = null; setNavInfo(null);
    if (!map || !target) return;
    let cancelled = false;
    targetPin.current = L.marker(toLL(target), { icon: pinIcon("#0F766E", heading ? "★" : active?.status === "in_progress" ? "B" : "A") }).addTo(map);
    const from = fix.current ?? home.current;
    geoApi.route(from, target).then((r) => {
      if (cancelled) return;
      navLine.current = routeLine(map, r.geometry);
      map.fitBounds(navLine.current.getBounds(), { paddingTopLeft: [40, 70], paddingBottomRight: [40, Math.round(window.innerHeight * 0.45)] });
      setNavInfo({ km: r.distanceKm, min: r.durationMin });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [map, targetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Simulation: wander when idle; drive the real route to pickup/drop during a ride.
  useEffect(() => {
    if (mode !== "sim" || !map) return;
    let stop = false;
    let path: LatLng[] = [];
    let travelled = 0;
    place({ ...(fix.current ?? home.current), heading: 0, speed: 0 });
    if (!target) map.setView(toLL(fix.current ?? home.current), 14);
    const mps = ((SIM_KMH * simMult) * 1000) / 3600;

    const plan = async () => {
      const from = fix.current ?? home.current;
      anchor.current ??= from;
      const to = target ?? destinationPoint(anchor.current, Math.random() * 360, 0.3 + Math.random() * 1.5);
      try {
        const r = await geoApi.route(from, to);
        if (stop) return;
        path = r.geometry; travelled = 0;
        if (!target) {
          wanderLine.current?.remove();
          wanderLine.current = routeLine(map, path, { muted: true });
        }
      } catch { /* retry next tick */ }
    };
    void plan();
    const t = setInterval(() => {
      if (!path.length) { if (!target) void plan(); return; }
      travelled += (mps * (TICK_MS / 1000)) / 1000;
      const p = pointAlong(path, travelled);
      place({ ...p.pos, heading: p.heading, speed: Math.min(mps, 60) }); // server rejects >70 m/s; sim 10× would exceed it
      if (p.done) { path = []; if (!target) void plan(); }
    }, TICK_MS);
    return () => { stop = true; clearInterval(t); wanderLine.current?.remove(); wanderLine.current = null; };
  }, [mode, map, place, targetKey, simMult]); // eslint-disable-line react-hooks/exhaustive-deps

  // Stream the current fix to the server while online.
  useEffect(() => {
    if (!online) return;
    const t = setInterval(() => {
      const f = fix.current, s = getSocket();
      if (!f || !s?.connected) return;
      s.emit(SOCKET_EVENTS.driverLocation, { lat: f.lat, lng: f.lng, heading: f.heading, speed: f.speed });
      setSent((n) => n + 1);
    }, TICK_MS);
    return () => clearInterval(t);
  }, [online]);

  const fail = (e: unknown) => toast(e instanceof ApiError ? e.message : "Something went wrong", "error");
  async function run(fn: () => Promise<void>) { setBusy(true); try { await fn(); } catch (e) { fail(e); } finally { setBusy(false); } }

  const toggle = () => run(async () => {
    enableNotifications();
    try { const r = await driverApi.setOnline(!online); setOnline(r.online); if (!r.online) setSent(0); }
    catch (e) { if (e instanceof ApiError && e.status === 403) setApproved(false); throw e; }
  });
  const accept = () => run(async () => { if (!offer) return; const { ride } = await tripApi.accept(offer.offerId); setOffer(null); setRide(ride); setOtp(""); })
    .then(() => undefined);
  const decline = () => run(async () => { if (!offer) return; await tripApi.decline(offer.offerId); setOffer(null); });
  const acceptTip = () => run(async () => { if (repo) setRepo((await pulseApi.accept(repo.id)).suggestion); });
  const ignoreTip = () => run(async () => { if (repo) { await pulseApi.ignore(repo.id); setRepo(null); } });
  const arrived = () => run(async () => { if (ride) setRide((await tripApi.arrived(ride.id)).ride); });
  const start = () => run(async () => { if (ride) { setRide((await tripApi.start(ride.id, otp)).ride); setOtp(""); } });
  const end = () => run(async () => { if (ride) { const r = (await tripApi.end(ride.id)).ride; setRide(null); setSummary(r); } });
  const [askCancel, setAskCancel] = useState(false);
  const cancel = () => run(async () => {
    if (!ride) return;
    await tripApi.cancel(ride.id, "Driver cancelled"); setRide(null); setAskCancel(false); toast("Ride cancelled", "info");
  });

  const t = useT();
  const steps = active && (active.status === "driver_arriving" || active.status === "accepted") ? 1 : active?.status === "arrived" ? 2 : active ? 3 : 0;
  const banner = !approved ? { tone: "warn" as const, text: declined ? "Application declined" : "Awaiting approval" } : online ? { tone: "success" as const, text: active ? "On a ride" : t("drive.online") } : { tone: "neutral" as const, text: t("drive.offline") };
  return (
    <AppShell title={t("nav.drive")} map>
      <div ref={ref} className="absolute inset-0 z-0" role="application" aria-label="Map" />
      <div className="pointer-events-none absolute inset-x-0 top-3 z-[500] flex items-start justify-between px-3">
        <Chip tone={banner.tone} dot className="pointer-events-auto bg-surface/95 shadow-soft">{banner.text}{online && ` · ${sent} updates`}</Chip>
        <button onClick={() => { const c = fix.current ?? home.current; map?.flyTo(toLL(c), 15); }} aria-label="Recenter map" className="pointer-events-auto grid h-12 w-12 place-items-center rounded-full bg-surface shadow-soft"><Locate className="h-5 w-5" aria-hidden /></button>
      </div>

      <section aria-label="Driver controls" className="absolute inset-x-0 bottom-0 z-[600] max-h-[75%] space-y-3 overflow-y-auto rounded-t-[1.75rem] bg-surface p-4 shadow-float">
        <div className="mx-auto h-1.5 w-10 rounded-full bg-line" aria-hidden />
        {offer && <OfferCard offer={offer} busy={busy} onAccept={accept} onDecline={decline} />}
        {repo && !active && !offer && <TipCard tip={repo} busy={busy} onAccept={acceptTip} onIgnore={ignoreTip} />}

        {active && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-lg font-extrabold">{active.status === "arrived" ? "Waiting for rider" : active.status === "in_progress" ? "Trip in progress" : "Heading to pickup"}</p>
              <Chip tone="info">{active.status.replace(/_/g, " ")}</Chip>
            </div>
            <ol className="flex gap-1.5" aria-label="Trip steps">{["Pickup", "Start", "Drop"].map((l, i) => <li key={l} className={cx("h-1.5 flex-1 rounded-full", i < steps ? "bg-saffron" : "bg-line")} title={l} />)}</ol>
            <p className="text-sm text-muted">
              {active.status === "in_progress" ? "Drop: " : `${active.riderName ?? "Rider"} · `}
              <span className="font-medium text-ink">{(active.status === "in_progress" ? active.drop.address : active.pickup.address) ?? "—"}</span>
            </p>
            {active.paymentMethod === "pass" && <Chip tone="info">Commute Pass · you earn the full normal fare</Chip>}
            {navInfo && <p className="flex items-center gap-1.5 text-sm font-bold"><Route className="h-4 w-4" aria-hidden />{navInfo.km.toFixed(1)} km · ~{Math.max(1, Math.round(navInfo.min))} min</p>}

            {(active.status === "driver_arriving" || active.status === "accepted") && <Button size="lg" className="w-full" icon={Navigation} loading={busy} onClick={arrived}>I've arrived</Button>}
            {active.status === "arrived" && (
              <div className="space-y-2">
                <label htmlFor="otp" className="text-sm font-semibold">Ask the rider for their 4-digit OTP</label>
                <input id="otp" inputMode="numeric" maxLength={4} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ""))} className={`${inputCls} h-14 text-center text-2xl font-extrabold tracking-[.5em]`} />
                <Button size="lg" className="w-full" loading={busy} disabled={otp.length !== 4} onClick={start}>Start trip</Button>
              </div>
            )}
            {active.status === "in_progress" && <Button size="lg" className="w-full" icon={CircleCheck} loading={busy} onClick={end}>End trip</Button>}
            <SafetyBar ride={active} role="driver" chat={chat} />
            {active.status !== "in_progress" && <Button variant="ghost" className="w-full !text-terracotta" disabled={busy} onClick={() => setAskCancel(true)}>Cancel ride</Button>}
          </div>
        )}

        {!offer && !active && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3 rounded-[1.25rem] bg-sand/60 p-4 dark:bg-surface-2">
              <div>
                <p className="flex items-center gap-2 text-lg font-extrabold">{online ? <Wifi className="h-5 w-5 text-peacock" aria-hidden /> : <WifiOff className="h-5 w-5 text-muted" aria-hidden />}{online ? t("drive.online") : t("drive.offline")}</p>
                <p className="text-xs text-muted">{online ? `Sharing location · ${sent} updates sent` : "Go online to receive ride requests"}</p>
              </div>
              <Toggle size="lg" checked={online} disabled={busy || !!active} onChange={toggle} label={online ? "Go offline" : t("drive.goOnline")} />
            </div>
            {!approved && <p className="rounded-2xl bg-brand-100 p-3 text-sm text-amber-900 dark:bg-saffron/15 dark:text-saffron" role="status">{declined ? `Your application was declined: ${declined}` : "Awaiting admin approval before you can go online."}</p>}
          </div>
        )}

        <details className="group rounded-[1.25rem] border border-line px-4">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-sm font-semibold">Location source & score<Timer className="h-4 w-4 text-muted" aria-hidden /></summary>
          <div className="space-y-3 pb-4">
            <SegmentedControl label="Location source" value={mode} onChange={setMode} options={[{ value: "gps", label: "Device GPS", icon: Satellite }, { value: "sim", label: "Simulate", icon: Crosshair }]} />
            {mode === "sim" && <SegmentedControl label="Simulation speed" value={String(simMult)} onChange={(v) => setSimMult(Number(v))} options={[{ value: "1", label: "1×" }, { value: "3", label: "3×" }, { value: "10", label: "10×" }]} />}
            <p className="text-xs text-muted">Simulate drives real roads at {SIM_KMH} km/h × speed. It heads to the pickup and drop automatically during a ride.</p>
            {score && <PulseScoreCard score={score} pulseOn={pulseOn} />}
          </div>
        </details>
      </section>

      <Modal open={askCancel} onClose={() => setAskCancel(false)} title="Cancel this ride?" footer={<><Button variant="ghost" onClick={() => setAskCancel(false)}>Keep ride</Button><Button variant="danger" loading={busy} onClick={cancel}>Cancel ride</Button></>}>
        Frequent cancellations lower your RAAHA Predict score.
      </Modal>

      <Sheet open={!!summary} onClose={() => setSummary(null)} title="Trip complete">
        {summary && (
          <div className="space-y-3 text-center">
            <p className="text-4xl font-extrabold tabular-nums">{inr(summary.finalFare)}</p>
            <p className="text-sm text-muted">{summary.paymentMethod === "cash" ? "Collect this amount in cash from the rider." : summary.paymentMethod === "pass" ? "Paid from the rider's Commute Pass; you earn the full fare." : `Paid via ${summary.paymentMethod}.`}</p>
            <p className="text-xs text-muted">Quoted {inr(summary.estFare)} · {summary.paymentMethod === "pass" ? "fixed pass fare" : "based on actual distance and time"}</p>
            <p className="rounded-2xl bg-emerald-50 p-3 text-sm dark:bg-emerald-900/30">You earn <b>{fmtINR((summary.finalFare ?? 0) * (1 - PLATFORM_FEE_RATE))}</b> after the {Math.round(PLATFORM_FEE_RATE * 100)}% platform fee</p>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={() => { setRateRider(summary); setSummary(null); }}>Rate rider</Button>
              <Button onClick={() => setSummary(null)}>Done</Button>
            </div>
          </div>
        )}
      </Sheet>
      <RateSheet ride={rateRider} role="driver" onClose={() => setRateRider(null)} />
    </AppShell>
  );
}
