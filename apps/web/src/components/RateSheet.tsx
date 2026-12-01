import { useState } from "react";
import { Heart, Star } from "lucide-react";
import { RATING_TAGS, TIP_OPTIONS, type RideDto } from "@raaha/shared";
import { ApiError, historyApi } from "../lib/api";
import { fmtINR } from "../lib/format";
import { Avatar, Button, Chip, Sheet, cx, inputCls, useToast } from "./ui";
import { ReceiptButtons } from "./ReceiptButtons";

/** Post-trip: stars, tags, comment and (riders only) a tip. Riders then get their receipt. */
export function RateSheet({ ride, role, onClose, onRated }: { ride: RideDto | null; role: "passenger" | "driver"; onClose: () => void; onRated?: () => void }) {
  const toast = useToast();
  const [stars, setStars] = useState(0);
  const [tags, setTags] = useState<string[]>([]);
  const [comment, setComment] = useState("");
  const [tip, setTip] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const rider = role === "passenger";
  const who = rider ? ride?.driver?.name ?? "your driver" : ride?.riderName ?? "the rider";
  const options = rider ? RATING_TAGS.toDriver : RATING_TAGS.toRider;

  function reset() { setStars(0); setTags([]); setComment(""); setTip(0); setDone(false); }
  const close = () => { onClose(); setTimeout(reset, 200); };

  async function submit() {
    if (!ride || !stars) return;
    setBusy(true);
    try {
      await historyApi.rate(ride.id, { stars, tags, comment: comment.trim() || undefined, ...(rider && tip ? { tip } : {}) });
      setDone(true); onRated?.();
    } catch (e) { toast(e instanceof ApiError ? e.message : "Couldn't save your rating", "error"); }
    finally { setBusy(false); }
  }

  return (
    <Sheet open={!!ride} onClose={close} title={done ? "Thank you!" : `How was ${who}?`}>
      {ride && !done && (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-2"><Avatar name={who} size={56} />
            <div className="flex justify-center gap-0.5" role="radiogroup" aria-label="Star rating">
              {[1, 2, 3, 4, 5].map((n) => (
                <button key={n} role="radio" aria-checked={stars === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} onClick={() => setStars(n)} className="grid h-12 w-12 place-items-center transition active:scale-90">
                  <Star className={cx("h-9 w-9", n <= stars ? "fill-saffron text-saffron" : "text-line")} aria-hidden />
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            {options.map((t) => <Chip key={t} selected={tags.includes(t)} onClick={() => setTags(tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t])}>{t}</Chip>)}
          </div>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} maxLength={300} rows={2} placeholder="Anything else? (optional)" aria-label="Comment" className={`${inputCls} py-3`} />
          {rider && (
            <div>
              <p className="mb-1.5 text-sm font-semibold">Add a tip for {who.split(" ")[0]}</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tip">
                {[0, ...TIP_OPTIONS].map((t) => <Chip key={t} selected={tip === t} onClick={() => setTip(t)}>{t === 0 ? "No tip" : fmtINR(t)}</Chip>)}
              </div>
              {tip > 0 && <p className="mt-1.5 text-xs text-muted">{ride.paymentMethod === "cash" ? "Pay the tip in cash." : `Charged via ${ride.paymentMethod}.`} 100% goes to the driver.</p>}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="ghost" onClick={close}>Skip</Button>
            <Button loading={busy} disabled={!stars} onClick={submit}>Submit</Button>
          </div>
        </div>
      )}
      {ride && done && (
        <div className="space-y-4 text-center">
          <span className="mx-auto grid h-16 w-16 place-items-center rounded-full bg-brand-100 text-terracotta"><Heart className="h-8 w-8 fill-current" aria-hidden /></span>
          <p className="text-sm text-muted">Your feedback helps keep rides safe and fair.</p>
          {rider && <ReceiptButtons rideId={ride.id} />}
          <Button className="w-full" onClick={close}>Done</Button>
        </div>
      )}
    </Sheet>
  );
}
