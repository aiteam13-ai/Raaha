import { useCallback, useEffect, useState } from "react";
import type { DisputeDto } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { SosPanel } from "../../components/SosPanel";
import { Flag } from "lucide-react";
import { Button, Card, Chip, EmptyState, Input, useToast } from "../../components/ui";
import { fmtINR } from "../../lib/format";
import { ApiError, adminApi } from "../../lib/api";
import { getSocket } from "../../lib/socket";
import { useAuth } from "../../store/auth";

function Disputes() {
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const [list, setList] = useState<DisputeDto[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { adminApi.disputes().then((r) => setList(r.disputes)).catch(() => {}); }, []);
  useEffect(load, [load, connected]);
  useEffect(() => {
    const s = getSocket(); if (!s) return;
    const on = () => load();
    s.on("dispute:new", on); s.on("dispute:resolved", on);
    return () => { s.off("dispute:new", on); s.off("dispute:resolved", on); };
  }, [connected, load]);

  async function resolve(d: DisputeDto, action: "refund" | "dismiss") {
    setBusy(true);
    try {
      await adminApi.resolveDispute(d.id, { action, ...(action === "refund" && amount ? { amount: Number(amount) } : {}), note: note.trim() || undefined });
      toast(action === "refund" ? "Refund issued to the rider's wallet" : "Dispute dismissed", "success"); setOpen(null); setAmount(""); setNote(""); load();
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't resolve", "error"); }
    finally { setBusy(false); }
  }
  const openCount = list.filter((d) => d.status === "open").length;

  return (
    <Card>
      <h3 className="mb-3 flex items-center gap-2 font-extrabold"><Flag className="h-5 w-5 text-saffron" aria-hidden />Disputes {openCount > 0 && <Chip tone="warn">{openCount} open</Chip>}</h3>
      {list.length === 0 ? <EmptyState icon={Flag} title="No disputes" text="Riders and drivers can report a trip from their trip history." className="py-6" /> : (
        <ul className="space-y-2">
          {list.map((d) => (
            <li key={d.id} className="rounded-2xl bg-sand/50 p-3 text-sm dark:bg-surface-2">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="font-bold">{d.raisedBy.name} <span className="font-normal text-muted">({d.raisedBy.role}) · {d.category} · {new Date(d.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</span></p>
                  <p className="text-xs text-muted">{d.trip.pickup ?? "—"} → {d.trip.drop ?? "—"}{d.trip.fare != null ? ` · ${fmtINR(d.trip.fare)}` : ""}</p>
                  <p className="mt-1">“{d.message}”</p>
                  {d.status !== "open" && <p className="mt-1 text-xs text-muted">{d.status}{d.refund ? ` · refunded ${fmtINR(d.refund)}` : ""}{d.resolution ? ` · ${d.resolution}` : ""}</p>}
                </div>
                {d.status === "open" && open !== d.id && <Button variant="secondary" size="sm" onClick={() => { setOpen(d.id); setAmount(d.trip.fare != null ? String(d.trip.fare) : ""); }}>Review</Button>}
              </div>
              {open === d.id && (
                <div className="mt-3 grid gap-2 sm:grid-cols-[120px_1fr_auto_auto]">
                  <Input inputMode="decimal" aria-label="Refund amount" placeholder="Refund ₹" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={d.raisedBy.role !== "passenger"} />
                  <Input aria-label="Resolution note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
                  <Button loading={busy} disabled={d.raisedBy.role !== "passenger"} onClick={() => resolve(d, "refund")}>Refund</Button>
                  <Button variant="secondary" disabled={busy} onClick={() => resolve(d, "dismiss")}>Dismiss</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Safety() {
  return (
    <AppShell title="Safety & disputes">
      <div className="space-y-4"><SosPanel /><Disputes /></div>
    </AppShell>
  );
}
