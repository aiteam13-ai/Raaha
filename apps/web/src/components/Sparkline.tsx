/** Tiny dependency-free line chart. Missing points (null) leave gaps. */
export function Sparkline({ values, color = "#F59E0B", height = 36, label }: { values: (number | null)[]; color?: string; height?: number; label: string }) {
  const pts = values.filter((v): v is number => v != null);
  if (pts.length < 2) return <div className="text-xs text-muted" style={{ height }} aria-label={`${label}: not enough data yet`}>collecting…</div>;
  const w = 120, lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * w;
  const y = (v: number) => height - 3 - ((v - lo) / span) * (height - 6);
  let d = "", pen = false;
  values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `; pen = true; });
  return (
    <svg viewBox={`0 0 ${w} ${height}`} className="w-full" style={{ height }} role="img" aria-label={`${label}: latest ${pts[pts.length - 1]!.toFixed(1)}, range ${lo.toFixed(1)} to ${hi.toFixed(1)}`}>
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
