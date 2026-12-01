import L from "leaflet";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { ACTIVE_RIDE_STATUSES, FLEET_EVENTS, PULSE_EVENTS, RIDE_EVENTS, VEHICLE_TYPES, VEHICLES, type DriverPosition, type FleetBatch, type RideDto, type RouteInfo } from "@raaha/shared";
import { Booking } from "../components/Booking";
import { RideStatusCard } from "../components/RideStatus";
import { RateSheet } from "../components/RateSheet";
import { SafetyBar, SosFab } from "../components/SafetyBar";
import { enableNotifications, notify } from "../lib/notify";
import { useChat } from "../lib/useChat";
import { AppShell } from "../components/Shell";
import { PlaceInput } from "../components/PlaceInput";
import { Briefcase, Home, Locate, Plus } from "lucide-react";
import { Chip, useToast } from "../components/ui";
import { useT } from "../lib/i18n";
import { driverApi, geoApi, rideApi, type Place } from "../lib/api";
import { DEFAULT_CENTER, SmoothMarker, meIcon, pinIcon, routeLine, toLL, useGeolocation, useLeafletMap, vehicleIcon } from "../lib/map";
import { loadSaved, savePlace, type SavedKey } from "../lib/savedPlaces";
import { getSocket } from "../lib/socket";
import { fmtINR } from "../lib/format";
import { useAuth } from "../store/auth";

const NEARBY_KM = 5;

export default function Passenger() {
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const { ref, map } = useLeafletMap(DEFAULT_CENTER);
  const { pos, error: geoError } = useGeolocation();
  const [pickup, setPickup] = useState<Place | null>(null);
  const [drop, setDrop] = useState<Place | null>(null);
  const [route, setRoute] = useState<RouteInfo | null>(null);
  const [routing, setRouting] = useState(false);
  const [saved, setSaved] = useState(loadSaved);
  const [driverCount, setDriverCount] = useState(0);
  const [ride, setRide] = useState<RideDto | null>(null);
  const [rateFor, setRateFor] = useState<RideDto | null>(null);
  // "Book again" from Trips hands over both ends of the trip.
  const rebook = (useLocation().state as { rebook?: { pickup: Place; drop: Place } } | null)?.rebook;
  useEffect(() => { if (rebook) { centeredOnce.current = true; setPickup(rebook.pickup); setDrop(rebook.drop); window.history.replaceState({}, ""); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [driverPos, setDriverPos] = useState<{ lat: number; lng: number } | null>(null);
  const matched = useRef<SmoothMarker | null>(null);
  const driverLine = useRef<L.FeatureGroup | null>(null);

  // Restore an in-flight ride after reload/reconnect, then follow live status events.
  useEffect(() => {
    rideApi.active().then(({ ride }) => { if (ride) { setRide(ride); if (ride.driverPosition) setDriverPos(ride.driverPosition); } }).catch(() => {});
  }, [connected]);
  useEffect(() => {
    const s = getSocket();
    if (!s) return;
    const on = (r: RideDto) => {
      setRide((cur) => {
        if (cur && cur.id !== r.id && ACTIVE_RIDE_STATUSES.includes(cur.status)) return cur;
        if (r.status === "cancelled_by_rider") return null; // the rider did this themselves
        return r;
      });
      if (r.status === "driver_arriving") { toast(`${r.driver?.name ?? "Your driver"} is on the way`, "success"); notify("Driver on the way", `${r.driver?.name ?? "Your driver"} (${r.driver?.plate ?? ""}) is heading to you`); }
      if (r.status === "arrived") { toast("Your driver has arrived", "success"); notify("Your driver has arrived", "Share your OTP to start the trip"); }
      if (r.status === "completed") { setRateFor(r); notify("Trip complete", `Fare ${fmtINR(r.finalFare ?? r.estFare ?? 0)}`); }
      if (r.status === "cancelled_by_driver") notify("Driver cancelled", "Book again to find another driver");
      if (r.driverPosition) setDriverPos(r.driverPosition);
    };
    const onPos = (p: { lat: number; lng: number }) => setDriverPos(p);
    const onBreach = ({ rideId, credit }: { rideId: string; credit: number }) => {
      setRide((cur) => (cur && cur.id === rideId ? { ...cur, guarantee: { promisedMin: cur.guarantee?.promisedMin ?? 0, met: false, credit } } : cur));
      toast(`Sorry we're late — ${fmtINR(credit)} added to your wallet`, "success"); notify("Running late", `${fmtINR(credit)} credited to your wallet`);
    };
    s.on(RIDE_EVENTS.status, on); s.on(RIDE_EVENTS.driverPosition, onPos); s.on(PULSE_EVENTS.breach, onBreach);
    return () => { s.off(RIDE_EVENTS.status, on); s.off(RIDE_EVENTS.driverPosition, onPos); s.off(PULSE_EVENTS.breach, onBreach); };
  }, [connected, toast]);

  const live = !!ride && ["driver_arriving", "arrived", "in_progress", "accepted"].includes(ride.status);
  const chat = useChat(ride?.id ?? null, live);
  // Matched driver marker glides to each streamed position.
  useEffect(() => {
    if (!map) return;
    if (!live || !driverPos) { matched.current?.remove(); matched.current = null; return; }
    if (!matched.current) matched.current = new SmoothMarker(map, driverPos, vehicleIcon(ride!.driver?.vehicleType ?? ride!.vehicleType), { zIndexOffset: 1000 });
    else matched.current.moveTo(driverPos);
  }, [map, live, driverPos]); // eslint-disable-line react-hooks/exhaustive-deps
  // Dashed line from the driver to the pickup while they're on the way.
  const approaching = ride?.status === "driver_arriving";
  const approachKey = approaching ? ride!.id : "";
  useEffect(() => {
    driverLine.current?.remove(); driverLine.current = null;
    if (!map || !approaching || !driverPos) return;
    let cancelled = false;
    geoApi.route(driverPos, ride!.pickup).then((r) => {
      if (!cancelled) driverLine.current = routeLine(map, r.geometry, { color: "#0F766E", dashed: true });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [map, approachKey, !!driverPos]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!ride) { setDriverPos(null); matched.current?.remove(); matched.current = null; } }, [ride]);

  const markers = useRef(new Map<string, SmoothMarker>());
  const meRef = useRef<L.Marker | null>(null);
  const pickupPin = useRef<L.Marker | null>(null);
  const dropPin = useRef<L.Marker | null>(null);
  const line = useRef<L.FeatureGroup | null>(null);
  const pickupRef = useRef(pickup);
  pickupRef.current = pickup;
  const centeredOnce = useRef(false);

  const savedList = useMemo(() => Object.entries(saved).map(([k, p]) => ({ ...p!, label: `${k}: ${p!.label}` })), [saved]);

  // Current location → "me" dot + default pickup (reverse-geocoded).
  useEffect(() => {
    if (!map || !pos) return;
    meRef.current ??= L.marker(toLL(pos), { icon: meIcon(), interactive: false }).addTo(map);
    meRef.current.setLatLng(toLL(pos));
    if (!centeredOnce.current) {
      centeredOnce.current = true;
      map.setView(toLL(pos), 15);
      setPickup({ label: "Current location", ...pos });
      geoApi.reverse(pos.lat, pos.lng).then(({ place }) => setPickup((p) => (p?.label === "Current location" ? place : p))).catch(() => {});
    }
  }, [map, pos]);
  useEffect(() => { if (geoError) toast(`${geoError} — showing the city centre`, "info"); }, [geoError, toast]);

  // Draggable pickup / drop pins.
  const syncPin = useCallback((ref: React.MutableRefObject<L.Marker | null>, place: Place | null, color: string, letter: string, set: (p: Place) => void) => {
    if (!map) return;
    if (!place) { ref.current?.remove(); ref.current = null; return; }
    if (!ref.current) {
      ref.current = L.marker(toLL(place), { icon: pinIcon(color, letter), draggable: true }).addTo(map);
      ref.current.on("dragend", async () => {
        const ll = ref.current!.getLatLng();
        set({ label: "Dropped pin", lat: ll.lat, lng: ll.lng });
        try { set((await geoApi.reverse(ll.lat, ll.lng)).place); } catch { /* keep generic label */ }
      });
    } else ref.current.setLatLng(toLL(place));
  }, [map]);
  // While a ride is active the pins show that ride's ends (also after a reload, when the form state is empty).
  const shownPickup: Place | null = ride ? { label: ride.pickup.address ?? "Pickup", lat: ride.pickup.lat, lng: ride.pickup.lng } : pickup;
  const shownDrop: Place | null = ride ? { label: ride.drop.address ?? "Drop", lat: ride.drop.lat, lng: ride.drop.lng } : drop;
  const shownKey = ride ? ride.id : "";
  useEffect(() => syncPin(pickupPin, shownPickup, "#1F1B4D", "A", setPickup), [shownPickup?.lat, shownPickup?.lng, syncPin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => syncPin(dropPin, shownDrop, "#F59E0B", "B", setDrop), [shownDrop?.lat, shownDrop?.lng, syncPin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { // frame the ride when one starts or is restored
    if (!map || !ride || !shownKey) return;
    const pts: L.LatLngTuple[] = [toLL(ride.pickup), toLL(ride.drop)];
    if (driverPos) pts.push(toLL(driverPos));
    map.invalidateSize();
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 70], paddingBottomRight: [40, Math.round(window.innerHeight * 0.5)], maxZoom: 16 });
  }, [map, shownKey, !!driverPos]); // eslint-disable-line react-hooks/exhaustive-deps

  // Route preview.
  useEffect(() => {
    if (!map) return;
    line.current?.remove(); line.current = null;
    if (!pickup || !drop) { setRoute(null); return; }
    let cancelled = false;
    setRouting(true);
    const t = setTimeout(() => {
      geoApi.route(pickup, drop).then((r) => {
        if (cancelled) return;
        setRoute(r);
        line.current = routeLine(map, r.geometry, { dashed: r.source === "fallback" });
        map.fitBounds(line.current.getBounds(), { paddingTopLeft: [40, 70], paddingBottomRight: [40, Math.round(window.innerHeight * 0.5)] });
      }).catch(() => toast("Couldn't get a route", "error")).finally(() => !cancelled && setRouting(false));
    }, 300);
    return () => { cancelled = true; clearTimeout(t); };
  }, [map, pickup, drop, toast]);

  // Nearby drivers: one REST snapshot for instant paint, then the server streams a batched snapshot per second
  // for exactly the area this map shows (it never sends drivers outside the viewport).
  const upsertDriver = useCallback((d: Pick<DriverPosition, "id" | "lat" | "lng" | "vehicleType">) => {
    if (!map) return;
    const m = markers.current.get(d.id);
    if (m) m.moveTo(d); else markers.current.set(d.id, new SmoothMarker(map, d, vehicleIcon(d.vehicleType)));
  }, [map]);

  useEffect(() => {
    if (!map) return;
    const center = pickup ?? pos ?? DEFAULT_CENTER;
    driverApi.nearby(center.lat, center.lng, NEARBY_KM).then(({ drivers }) => { drivers.forEach(upsertDriver); setDriverCount(markers.current.size); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, !!pickup, connected]);

  useEffect(() => {
    const s = getSocket();
    if (!map || !s) return;
    let t: ReturnType<typeof setTimeout>;
    const send = () => {
      const b = map.getBounds().pad(0.2);
      s.emit(FLEET_EVENTS.viewport, { minLat: b.getSouth(), maxLat: b.getNorth(), minLng: b.getWest(), maxLng: b.getEast(), zoom: Math.round(map.getZoom()) });
    };
    const debounced = () => { clearTimeout(t); t = setTimeout(send, 250); };
    const onBatch = (b: FleetBatch) => {
      const seen = new Set<string>();
      for (const [id, lat, lng, , , vi] of b.drivers) { seen.add(id); upsertDriver({ id, lat, lng, vehicleType: VEHICLE_TYPES[vi] ?? "mini" }); }
      for (const [id, m] of markers.current) if (!seen.has(id)) { m.remove(); markers.current.delete(id); } // gone offline, busy, or out of view
      setDriverCount(markers.current.size);
    };
    s.on(FLEET_EVENTS.batch, onBatch); map.on("moveend", debounced); send();
    return () => { clearTimeout(t); s.off(FLEET_EVENTS.batch, onBatch); map.off("moveend", debounced); };
  }, [map, connected, upsertDriver]);

  const recenter = () => { const c = pos ?? pickup; if (map && c) map.flyTo(toLL(c), 15); else toast("Location unavailable", "info"); };
  const save = (k: SavedKey, p: Place | null) => { if (!p) return; savePlace(k, p); setSaved(loadSaved()); toast(`Saved as ${k}`, "success"); };

  const t = useT();
  const idle = !ride;
  return (
    <AppShell title={idle ? t("ride.where") : "Your ride"} map>
      <div ref={ref} className="absolute inset-0 z-0" role="application" aria-label="Map" />
      <div className="pointer-events-none absolute inset-x-0 top-3 z-[500] flex items-start justify-between px-3">
        <span className="pointer-events-auto">{live && ride ? <SosFab ride={ride} /> : idle && <Chip tone="neutral" className="bg-surface/95 shadow-soft"><span className={`h-2 w-2 rounded-full ${driverCount ? "bg-peacock" : "bg-terracotta"}`} aria-hidden />{driverCount ? `${driverCount} driver${driverCount === 1 ? "" : "s"} in view` : t("ride.noDrivers")}</Chip>}</span>
        <button onClick={recenter} aria-label="Recenter map" className="pointer-events-auto grid h-12 w-12 place-items-center rounded-full bg-surface shadow-soft"><Locate className="h-5 w-5" aria-hidden /></button>
      </div>

      <section aria-label={ride ? "Ride status" : "Plan your ride"} className="absolute inset-x-0 bottom-0 z-[600] max-h-[62%] overflow-y-auto rounded-t-[1.75rem] bg-surface p-4 shadow-float">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line" aria-hidden />
        {ride ? (
          <RideStatusCard ride={ride} driverPos={driverPos} onCancelled={() => setRide(null)} onDismiss={() => setRide(null)} onRate={() => setRateFor(ride)} extras={live ? <SafetyBar ride={ride} role="passenger" chat={chat} sos={false} /> : null} />
        ) : (
          <div className="space-y-3">
            <PlaceInput label="Pickup location" tone="pickup" value={pickup} onSelect={setPickup} near={pos ?? DEFAULT_CENTER} saved={savedList} />
            <PlaceInput label={t("ride.where")} value={drop} onSelect={setDrop} near={pickup ?? pos ?? DEFAULT_CENTER} saved={savedList} />
            <div className="flex flex-wrap gap-2" aria-label="Saved places">
              {([["Home", Home, t("ride.home")], ["Work", Briefcase, t("ride.work")]] as const).map(([k, Icon, label]) => (
                saved[k]
                  ? <Chip key={k} icon={Icon} onClick={() => setDrop(saved[k]!)}>{label}</Chip>
                  : <Chip key={k} icon={Plus} onClick={() => (drop ? save(k, drop) : toast(`Pick a destination first, then tap ${label} to save it`, "info"))}>{`Add ${label}`}</Chip>
              ))}
            </div>
            {routing && <p className="text-sm text-muted">Finding route…</p>}
            {route && <p className="text-sm font-bold">{route.distanceKm.toFixed(1)} km · ~{Math.max(1, Math.round(route.durationMin))} min</p>}
            {!pickup || !drop ? <p className="text-xs text-muted">Tip: drag the pins on the map to fine-tune locations.</p> : null}
            {pickup && drop && <Booking pickup={pickup} drop={drop} onBooked={(r) => { enableNotifications(); setRide(r); }} />}
          </div>
        )}
      </section>
      <RateSheet ride={rateFor} role="passenger" onClose={() => setRateFor(null)} />
    </AppShell>
  );
}
