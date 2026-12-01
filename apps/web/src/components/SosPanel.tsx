import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Siren } from "lucide-react";
import { SAFETY_EVENTS, type SosDto } from "@raaha/shared";
import { safetyApi } from "../lib/api";
import { beep, notify } from "../lib/notify";
import { getSocket } from "../lib/socket";
import { Button, Card, Chip, EmptyState, useToast, cx } from "./ui";
import { useAuth } from "../store/auth";

export function SosPanel() {
  const toast = useToast();
  const connected = useAuth((s) => s.socketConnected);
  const [list, setList] = useState<SosDto[]>([]);
  useEffect(() => { safetyApi.adminSos().then((r) => setList(r.sos)).catch(() => {}); }, [connected]);
  useEffect(() => {
    const s = getSocket();
    if (!s) return;
    const raised = (x: SosDto) => {
      setList((cur) => [x, ...cur.filter((c) => c.id !== x.id)]);
      beep(); toast(`SOS from ${x.raisedBy.name} (${x.raisedBy.role})`, "error"); notify("SOS alert", `${x.raisedBy.name} · ${x.trip.pickup ?? "ride in progress"}`);
    };
    const resolved = (x: SosDto) => setList((cur) => cur.map((c) => (c.id === x.id ? x : c)));
    s.on(SAFETY_EVENTS.sos, raised); s.on(SAFETY_EVENTS.sosResolved, resolved);
    return () => { s.off(SAFETY_EVENTS.sos, raised); s.off(SAFETY_EVENTS.sosResolved, resolved); };
  }, [connected, toast]);
  const open = list.filter((x) => x.status === "open");
  return (
    <Card className={open.length ? "border-2 !border-terracotta" : ""}>
      <h3 className="mb-3 flex items-center gap-2 font-extrabold"><Siren className="h-5 w-5 text-terracotta" aria-hidden />Safety alerts {open.length > 0 && <Chip tone="alert">{open.length} open</Chip>}</h3>
      {list.length === 0 ? <EmptyState icon={CheckCircle2} title="All clear" text="SOS alerts appear here instantly, with a sound." className="py-6" /> : (
        <ul className="space-y-2">
          {list.slice(0, 10).map((x) => (
            <li key={x.id} className={cx("rounded-2xl p-3 text-sm", x.status === "open" ? "bg-red-50 dark:bg-red-900/30" : "bg-sand/50 dark:bg-surface-2")} role={x.status === "open" ? "alert" : undefined}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-bold">{x.raisedBy.name} <span className="font-normal text-muted">({x.raisedBy.role}) · {new Date(x.createdAt).toLocaleTimeString("en-IN")}</span></p>
                  <p className="text-xs text-muted">{x.trip.pickup ?? "—"} → {x.trip.drop ?? "—"}</p>
                  <p className="text-xs text-muted">Driver: {x.trip.driver ?? "—"} {x.trip.plate ? `(${x.trip.plate})` : ""} · Rider: {x.trip.rider ?? "—"} · {x.trip.status.replace(/_/g, " ")}</p>
                  {x.note && <p className="text-xs italic">“{x.note}”</p>}
                  {x.notified.length > 0 && <p className="text-xs text-muted">Contacts alerted: {x.notified.join(", ")}</p>}
                  {x.lat != null && x.lng != null && <a className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-deep underline dark:text-saffron" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${x.lat}&mlon=${x.lng}#map=16/${x.lat}/${x.lng}`}>Last known location<ExternalLink className="h-3 w-3" aria-hidden /></a>}
                </div>
                {x.status === "open" ? <Button variant="secondary" size="sm" onClick={() => safetyApi.resolveSos(x.id).catch(() => toast("Couldn't resolve", "error"))}>Resolve</Button> : <Chip tone="success" icon={CheckCircle2}>resolved</Chip>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
