import { useState } from "react";
import { Link2, MessageCircle, Siren } from "lucide-react";
import type { RideDto, Role } from "@raaha/shared";
import { ApiError, safetyApi } from "../lib/api";
import type { ChatApi } from "../lib/useChat";
import { ChatSheet } from "./ChatSheet";
import { Button, Modal, Sheet, inputCls, useToast } from "./ui";

/** SOS flow shared by the inline button (driver) and the floating button (rider). */
export function useSos(ride: RideDto) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try {
      const pos = ride.driverPosition;
      const r = await safetyApi.sos(ride.id, pos ? { lat: pos.lat, lng: pos.lng } : {});
      toast(r.sos.notified.length ? `Alert sent. ${r.sos.notified.join(", ")} notified.` : "Alert sent to the RAAHA safety team.", "success");
      setAsk(false);
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't send the alert — call local emergency services if in danger", "error"); }
    finally { setBusy(false); }
  }
  const dialog = (
    <Modal open={ask} onClose={() => setAsk(false)} title="Send an emergency alert?"
      footer={<><Button variant="ghost" onClick={() => setAsk(false)}>Not now</Button><Button variant="danger" loading={busy} onClick={send}>Send SOS</Button></>}>
      This alerts the RAAHA safety team and your trusted contacts with your live location. Use it if you feel unsafe.
    </Modal>
  );
  return { open: () => setAsk(true), busy, dialog };
}

/** Round floating SOS button for the rider's map. */
export function SosFab({ ride }: { ride: RideDto }) {
  const sos = useSos(ride);
  return (
    <>
      <button onClick={sos.open} aria-label="Emergency SOS" className="grid h-14 w-14 place-items-center rounded-full bg-terracotta text-white shadow-float ring-4 ring-white/70 transition active:scale-95 dark:ring-black/30"><Siren className="h-6 w-6" aria-hidden /></button>
      {sos.dialog}
    </>
  );
}

/** Share-trip and chat for an active ride (and SOS inline when `sos` is set, as on the driver app). Share is rider-only. */
export function SafetyBar({ ride, role, chat, sos: showSos = role === "driver" }: { ride: RideDto; role: Role; chat: ChatApi; sos?: boolean }) {
  const toast = useToast();
  const sos = useSos(ride);
  const [chatOpen, setChatOpen] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const other = role === "driver" ? ride.riderName ?? "rider" : ride.driver?.name ?? "driver";

  async function share() {
    setBusy(true);
    try {
      const { token } = await safetyApi.share(ride.id);
      const url = `${window.location.origin}/track/${token}`;
      setShareUrl(url);
      try { if (navigator.share) await navigator.share({ title: "Follow my RAAHA ride", url }); } catch { /* user dismissed the share sheet */ }
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't create a link", "error"); }
    finally { setBusy(false); }
  }
  async function copy() {
    if (!shareUrl) return;
    try { await navigator.clipboard.writeText(shareUrl); toast("Link copied", "success"); } catch { toast("Copy it manually from the box", "info"); }
  }
  async function stop() {
    try { await safetyApi.unshare(ride.id); setShareUrl(null); toast("Sharing stopped", "info"); } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't stop sharing", "error"); }
  }

  return (
    <div className="space-y-2">
      <div className={`grid gap-2 ${showSos ? "grid-cols-3" : "grid-cols-2"}`}>
        {showSos && <Button variant="danger" className="px-2" loading={sos.busy} onClick={sos.open} icon={Siren} aria-label="Emergency SOS">SOS</Button>}
        {role === "passenger" ? <Button variant="secondary" className="px-2" disabled={busy} onClick={share} icon={Link2}>Share trip</Button> : !showSos ? null : <span />}
        <Button variant="secondary" className="relative px-2" onClick={() => setChatOpen(true)} icon={MessageCircle}>
          Chat{chat.unread > 0 && <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-terracotta px-1 text-[11px] text-white" aria-label={`${chat.unread} unread`}>{chat.unread}</span>}
        </Button>
      </div>
      {showSos && sos.dialog}
      <ChatSheet open={chatOpen} onClose={() => setChatOpen(false)} chat={chat} role={role} otherName={other.split(" ")[0] ?? other} />
      <Sheet open={!!shareUrl} onClose={() => setShareUrl(null)} title="Share your trip">
        <div className="space-y-3 text-sm">
          <p>Anyone with this link can follow your ride live until it ends. They can't see your phone number or OTP.</p>
          <input readOnly value={shareUrl ?? ""} onFocus={(e) => e.currentTarget.select()} aria-label="Tracking link" className={`${inputCls} text-xs`} />
          <div className="grid grid-cols-2 gap-2"><Button onClick={copy}>Copy link</Button><Button variant="secondary" onClick={stop}>Stop sharing</Button></div>
        </div>
      </Sheet>
    </div>
  );
}
