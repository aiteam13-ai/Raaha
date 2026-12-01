import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search, Star } from "lucide-react";
import { geoApi, type Place } from "../lib/api";
import { inputCls } from "./ui";

/** Debounced Nominatim autocomplete (via our cached proxy). Stale requests are aborted. */
export function PlaceInput({ label, value, onSelect, near, saved, tone = "drop" }: {
  label: string; value: Place | null; onSelect: (p: Place) => void; near?: { lat: number; lng: number }; saved: Place[]; tone?: "pickup" | "drop";
}) {
  const [text, setText] = useState(value?.label ?? "");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const skip = useRef(false);

  useEffect(() => { skip.current = true; setText(value?.label ?? ""); }, [value]);

  useEffect(() => {
    if (skip.current) { skip.current = false; return; }
    if (text.trim().length < 3) { setResults([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      try { setResults((await geoApi.search(text.trim(), near, ctl.signal)).places); setOpen(true); }
      catch { /* aborted or offline */ } finally { setLoading(false); }
    }, 400);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [text, near]);

  const pick = (p: Place) => { skip.current = true; setText(p.label); setOpen(false); onSelect(p); };
  const Lead = tone === "pickup" ? MapPin : Search;

  return (
    <div className="relative">
      <Lead className={`pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 ${tone === "pickup" ? "text-indigo-deep dark:text-ink" : "text-saffron"}`} aria-hidden />
      <input className={`${inputCls} pl-11 pr-10`} aria-label={label} placeholder={label} value={text} autoComplete="off"
        onChange={(e) => setText(e.target.value)} onFocus={() => setOpen(true)} />
      {loading && <Loader2 className="absolute right-4 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted" aria-hidden />}
      {open && (results.length > 0 || saved.length > 0) && (
        <ul className="mt-1.5 max-h-56 w-full overflow-auto rounded-2xl border border-line bg-surface shadow-soft">
          {text.trim().length < 3 && saved.map((p) => (
            <li key={p.label}><button className="flex min-h-12 w-full items-center gap-2 px-4 text-left text-sm hover:bg-sand/60 dark:hover:bg-surface-2" onClick={() => pick(p)}><Star className="h-4 w-4 text-saffron" aria-hidden />{p.label}</button></li>
          ))}
          {results.map((p) => (
            <li key={`${p.lat},${p.lng}`}><button className="flex min-h-12 w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-sand/60 dark:hover:bg-surface-2" onClick={() => pick(p)}><MapPin className="h-4 w-4 shrink-0 text-muted" aria-hidden /><span className="line-clamp-2">{p.label}</span></button></li>
          ))}
        </ul>
      )}
    </div>
  );
}
