import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { Briefcase, Home } from "lucide-react";
import { geoApi, type Place } from "../lib/api";
import { DEFAULT_CENTER, pinIcon, routeLine, toLL, useLeafletMap } from "../lib/map";
import { PlaceInput } from "./PlaceInput";
import { SegmentedControl } from "./ui";

/** Pick home and office by searching or tapping the map; the pins can be dragged to fine-tune. */
export function RoutePicker({ home, office, onHome, onOffice }: { home: Place | null; office: Place | null; onHome: (p: Place) => void; onOffice: (p: Place) => void }) {
  const { ref, map } = useLeafletMap(home ?? office ?? DEFAULT_CENTER, 12);
  const [target, setTarget] = useState<"home" | "office">("home");
  const pins = useRef<{ home: L.Marker | null; office: L.Marker | null }>({ home: null, office: null });
  const line = useRef<L.FeatureGroup | null>(null);
  const targetRef = useRef(target); targetRef.current = target;
  const cb = useRef({ onHome, onOffice }); cb.current = { onHome, onOffice };

  const resolve = async (lat: number, lng: number, which: "home" | "office") => {
    const set = which === "home" ? cb.current.onHome : cb.current.onOffice;
    set({ label: "Dropped pin", lat, lng });
    try { set((await geoApi.reverse(lat, lng)).place); } catch { /* keep the generic label */ }
  };
  useEffect(() => {
    if (!map) return;
    const click = (e: L.LeafletMouseEvent) => { void resolve(e.latlng.lat, e.latlng.lng, targetRef.current); setTarget((t) => (t === "home" ? "office" : t)); };
    map.on("click", click);
    return () => { map.off("click", click); };
  }, [map]);

  useEffect(() => {
    if (!map) return;
    (["home", "office"] as const).forEach((k) => {
      const place = k === "home" ? home : office;
      const cur = pins.current[k];
      if (!place) { cur?.remove(); pins.current[k] = null; return; }
      if (cur) cur.setLatLng(toLL(place));
      else {
        const m = L.marker(toLL(place), { icon: pinIcon(k === "home" ? "#1F1B4D" : "#F59E0B", k === "home" ? "A" : "B"), draggable: true }).addTo(map);
        m.on("dragend", () => { const ll = m.getLatLng(); void resolve(ll.lat, ll.lng, k); });
        pins.current[k] = m;
      }
    });
    line.current?.remove(); line.current = null;
    if (home && office) {
      line.current = routeLine(map, [home, office], { dashed: true });
      map.fitBounds(L.latLngBounds([toLL(home), toLL(office)]), { padding: [40, 40] });
    } else if (home || office) map.setView(toLL((home ?? office)!), 14);
  }, [map, home, office]);

  return (
    <div className="space-y-3">
      <PlaceInput label="Home" tone="pickup" value={home} onSelect={onHome} near={DEFAULT_CENTER} saved={[]} />
      <PlaceInput label="Office" value={office} onSelect={onOffice} near={home ?? DEFAULT_CENTER} saved={[]} />
      <SegmentedControl label="Tap the map to set" value={target} onChange={setTarget} options={[{ value: "home", label: "Tap map: Home", icon: Home }, { value: "office", label: "Tap map: Office", icon: Briefcase }]} />
      <div ref={ref} className="h-52 w-full overflow-hidden rounded-[1.25rem] border border-line" role="application" aria-label="Map for choosing home and office" />
    </div>
  );
}
