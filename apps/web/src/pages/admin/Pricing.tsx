import { useEffect, useState } from "react";
import { MAX_SURGE, VEHICLES, VEHICLE_TYPES, computeFare, type PricingConfig, type RateOverride, type VehicleType } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { Button, Card, Chip, SegmentedControl, Toggle, inputCls, useToast } from "../../components/ui";
import { fmtINR } from "../../lib/format";
import { RIDE_NAME, RIDE_ORDER, VehicleIcon } from "../../lib/vehicles";
import { ApiError, adminApi } from "../../lib/api";

type Mode = "off" | "auto" | "manual";
const RATE_FIELDS: { key: keyof RateOverride; label: string; step: number }[] = [
  { key: "base", label: "Base ₹", step: 1 }, { key: "perKm", label: "Per km ₹", step: 0.5 }, { key: "perMin", label: "Per min ₹", step: 0.1 }, { key: "minFare", label: "Minimum ₹", step: 5 },
];
const field = `${inputCls} !min-h-10 !rounded-xl !px-3 !text-sm`;

export default function Pricing() {
  const toast = useToast();
  const [mode, setMode] = useState<Mode>("off");
  const [manual, setManual] = useState(1.5);
  const [cap, setCap] = useState(MAX_SURGE);
  const [rates, setRates] = useState<Partial<Record<VehicleType, Record<string, string>>>>({});
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");

  useEffect(() => {
    adminApi.pricing().then(({ config: c }) => {
      setMode(c.manualSurge != null ? "manual" : c.autoSurge ? "auto" : "off");
      setManual(c.manualSurge ?? 1.5); setCap(c.maxSurge);
      const r: typeof rates = {};
      for (const vt of VEHICLE_TYPES) if (c.rates[vt]) r[vt] = Object.fromEntries(Object.entries(c.rates[vt]!).map(([k, v]) => [k, String(v)]));
      setRates(r);
    }).catch(() => {});
  }, []);

  const build = (): PricingConfig => {
    const out: PricingConfig["rates"] = {};
    for (const vt of VEHICLE_TYPES) {
      const o: RateOverride = {};
      for (const f of RATE_FIELDS) { const raw = rates[vt]?.[f.key]; if (raw !== undefined && raw !== "" && Number.isFinite(Number(raw))) o[f.key] = Number(raw); }
      if (Object.keys(o).length) out[vt] = o;
    }
    return { autoSurge: mode === "auto", manualSurge: mode === "manual" ? manual : null, maxSurge: cap, rates: out };
  };

  async function save() {
    setBusy(true);
    try { const r = await adminApi.savePricing(build()); setSaved(r.surge); toast("Pricing saved — new quotes use it immediately", "success"); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't save", "error"); }
    finally { setBusy(false); }
  }
  const cfg = build();
  const preview = (vt: VehicleType) => computeFare(vt, 6, 18, { surge: mode === "manual" ? manual : 1, rates: cfg.rates[vt], maxSurge: cap }).total;

  return (
    <AppShell title="Pricing & surge">
      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card className="space-y-4 self-start">
          <div>
            <h3 className="font-extrabold">Surge</h3>
            <p className="text-xs text-muted">Applies to new quotes and bookings. Rides already booked keep their price.</p>
          </div>
          <div className="space-y-2" role="radiogroup" aria-label="Surge mode">
            {([["off", "Off", "Everyone pays the base fare"], ["auto", "Automatic", "Rises when waiting requests outnumber idle drivers in a ~2 km zone, smoothed so it doesn't flicker"], ["manual", "Manual", "One multiplier for the whole city, e.g. for a known event"]] as const).map(([m, t, d]) => (
              <label key={m} className={`flex cursor-pointer gap-2 rounded-xl border-2 p-3 ${mode === m ? "border-saffron bg-brand-50 dark:bg-saffron/10" : "border-line"}`}>
                <input type="radio" name="mode" className="mt-1" checked={mode === m} onChange={() => setMode(m)} />
                <span><span className="block font-semibold">{t}</span><span className="block text-xs text-muted">{d}</span></span>
              </label>
            ))}
          </div>
          {mode === "manual" && (
            <label className="block text-sm">Multiplier <b>{manual.toFixed(1)}×</b>
              <input type="range" min={1} max={cap} step={0.1} value={Math.min(manual, cap)} onChange={(e) => setManual(Number(e.target.value))} className="w-full" aria-label="Manual surge multiplier" />
            </label>
          )}
          <label className="block text-sm">Surge cap <b>{cap.toFixed(1)}×</b>
            <input type="range" min={1} max={5} step={0.1} value={cap} onChange={(e) => setCap(Number(e.target.value))} className="w-full" aria-label="Maximum surge" />
          </label>
          <Button className="w-full" loading={busy} onClick={save}>Save pricing</Button>
          {saved && <p className="text-xs text-peacock">Saved · surge is now <b>{saved}</b></p>}
        </Card>

        <Card className="space-y-3">
          <div>
            <h3 className="font-extrabold">Fare rates</h3>
            <p className="text-xs text-muted">Leave a box empty to keep the default (shown in grey). Preview is a 6 km, 18 min trip with the current surge.</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="text-xs uppercase text-muted"><tr><th className="py-1 pr-2">Vehicle</th>{RATE_FIELDS.map((f) => <th key={f.key} className="pr-2">{f.label}</th>)}<th className="text-right">Preview</th></tr></thead>
              <tbody>
                {RIDE_ORDER.map((vt) => (
                  <tr key={vt} className="border-t border-line">
                    <td className="py-2 pr-2 font-semibold"><span className="flex items-center gap-2"><VehicleIcon type={vt} className="h-4 w-4" />{RIDE_NAME[vt]}</span></td>
                    {RATE_FIELDS.map((f) => (
                      <td key={f.key} className="pr-2">
                        <input className={field} inputMode="decimal" aria-label={`${RIDE_NAME[vt]} ${f.label}`} placeholder={String(VEHICLES[vt][f.key])} value={rates[vt]?.[f.key] ?? ""}
                          onChange={(e) => setRates((r) => ({ ...r, [vt]: { ...r[vt], [f.key]: e.target.value } }))} />
                      </td>
                    ))}
                    <td className="text-right font-extrabold tabular-nums">{fmtINR(preview(vt))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button variant="ghost" onClick={() => setRates({})}>Clear all overrides</Button>
        </Card>
      </div>
    </AppShell>
  );
}
