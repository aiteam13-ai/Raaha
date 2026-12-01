import { useCallback, useEffect, useState } from "react";
import { PartyPopper, UserX } from "lucide-react";
import { type PendingDriverDto } from "@raaha/shared";
import { AppShell } from "../../components/Shell";
import { Avatar, Button, Card, Chip, EmptyState, Input, Tabs, useToast } from "../../components/ui";
import { ApiError, adminApi } from "../../lib/api";
import { fmtDate, fmtTime } from "../../lib/format";
import { RIDE_NAME, VehicleIcon } from "../../lib/vehicles";

const TABS = ["pending", "approved", "rejected"] as const;

export default function Approvals() {
  const toast = useToast();
  const [tab, setTab] = useState<(typeof TABS)[number]>("pending");
  const [list, setList] = useState<PendingDriverDto[]>([]);
  const [counts, setCounts] = useState({ pending: 0, approved: 0, rejected: 0 });
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => { adminApi.drivers(tab).then((r) => { setList(r.drivers); setCounts(r.counts); }).catch(() => {}); }, [tab]);
  useEffect(load, [load]);

  async function act(id: string, fn: () => Promise<unknown>, ok: string) {
    setBusy(id);
    try { await fn(); toast(ok, "success"); setRejecting(null); setReason(""); load(); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Something went wrong", "error"); }
    finally { setBusy(null); }
  }

  return (
    <AppShell title="Driver approvals">
      <div className="space-y-3">
        <Tabs value={tab} onChange={setTab} tabs={TABS.map((t) => ({ value: t, label: `${t[0]!.toUpperCase() + t.slice(1)} (${counts[t]})` }))} />
        {list.length === 0 && <EmptyState icon={tab === "pending" ? PartyPopper : UserX} title={tab === "pending" ? "No applications waiting" : `No ${tab} drivers`} text={tab === "pending" ? "New driver sign-ups will show up here for review." : undefined} />}
        <ul className="grid gap-3 lg:grid-cols-2">
          {list.map((d) => (
            <li key={d.id}>
              <Card className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={d.name} size={48} />
                    <div>
                      <p className="font-extrabold">{d.name}</p>
                      <p className="flex items-center gap-1.5 text-sm text-muted"><VehicleIcon type={d.vehicleType} className="h-4 w-4" />{RIDE_NAME[d.vehicleType]} · <b className="text-ink">{d.plate}</b></p>
                      <p className="text-xs text-muted">{d.phone ?? d.email} · applied {fmtDate(d.createdAt)}, {fmtTime(d.createdAt)}</p>
                      {d.rejectReason && <Chip tone="alert" className="mt-1">Declined: {d.rejectReason}</Chip>}
                    </div>
                  </div>
                  {d.approvalStatus !== "approved" && rejecting !== d.id && (
                    <div className="flex gap-2">
                      <Button size="sm" loading={busy === d.id} onClick={() => act(d.id, () => adminApi.approve(d.id), `${d.name} approved`)}>Approve</Button>
                      {d.approvalStatus === "pending" && <Button size="sm" variant="outline" onClick={() => setRejecting(d.id)}>Reject…</Button>}
                    </div>
                  )}
                </div>
                {rejecting === d.id && (
                  <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act(d.id, () => adminApi.reject(d.id, reason.trim()), `${d.name} declined`); }}>
                    <Input className="min-w-48 flex-1" autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason shown to the driver" aria-label="Rejection reason" maxLength={200} />
                    <Button type="submit" variant="danger" loading={busy === d.id} disabled={reason.trim().length < 3}>Decline</Button>
                    <Button type="button" variant="ghost" onClick={() => { setRejecting(null); setReason(""); }}>Cancel</Button>
                  </form>
                )}
              </Card>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted">Simulated drivers are auto-approved and don't appear here.</p>
      </div>
    </AppShell>
  );
}
