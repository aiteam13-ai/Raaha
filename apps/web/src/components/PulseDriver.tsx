import { useEffect, useState } from "react";
import { Hourglass, Lightbulb, MapPin } from "lucide-react";
import type { PulseScoreDto, RepositionDto } from "@raaha/shared";
import { fmtINR } from "../lib/format";
import { Button, Chip } from "./ui";

function useSecondsLeft(iso: string) {
  const [s, setS] = useState(0);
  useEffect(() => { const tick = () => setS(Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 1000))); tick(); const t = setInterval(tick, 1000); return () => clearInterval(t); }, [iso]);
  return s;
}

/** A RAAHA Predict tip: where to go, why, and what you earn for getting there. */
export function TipCard({ tip, busy, onAccept, onIgnore }: { tip: RepositionDto; busy: boolean; onAccept: () => void; onIgnore: () => void }) {
  const left = useSecondsLeft(tip.expiresAt);
  const accepted = tip.status === "accepted";
  return (
    <div className="space-y-2 rounded-[1.25rem] border-2 border-peacock bg-emerald-50 p-4 dark:bg-emerald-900/20">
      <p className="flex items-center gap-2 text-lg font-extrabold">{accepted ? <MapPin className="h-5 w-5 text-peacock" aria-hidden /> : <Lightbulb className="h-5 w-5 text-peacock" aria-hidden />}{accepted ? "Heading to a busy area" : "A busy area is about to open up"}</p>
      <p className="text-sm">
        {accepted ? "Drive to the ★ on the map." : <>Move <b>{tip.distanceKm} km</b> to where about <b>{tip.expectedRides} ride{tip.expectedRides === 1 ? "" : "s"}</b> are expected in the next 10 minutes.</>}
      </p>
      <Chip tone="success">+{fmtINR(tip.bonus)} bonus when you arrive{!accepted && ` · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`}</Chip>
      {!accepted && <div className="grid grid-cols-2 gap-2"><Button variant="outline" disabled={busy} onClick={onIgnore}>Not now</Button><Button loading={busy} onClick={onAccept}>I'll go</Button></div>}
      {accepted && <p className="text-xs text-muted">If a ride request comes in on the way, you'll still get it. The tip is just a head start.</p>}
    </div>
  );
}

/** RAAHA Predict score: transparent, with the fairness boost explained. */
export function PulseScoreCard({ score, pulseOn }: { score: PulseScoreDto; pulseOn: boolean }) {
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <div className="flex items-center justify-between">
        <p className="text-xs font-bold uppercase tracking-wide text-muted">Your Predict score</p>
        <Chip tone="accent"><span aria-label={`Predict score ${score.score} out of 100`}>{score.score}/100</span></Chip>
      </div>
      <div className="space-y-1.5">
        {score.parts.map((p) => (
          <div key={p.key}>
            <div className="flex justify-between text-[11px] text-muted"><span>{p.label}</span><span>{Math.round(p.value * 100)}%</span></div>
            <div className="h-1.5 overflow-hidden rounded bg-sand dark:bg-surface-2"><div className="h-full bg-saffron" style={{ width: `${Math.round(p.value * 100)}%` }} /></div>
          </div>
        ))}
      </div>
      <p className="flex items-start gap-1.5 text-xs">
        {score.idleMin >= 2 ? <><Hourglass className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>You've been waiting <b>{score.idleMin} min</b>: <b>{Math.round(score.fairnessBoost * 100)}%</b> fairness boost for your next ride.</span></> : <span className="text-muted">Longer waits earn a fairness boost, so rides are shared out evenly.</span>}
      </p>
      {score.suggestions.total > 0 && <p className="text-xs text-muted">Pre-position tips (7 days): {score.suggestions.accepted}/{score.suggestions.total} followed · {fmtINR(Math.round(score.suggestions.bonusEarned))} earned</p>}
      {!pulseOn && <p className="text-xs text-muted">Pre-position tips are currently off.</p>}
    </div>
  );
}
