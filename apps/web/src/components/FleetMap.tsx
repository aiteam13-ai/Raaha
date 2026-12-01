import L from "leaflet";
import { useEffect, useRef } from "react";
import { FLEET_EVENTS, FLEET_STATES, VEHICLE_TYPES, type FleetBatch, type FleetState, type ForecastView } from "@raaha/shared";
import { Flame, Layers } from "lucide-react";
import { DEFAULT_CENTER, useLeafletMap } from "../lib/map";
import { fmtNum } from "../lib/format";
import { getSocket } from "../lib/socket";
import { useAuth } from "../store/auth";

export const STATE_COLOR: Record<FleetState, string> = { idle: "#0F766E", offered: "#F59E0B", pickup: "#4338CA", trip: "#C2512E", reposition: "#8B7BD8" };
const STATE_LABEL: Record<FleetState, string> = { idle: "Idle", offered: "Offered", pickup: "To pickup", trip: "On trip", reposition: "Pre-positioning" };

/**
 * Live fleet map. Individual drivers are canvas circles (cheap at hundreds of markers); when zoomed out
 * over many drivers the server sends clusters, drawn as count bubbles. The map tells the server which
 * area it is looking at, so only that area is streamed.
 */
export function FleetMap({ batch, forecast, className = "h-[60dvh] min-h-96", showForecast, onShowForecast }: { batch: FleetBatch | null; forecast?: ForecastView | null; className?: string; showForecast?: boolean; onShowForecast?: (v: boolean) => void }) {
  const connected = useAuth((s) => s.socketConnected);
  const { ref, map } = useLeafletMap(DEFAULT_CENTER, 12);
  const renderer = useRef<L.Canvas | null>(null);
  const dots = useRef(new Map<string, L.CircleMarker>());
  const clusterLayer = useRef<L.LayerGroup | null>(null);
  const forecastLayer = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!map) return;
    renderer.current = L.canvas({ padding: 0.4 });
    forecastLayer.current = L.layerGroup().addTo(map);   // drawn first so drivers sit on top
    clusterLayer.current = L.layerGroup().addTo(map);
    let t: ReturnType<typeof setTimeout>;
    const send = () => {
      const b = map.getBounds().pad(0.1);
      getSocket()?.emit(FLEET_EVENTS.viewport, { minLat: b.getSouth(), maxLat: b.getNorth(), minLng: b.getWest(), maxLng: b.getEast(), zoom: Math.round(map.getZoom()) });
    };
    const debounced = () => { clearTimeout(t); t = setTimeout(send, 250); };
    map.on("moveend", debounced); send();
    return () => { clearTimeout(t); map.off("moveend", debounced); clusterLayer.current?.remove(); dots.current.forEach((d) => d.remove()); dots.current.clear(); };
  }, [map, connected]);

  useEffect(() => {
    if (!map || !batch || !renderer.current) return;
    const seen = new Set<string>();
    for (const [id, lat, lng, , st] of batch.drivers) {
      seen.add(id);
      const color = STATE_COLOR[FLEET_STATES[st] ?? "idle"];
      const cur = dots.current.get(id);
      if (cur) { cur.setLatLng([lat, lng]); if (cur.options.color !== color) cur.setStyle({ color, fillColor: color }); }
      else dots.current.set(id, L.circleMarker([lat, lng], { renderer: renderer.current, radius: 5, weight: 1, color, fillColor: color, fillOpacity: 0.85 }).addTo(map));
    }
    for (const [id, m] of dots.current) if (!seen.has(id)) { m.remove(); dots.current.delete(id); }

    const layer = clusterLayer.current!;
    layer.clearLayers();
    for (const c of batch.clusters ?? []) {
      const top = (Object.entries(c.by) as [FleetState, number][]).sort((a, b) => b[1] - a[1])[0]![0];
      const size = Math.min(54, 22 + Math.sqrt(c.n) * 4);
      L.marker([c.lat, c.lng], {
        icon: L.divIcon({ className: "", iconSize: [size, size], iconAnchor: [size / 2, size / 2],
          html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${STATE_COLOR[top]}cc;border:2px solid #fff;color:#fff;font:700 12px var(--font-sans);display:grid;place-items:center;box-shadow:0 1px 4px #0006">${c.n}</div>` }),
        title: `${c.n} drivers — ` + (Object.entries(c.by) as [FleetState, number][]).filter(([, n]) => n).map(([k, n]) => `${n} ${STATE_LABEL[k].toLowerCase()}`).join(", "),
        keyboard: false,
      }).on("click", () => map.setView([c.lat, c.lng], Math.min(map.getZoom() + 2, 17))).addTo(layer);
    }
  }, [map, batch]);

  // Demand forecast heatmap: red = forecast demand exceeds idle drivers there; green outline = well covered.
  useEffect(() => {
    const layer = forecastLayer.current;
    if (!map || !layer || !renderer.current) return;
    layer.clearLayers();
    if (!forecast?.zones.length) return;
    for (const z of forecast.zones) {
      const short = z.gap > 0;
      const strength = Math.min(1, Math.abs(z.gap) / 3);
      L.rectangle([[z.bounds.minLat, z.bounds.minLng], [z.bounds.maxLat, z.bounds.maxLng]], {
        renderer: renderer.current, interactive: true, weight: short ? 0 : 1, color: "#0F766E", fillColor: short ? "#C2512E" : "#0F766E", fillOpacity: short ? 0.12 + 0.45 * strength : 0.06,
      }).bindTooltip(`Forecast ${z.predicted.toFixed(1)} rides in ${forecast.horizonMin} min · ${z.supply} idle driver${z.supply === 1 ? "" : "s"} · confidence ${Math.round(z.confidence * 100)}%`, { sticky: true }).addTo(layer);
    }
  }, [map, forecast]);

  return (
    <div className="relative">
      <div ref={ref} className={`w-full overflow-hidden rounded-[1.25rem] border border-line shadow-soft ${className}`} />
      <div className="absolute bottom-3 left-3 z-[500] max-w-[calc(100%-1.5rem)] rounded-2xl bg-surface/95 px-3 py-2 text-xs shadow-soft backdrop-blur" aria-label="Map legend">
        <div className="flex items-center gap-3">
          <span className="text-sm font-extrabold tabular-nums">{batch ? fmtNum(batch.total) : "…"}<span className="ml-1 text-xs font-semibold text-muted">in view{batch?.clusters ? " · clustered" : ""}</span></span>
          {onShowForecast && <button type="button" aria-pressed={!!showForecast} onClick={() => onShowForecast(!showForecast)} className={`flex min-h-8 items-center gap-1 rounded-full px-2.5 font-semibold ${showForecast ? "bg-saffron text-indigo-deep" : "bg-sand text-indigo-deep dark:bg-surface-2 dark:text-ink"}`}><Flame className="h-3.5 w-3.5" aria-hidden />Demand heatmap</button>}
        </div>
        <details className="group mt-1">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-muted"><Layers className="h-3 w-3" aria-hidden />Legend</summary>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">
            {FLEET_STATES.map((s) => <span key={s} className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-full" style={{ background: STATE_COLOR[s] }} />{STATE_LABEL[s]}</span>)}
            {forecast?.zones.length ? <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-terracotta/60" />Forecast shortfall</span> : null}
          </div>
        </details>
      </div>
    </div>
  );
}
export { VEHICLE_TYPES };
