import { useEffect, useRef, useState } from "react";
import { Send } from "lucide-react";
import type { Role } from "@raaha/shared";
import type { ChatApi } from "../lib/useChat";
import { Button, Chip, Sheet, cx, inputCls, useToast } from "./ui";

const QUICK: Record<"passenger" | "driver", string[]> = {
  passenger: ["I'm at the pickup point", "I'll be there in 2 minutes", "Please wait for me", "Thanks!"],
  driver: ["I've arrived", "I'm on my way", "Running a few minutes late", "Where exactly are you?"],
};

export function ChatSheet({ open, onClose, chat, role, otherName }: { open: boolean; onClose: () => void; chat: ChatApi; role: Role; otherName: string }) {
  const toast = useToast();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { chat.setOpen(open); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [chat.messages.length, open]);

  async function send(body: string) {
    if (!body.trim()) return;
    setBusy(true);
    const err = await chat.send(body.trim());
    setBusy(false);
    if (err) toast(err, "error"); else setText("");
  }
  const r = role === "driver" ? "driver" : "passenger";
  return (
    <Sheet open={open} onClose={onClose} title={`Chat with ${otherName}`}>
      <div className="space-y-3">
        <div className="h-56 space-y-2 overflow-y-auto rounded-2xl bg-sand/50 p-3 dark:bg-bg" role="log" aria-live="polite">
          {chat.messages.length === 0 && <p className="pt-16 text-center text-sm text-muted">No messages yet. Phone numbers stay private — messages are masked.</p>}
          {chat.messages.map((m) => {
            const mine = m.fromId === chat.me;
            return <div key={m.id} className={cx("flex", mine ? "justify-end" : "justify-start")}><span className={cx("max-w-[80%] rounded-2xl px-3.5 py-2 text-sm", mine ? "rounded-br-md bg-saffron text-indigo-deep" : "rounded-bl-md bg-surface shadow-soft")}>{m.body}</span></div>;
          })}
          <div ref={end} />
        </div>
        <div className="flex flex-wrap gap-1.5">{QUICK[r].map((q) => <Chip key={q} onClick={() => void send(q)}>{q}</Chip>)}</div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void send(text); }}>
          <input aria-label="Message" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} placeholder="Type a message…" className={inputCls} />
          <Button type="submit" loading={busy} icon={Send} aria-label="Send" />
        </form>
      </div>
    </Sheet>
  );
}
