import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_EVENTS, type ChatMsg } from "@raaha/shared";
import { safetyApi } from "./api";
import { notify } from "./notify";
import { getSocket } from "./socket";
import { useAuth } from "../store/auth";

/** In-ride chat for the current ride: history, live messages, unread count, send with server ack. */
export function useChat(rideId: string | null, enabled: boolean) {
  const me = useAuth((s) => s.user?.id);
  const connected = useAuth((s) => s.socketConnected);
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [unread, setUnread] = useState(0);
  const open = useRef(false);

  useEffect(() => {
    if (!rideId || !enabled) { setMessages([]); setUnread(0); return; }
    safetyApi.chat(rideId).then((r) => setMessages(r.messages)).catch(() => {});
  }, [rideId, enabled, connected]);

  useEffect(() => {
    const s = getSocket();
    if (!s || !rideId || !enabled) return;
    const on = (m: ChatMsg) => {
      if (m.rideId !== rideId) return;
      setMessages((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      if (m.fromId !== me && !open.current) { setUnread((u) => u + 1); notify("New message", m.body); }
    };
    s.on(CHAT_EVENTS.message, on);
    return () => { s.off(CHAT_EVENTS.message, on); };
  }, [rideId, enabled, me, connected]);

  const send = useCallback((body: string) => new Promise<string | null>((resolve) => {
    const s = getSocket();
    if (!s || !rideId) return resolve("Not connected");
    s.timeout(5000).emit(CHAT_EVENTS.send, { rideId, body }, (err: Error | null, res?: { ok?: boolean; error?: string }) => resolve(err ? "No response from server" : res?.error ?? null));
  }), [rideId]);

  const setOpen = useCallback((v: boolean) => { open.current = v; if (v) setUnread(0); }, []);
  return { messages, unread, send, setOpen, me };
}
export type ChatApi = ReturnType<typeof useChat>;
