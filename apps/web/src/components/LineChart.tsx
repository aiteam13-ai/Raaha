export interface Series { label: string; color: string; values: (number | null)[]; dashed?: boolean }

/**
 * Small, dependency-free multi-line chart. Lines share a y-axis and x positions (one point per bucket).
 * Includes a text summary for screen readers.
 */
export function LineChart({ title, unit = "", series, height = 150, xLabels }: { title: string; unit?: string; series: Series[]; height?: number; xLabels?: [string, string] }) {
  const w = 320, padL = 34, padR = 8, padT = 8, padB = 18, h = height;
  const all = series.flatMap((s) => s.values.filter((v): v is number => v != null));
  const n = Math.max(0, ...series.map((s) => s.values.length));
  if (all.length < 2 || n < 2) return (
    <figure className="space-y-1"><figcaption className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</figcaption>
      <div className="grid place-items-center rounded-lg bg-sand/50 text-xs text-muted dark:bg-surface-2" style={{ height }}>waiting for data…</div></figure>
  );
  const lo = Math.min(0, ...all), hi = Math.max(...all), span = hi - lo || 1;
  const x = (i: number) => padL + (i / (n - 1)) * (w - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / span) * (h - padT - padB);
  const path = (vals: (number | null)[]) => { let d = "", pen = false; vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `; pen = true; }); return d; };
  const ticks = [lo, lo + span / 2, hi];
  const last = (s: Series) => { for (let i = s.values.length - 1; i >= 0; i--) if (s.values[i] != null) return s.values[i]!; return null; };
  return (
    <figure className="space-y-1">
      <figcaption className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</figcaption>
      <svg viewBox={`0 0 ${w} ${h}`} className="w-full" role="img" aria-label={`${title}. ${series.map((s) => `${s.label}: ${last(s)?.toFixed(1) ?? "no data"}${unit}`).join("; ")}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={w - padR} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity="0.12" />
            <text x={padL - 4} y={y(t) + 3} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity="0.55">{t.toFixed(t >= 10 ? 0 : 1)}</text>
          </g>
        ))}
        {series.map((s) => <path key={s.label} d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dashed ? "5 4" : undefined} />)}
        {xLabels && <><text x={padL} y={h - 4} fontSize="9" fill="currentColor" fillOpacity="0.55">{xLabels[0]}</text><text x={w - padR} y={h - 4} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity="0.55">{xLabels[1]}</text></>}
      </svg>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
        {series.map((s) => <span key={s.label} className="flex items-center gap-1"><span className="inline-block h-0.5 w-4" style={{ background: s.color, borderTop: s.dashed ? `2px dashed ${s.color}` : undefined, height: s.dashed ? 0 : 2 }} />{s.label} <b>{last(s)?.toFixed(1) ?? "—"}{unit}</b></span>)}
      </div>
    </figure>
  );
}
