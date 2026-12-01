import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { Clock, Lock, MapPin, Star } from "lucide-react";
import { type ShareView } from "@raaha/shared";
import { Logo } from "../components/Logo";
import { Chip } from "../components/ui";
import { RIDE_NAME, VehicleIcon } from "../lib/vehicles";
import { ApiError, safetyApi } from "../lib/api";
import { SmoothMarker, pinIcon, toLL, useLeafletMap, vehicleIcon } from "../lib/map";

const LABEL: Record<string, string> = {
  accepted: "Driver assigned", driver_arriving: "Driver is on the way to pickup", arrived: "Driver has arrived at pickup",
  in_progress: "Trip in progress", completed: "Trip ended safely", cancelled_by_rider: "Trip was cancelled", cancelled_by_driver: "Trip was cancelled",
};

/** Public, read-only live tracking page. No login; the unguessable link is the credential. */
export default function Track() {
  const { token = "" } = useParams();
  const [view, setView] = useState<ShareView | null>(null);
  const [err, setErr] = useState<{ status: number; msg: string } | null>(null);
  const { ref, map } = useLeafletMap({ lat: 12.9759, lng: 77.6055 }, 13);
  const marker = useRef<SmoothMarker | null>(null);
  const framed = useRef(false);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try { const v = await safetyApi.publicView(token); if (!stop) { setView(v); setErr(null); } }
      catch (e) { if (!stop) setErr({ status: e instanceof ApiError ? e.status : 0, msg: e instanceof Error ? e.message : "Offline" }); }
    };
    void tick();
    const t = setInterval(tick, 4000);
    return () => { stop = true; clearInterval(t); };
  }, [token]);

  useEffect(() => {
    if (!map || !view) return;
    if (!framed.current) {
      framed.current = true;
      L.marker(toLL(view.pickup), { icon: pinIcon("#1F1B4D", "A") }).addTo(map);
      L.marker(toLL(view.drop), { icon: pinIcon("#F59E0B", "B") }).addTo(map);
      map.fitBounds(L.latLngBounds([toLL(view.pickup), toLL(view.drop)]), { padding: [50, 50] });
    }
    if (view.driverPosition) {
      if (!marker.current) marker.current = new SmoothMarker(map, view.driverPosition, vehicleIcon(view.vehicleType));
      else marker.current.moveTo(view.driverPosition, 3500);
    } else { marker.current?.remove(); marker.current = null; }
  }, [map, view]);

  const fatal = err && (err.status === 404 || err.status === 410);
  return (
    <div className="mx-auto flex min-h-dvh max-w-3xl flex-col gap-3 px-4 py-4">
      <header className="flex items-center justify-between gap-2">
        <Logo className="h-14" />
        <Chip tone="info">Read-only</Chip>
      </header>
      {fatal ? (
        <div className="jaali rounded-[1.25rem] border border-line bg-surface p-8 text-center shadow-soft" role="alert">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-brand-100 text-amber-700">{err.status === 410 ? <Clock className="h-8 w-8" aria-hidden /> : <Lock className="h-8 w-8" aria-hidden />}</span>
          <p className="mt-3 text-lg font-extrabold">{err.status === 410 ? "This link has expired" : "This link isn't valid"}</p>
          <p className="text-sm text-muted">{err.status === 410 ? "Tracking links stop working shortly after the trip ends." : "It may have been stopped by the rider."}</p>
        </div>
      ) : (
        <>
          <div className="rounded-[1.25rem] border border-line bg-surface p-4 shadow-soft">
            <p className="text-lg font-extrabold" role="status" aria-live="polite">{view ? LABEL[view.status] ?? view.status.replace(/_/g, " ") : "Loading…"}</p>
            {view?.driver && <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-muted"><VehicleIcon type={view.vehicleType} className="h-4 w-4" />{RIDE_NAME[view.vehicleType]} · {view.driver.firstName} · <span className="inline-flex items-center gap-0.5"><Star className="h-3.5 w-3.5 fill-saffron text-saffron" aria-hidden />{view.driver.rating.toFixed(1)}</span> · <b className="text-ink">{view.driver.plate}</b></p>}
            {view && <p className="mt-1 flex items-center gap-1 truncate text-xs text-muted"><span className="truncate">{view.pickup.address ?? "Pickup"}</span> → <MapPin className="h-3 w-3 shrink-0 text-saffron" aria-hidden /><span className="truncate">{view.drop.address ?? "Drop"}</span></p>}
            {err && !fatal && <p className="mt-1 text-xs text-amber-700">Reconnecting…</p>}
            {view && !view.driverPosition && !["completed", "cancelled_by_rider", "cancelled_by_driver"].includes(view.status) && <p className="mt-1 text-xs text-muted">Waiting for the driver's location…</p>}
          </div>
          <div ref={ref} className="min-h-80 flex-1 overflow-hidden rounded-[1.25rem] border border-line shadow-soft" />
        </>
      )}
    </div>
  );
}
