import L from "leaflet";
import { useEffect, useRef, useState } from "react";
import { pathLengthKm, pointAlong, type LatLng } from "@raaha/shared";
import { Button } from "./ui";
import { Pause, Play } from "lucide-react";
import { meIcon, pinIcon, routeLine, toLL, useLeafletMap } from "../lib/map";

/** Draws the recorded trip path and replays it as an animated marker (about 8 s end to end). */
export function ReplayMap({ trace, pickup, drop }: { trace: [number, number, number][]; pickup: LatLng; drop: LatLng }) {
  const { ref, map } = useLeafletMap(pickup, 13);
  const marker = useRef<L.Marker | null>(null);
  const raf = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [pct, setPct] = useState(0);
  const path: LatLng[] = trace.map(([lat, lng]) => ({ lat, lng }));
  const total = path.length > 1 ? pathLengthKm(path) : 0;

  useEffect(() => {
    if (!map) return;
    const layers: L.Layer[] = [];
    const pins = [L.marker(toLL(pickup), { icon: pinIcon("#1F1B4D", "A") }).addTo(map), L.marker(toLL(drop), { icon: pinIcon("#F59E0B", "B") }).addTo(map)];
    layers.push(...pins);
    if (path.length > 1) {
      const line = routeLine(map, path);
      layers.push(line);
      map.fitBounds(line.getBounds(), { padding: [30, 30] });
    }
    marker.current = L.marker(toLL(path[0] ?? pickup), { icon: meIcon(), zIndexOffset: 1000 }).addTo(map);
    return () => { cancelAnimationFrame(raf.current); layers.forEach((l) => l.remove()); marker.current?.remove(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map]);

  function play() {
    if (!marker.current || total === 0) return;
    cancelAnimationFrame(raf.current);
    setPlaying(true);
    const t0 = performance.now(), dur = 8000;
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / dur);
      marker.current!.setLatLng(toLL(pointAlong(path, k * total).pos));
      setPct(Math.round(k * 100));
      if (k < 1) raf.current = requestAnimationFrame(step); else setPlaying(false);
    };
    raf.current = requestAnimationFrame(step);
  }
  function stop() { cancelAnimationFrame(raf.current); setPlaying(false); }

  return (
    <div className="space-y-2">
      <div ref={ref} className="h-56 w-full overflow-hidden rounded-2xl border border-line" />
      <div className="flex items-center gap-2">
        <Button variant="secondary" size="sm" icon={playing ? Pause : Play} onClick={playing ? stop : play} disabled={total === 0}>{playing ? "Pause" : pct > 0 && pct < 100 ? "Resume" : "Replay trip"}</Button>
        <div className="h-1.5 flex-1 overflow-hidden rounded bg-sand dark:bg-surface-2"><div className="h-full bg-saffron" style={{ width: `${pct}%` }} /></div>
        <span className="text-xs text-muted">{total > 0 ? `${total.toFixed(1)} km` : "no path"}</span>
      </div>
    </div>
  );
}
