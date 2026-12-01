import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { LatLng, VehicleType } from "@raaha/shared";

export const DEFAULT_CENTER: LatLng = { lat: 12.9759, lng: 77.6055 }; // Bengaluru (matches seed)
export const toLL = (p: LatLng): L.LatLngTuple => [p.lat, p.lng];

const INDIGO = "#1F1B4D", SAFFRON = "#F59E0B";

/** Top-down vehicle silhouettes that point "up" and rotate with the direction of travel. */
const VEHICLE_SVG: Record<VehicleType, string> = {
  bike: `<rect x="14" y="3" width="4" height="26" rx="2" fill="${INDIGO}" stroke="#fff" stroke-width="1.4"/><rect x="8.5" y="9" width="15" height="3.2" rx="1.6" fill="${SAFFRON}" stroke="#fff" stroke-width="1"/><circle cx="16" cy="17" r="2.6" fill="${SAFFRON}"/>`,
  auto: `<rect x="9" y="5" width="14" height="22" rx="6.5" fill="${SAFFRON}" stroke="#fff" stroke-width="1.5"/><rect x="11" y="10" width="10" height="9" rx="3" fill="${INDIGO}"/><circle cx="16" cy="3.8" r="1.9" fill="#fff" stroke="${INDIGO}" stroke-width=".8"/>`,
  mini: `<rect x="9" y="3" width="14" height="26" rx="6" fill="${INDIGO}" stroke="#fff" stroke-width="1.5"/><rect x="11" y="8" width="10" height="6" rx="2" fill="${SAFFRON}"/><rect x="11" y="20" width="10" height="4" rx="1.5" fill="${SAFFRON}" opacity=".65"/>`,
  sedan: `<rect x="9" y="2" width="14" height="28" rx="6" fill="${INDIGO}" stroke="#fff" stroke-width="1.5"/><rect x="11" y="7" width="10" height="6" rx="2" fill="${SAFFRON}"/><rect x="11" y="21" width="10" height="4" rx="1.5" fill="${SAFFRON}" opacity=".65"/>`,
  xl: `<rect x="8.5" y="1" width="15" height="30" rx="5.5" fill="${INDIGO}" stroke="#fff" stroke-width="1.5"/><rect x="10.5" y="5" width="11" height="6" rx="2" fill="${SAFFRON}"/><rect x="10.5" y="14" width="11" height="9" rx="1.5" fill="#fff" opacity=".12"/><rect x="10.5" y="24.5" width="11" height="3.5" rx="1.5" fill="${SAFFRON}" opacity=".65"/>`,
};
export const vehicleIcon = (t: VehicleType) =>
  L.divIcon({ className: "", html: `<div class="raaha-veh" style="width:30px;height:30px;transition:transform .35s linear;filter:drop-shadow(0 2px 3px rgb(31 27 77 / .45))"><svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">${VEHICLE_SVG[t]}</svg></div>`, iconSize: [30, 30], iconAnchor: [15, 15] });

/** "A" = pickup: a clean indigo dot. Anything else = a saffron drop pin (colour overridable). */
export const pinIcon = (color: string, label: string) =>
  label === "A"
    ? L.divIcon({ className: "", html: `<div style="width:20px;height:20px;border-radius:50%;background:${INDIGO};border:4px solid #fff;box-shadow:0 0 0 3px rgb(31 27 77 / .25),0 2px 6px rgb(0 0 0 / .3)"></div>`, iconSize: [20, 20], iconAnchor: [10, 10] })
    : L.divIcon({
        className: "",
        html: `<svg viewBox="0 0 32 42" width="32" height="42" style="filter:drop-shadow(0 3px 3px rgb(31 27 77 / .4))" aria-hidden="true"><path d="M16 1C8 1 2 7.2 2 15c0 10.5 14 26 14 26s14-15.5 14-26C30 7.2 24 1 16 1Z" fill="${label === "B" ? SAFFRON : color}" stroke="#fff" stroke-width="2"/><circle cx="16" cy="15" r="5.2" fill="#fff"/></svg>`,
        iconSize: [32, 42], iconAnchor: [16, 40],
      });
export const meIcon = () =>
  L.divIcon({ className: "", html: `<div style="width:16px;height:16px;border-radius:50%;background:#0F766E;border:3px solid #fff;box-shadow:0 0 0 5px rgb(15 118 110 / .25)"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] });

/** Route line: an indigo stroke over a thin white casing, so it reads on every map style. */
export function routeLine(map: L.Map, pts: LatLng[], opts: { color?: string; dashed?: boolean; muted?: boolean } = {}) {
  const ll = pts.map(toLL);
  const color = opts.color ?? (document.documentElement.classList.contains("dark") ? "#B7B2F5" : INDIGO);
  const dash = opts.dashed ? "2 10" : undefined;
  const casing = L.polyline(ll, { color: "#fff", weight: opts.muted ? 6 : 9, opacity: opts.muted ? 0.6 : 0.95, lineCap: "round", lineJoin: "round" });
  const line = L.polyline(ll, { color, weight: opts.muted ? 3 : 5, opacity: opts.muted ? 0.7 : 1, lineCap: "round", lineJoin: "round", dashArray: dash });
  const group = L.featureGroup([casing, line]).addTo(map);
  return group;
}

/** Marker that glides to each new position instead of teleporting. */
export class SmoothMarker {
  readonly marker: L.Marker;
  private raf = 0;
  constructor(map: L.Map, pos: LatLng, icon: L.Icon | L.DivIcon, opts: L.MarkerOptions = {}) {
    this.marker = L.marker(toLL(pos), { icon, ...opts }).addTo(map);
  }
  private heading = 0;
  /** Rotate vehicle silhouettes toward the direction of travel (no-op for dots and pins). */
  private face(from: L.LatLng, to: LatLng) {
    const dy = (to.lat - from.lat) * 111_320, dx = (to.lng - from.lng) * 111_320 * Math.cos((from.lat * Math.PI) / 180);
    if (Math.hypot(dx, dy) < 2) return; // ignore GPS jitter
    this.heading = (Math.atan2(dx, dy) * 180) / Math.PI;
    const el = this.marker.getElement()?.querySelector<HTMLElement>(".raaha-veh");
    if (el) el.style.transform = `rotate(${this.heading}deg)`;
  }
  moveTo(to: LatLng, ms = 1800) {
    cancelAnimationFrame(this.raf);
    const from = this.marker.getLatLng();
    if (from.lat === to.lat && from.lng === to.lng) return;
    this.face(from, to);
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      this.marker.setLatLng([from.lat + (to.lat - from.lat) * k, from.lng + (to.lng - from.lng) * k]);
      if (k < 1) this.raf = requestAnimationFrame(step);
    };
    this.raf = requestAnimationFrame(step);
  }
  remove() { cancelAnimationFrame(this.raf); this.marker.remove(); }
}

export function useLeafletMap(center: LatLng, zoom = 14) {
  const ref = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const m = L.map(ref.current, { zoomControl: false }).setView(toLL(center), zoom);
    L.control.zoom({ position: "bottomright" }).addTo(m);
    // CARTO's free basemaps now answer with an "API key required" watermark, and the brief rules out keys and paid
    // services, so we use OpenStreetMap's keyless tiles and tone them to a Positron-style palette with CSS (see index.css).
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, className: "raaha-tiles", attribution: "© OpenStreetMap contributors" }).addTo(m);
    const unsub = () => {};
    setMap(m);
    return () => { unsub(); m.remove(); setMap(null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { ref, map };
}

/** Current GPS position with graceful fallback (denied/unavailable → null + error). */
export function useGeolocation(watch = false) {
  const [pos, setPos] = useState<LatLng | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!("geolocation" in navigator)) { setError("Location not supported"); return; }
    const ok = (p: GeolocationPosition) => { setPos({ lat: p.coords.latitude, lng: p.coords.longitude }); setError(null); };
    const bad = (e: GeolocationPositionError) => setError(e.code === 1 ? "Location permission denied" : "Couldn't get location");
    if (watch) { const id = navigator.geolocation.watchPosition(ok, bad, { enableHighAccuracy: true, maximumAge: 2000 }); return () => navigator.geolocation.clearWatch(id); }
    navigator.geolocation.getCurrentPosition(ok, bad, { enableHighAccuracy: true, timeout: 8000 });
  }, [watch]);
  return { pos, error };
}
