import { useCallback, useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, CreditCard, ShieldAlert, Smartphone, Trash2, UserPlus, Wallet as WalletIcon } from "lucide-react";
import type { LedgerItem, TrustedContactDto } from "@raaha/shared";
import { AppShell } from "../components/Shell";
import { Avatar, Button, Card, Chip, EmptyState, Input, SegmentedControl, useToast } from "../components/ui";
import { ApiError, safetyApi, walletApi } from "../lib/api";
import { fmtDate, fmtINR, fmtTime } from "../lib/format";
import { useT } from "../lib/i18n";

export const KIND_LABEL: Record<string, string> = {
  wallet_topup: "Wallet top-up", ride_payment: "Ride payment", driver_earning: "Trip earning", platform_fee: "Platform fee",
  cancel_fee: "Cancellation fee", cancel_fee_earning: "Cancellation compensation", tip: "Tip", tip_received: "Tip received",
  guarantee_credit: "Late-pickup credit", refund: "Refund", reposition_bonus: "Positioning bonus",
  pass_purchase: "Commute Pass purchase", pass_refund: "Commute Pass refund", pass_subsidy: "Commute Pass subsidy",
};
export function LedgerList({ entries }: { entries: LedgerItem[] }) {
  if (!entries.length) return <p className="py-3 text-sm text-muted">No transactions yet.</p>;
  return (
    <ul className="divide-y divide-line">
      {entries.map((e) => {
        const out = e.amount < 0;
        return (
          <li key={e.id} className="flex items-center gap-3 py-3 text-sm">
            <span className={`grid h-10 w-10 shrink-0 place-items-center rounded-full ${out ? "bg-sand text-indigo-deep dark:bg-surface-2 dark:text-ink" : "bg-emerald-100 text-peacock dark:bg-emerald-900/40"}`}>{out ? <ArrowUpRight className="h-4 w-4" aria-hidden /> : <ArrowDownLeft className="h-4 w-4" aria-hidden />}</span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-semibold">{KIND_LABEL[e.kind] ?? e.kind}</p>
              <p className="truncate text-xs text-muted">{fmtDate(e.at)}, {fmtTime(e.at)}{e.note ? ` · ${e.note}` : ""}</p>
            </div>
            <span className={`font-bold tabular-nums ${out ? "" : "text-peacock"} ${e.affectsBalance ? "" : "opacity-60"}`}>{fmtINR(e.amount, { decimals: 2, sign: true })}</span>
          </li>
        );
      })}
    </ul>
  );
}

export default function Account() {
  const toast = useToast();
  const t = useT();
  const [balance, setBalance] = useState(0);
  const [entries, setEntries] = useState<LedgerItem[]>([]);
  const [method, setMethod] = useState<"upi" | "card">("upi");
  const [busy, setBusy] = useState<number | null>(null);
  const [contacts, setContacts] = useState<TrustedContactDto[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");

  const load = useCallback(() => {
    walletApi.get().then((w) => { setBalance(w.balance); setEntries(w.entries); }).catch(() => {});
    safetyApi.contacts().then((c) => setContacts(c.contacts)).catch(() => {});
  }, []);
  useEffect(load, [load]);

  async function topup(amount: number) {
    setBusy(amount);
    try { const w = await walletApi.topup(amount, method); setBalance(w.balance); setEntries(w.entries); toast(`${fmtINR(amount)} added`, "success"); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Top-up failed", "error"); } finally { setBusy(null); }
  }
  async function add() {
    try { const { contact } = await safetyApi.addContact(name.trim(), phone.replace(/[\s-]/g, "")); setContacts((c) => [...c, contact]); setName(""); setPhone(""); }
    catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't add contact", "error"); }
  }
  async function remove(id: string) {
    try { await safetyApi.removeContact(id); setContacts((c) => c.filter((x) => x.id !== id)); } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't remove", "error"); }
  }

  return (
    <AppShell title={t("nav.wallet")}>
      <div className="space-y-4">
        <Card tone="gradient" className="space-y-4 p-5">
          <div>
            <p className="flex items-center gap-1.5 text-sm font-semibold text-white/85"><WalletIcon className="h-4 w-4" aria-hidden />{balance < 0 ? "Amount due" : t("wallet.balance")}</p>
            <p className="mt-1 text-4xl font-extrabold tabular-nums">{fmtINR(balance, { decimals: 2 })}</p>
            {balance < 0 && <p className="mt-1 text-xs text-white/85">This is deducted from your next top-up (e.g. a cancellation fee).</p>}
          </div>
          <div>
            <p className="mb-2 text-sm font-semibold text-white/90">{t("wallet.add")}</p>
            <div className="grid grid-cols-4 gap-2">
              {[100, 200, 500, 1000].map((a) => (
                <button key={a} disabled={busy !== null} onClick={() => topup(a)} className="min-h-12 rounded-full bg-white/95 text-sm font-bold text-indigo-deep transition active:scale-95 disabled:opacity-60">{busy === a ? "…" : `+${fmtINR(a)}`}</button>
              ))}
            </div>
          </div>
        </Card>
        <SegmentedControl label="Top-up method" value={method} onChange={setMethod} options={[{ value: "upi", label: "UPI", icon: Smartphone }, { value: "card", label: "Card", icon: CreditCard }]} />
        <p className="-mt-2 text-xs text-muted">Payments are simulated — no real money moves.</p>

        <Card>
          <div className="flex items-start gap-3"><span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-red-100 text-terracotta dark:bg-red-900/40"><ShieldAlert className="h-5 w-5" aria-hidden /></span>
            <div><h3 className="font-extrabold">{t("wallet.contacts")}</h3><p className="text-xs text-muted">If you press SOS during a ride, these people are alerted with a live tracking link. Up to 5.</p></div></div>
          <ul className="mt-3 space-y-2">
            {contacts.map((c) => (
              <li key={c.id} className="flex items-center gap-3 rounded-2xl bg-sand/60 px-3 py-2 dark:bg-surface-2">
                <Avatar name={c.name} size={40} />
                <span className="min-w-0 flex-1 text-sm"><b className="block truncate">{c.name}</b><span className="text-muted">{c.phone}</span></span>
                <button className="grid h-12 w-12 place-items-center rounded-full text-terracotta hover:bg-red-100/70" aria-label={`Remove ${c.name}`} onClick={() => remove(c.id)}><Trash2 className="h-4 w-4" aria-hidden /></button>
              </li>
            ))}
            {contacts.length === 0 && <li><EmptyState icon={UserPlus} title="No contacts yet" text="Add someone you trust. They'll get a live link only if you press SOS." className="py-6" /></li>}
          </ul>
          {contacts.length < 5 && (
            <form className="mt-3 grid gap-2.5" onSubmit={(e) => { e.preventDefault(); void add(); }}>
              <Input placeholder="Name" aria-label="Contact name" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} required />
              <Input placeholder="Phone, e.g. +919812345678" aria-label="Contact phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" required />
              <Button type="submit" variant="secondary" icon={UserPlus}>Add contact</Button>
            </form>
          )}
        </Card>

        <Card>
          <div className="mb-1 flex items-center justify-between"><h3 className="font-extrabold">Transactions</h3><Chip tone="neutral">{entries.length}</Chip></div>
          <LedgerList entries={entries} />
        </Card>
      </div>
    </AppShell>
  );
}
