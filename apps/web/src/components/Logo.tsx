import { DEVA, HOLE, PETALS, PIN, RULE, WORD } from "./logoPaths";

const ICON_VB = "200 290 385 390";

/** The RAAHA icon (lotus in a map pin over a winding path), traced from the final logo. The pin's hole stays off-white in dark mode. */
export function LogoMark({ className = "h-9 w-9", mono }: { className?: string; mono?: boolean }) {
  return (
    <svg viewBox={ICON_VB} className={className} role="img" aria-label="RAAHA">
      {mono
        ? <g fill="currentColor"><path fillRule="evenodd" d={`${PIN} ${HOLE}`} /><path d={PETALS} /></g>
        : <><path d={PIN} fill="#F59E0B" /><path d={HOLE} fill="#FFF8EE" /><path d={PETALS} fill="#1F1B4D" /></>}
    </svg>
  );
}

/** Wordmark only (RAAHA). Uses the current text colour, so it turns light in dark mode. */
function Wordmark({ className }: { className: string }) {
  return <svg viewBox="566 416 764 130" className={`${className} text-ink`} role="img" aria-label="RAAHA" fill="currentColor" fillRule="evenodd"><path d={WORD} /></svg>;
}

/** full = icon + RAAHA + rule + राह (the final logo); header = icon + wordmark (wordmark hidden on very small screens); mark = icon only; mono = one colour. */
export function Logo({ variant = "full", className = "" }: { variant?: "full" | "header" | "mark" | "mono"; className?: string }) {
  if (variant === "mark") return <LogoMark className={className || "h-9 w-9"} />;
  if (variant === "header") {
    return <span className={`inline-flex items-center gap-2 ${className}`} role="img" aria-label="RAAHA"><LogoMark className="h-9 w-9 shrink-0" /><Wordmark className="hidden h-4 min-[420px]:block" /></span>;
  }
  const mono = variant === "mono";
  return (
    <svg viewBox="200 290 1135 390" className={`h-24 w-auto text-ink ${className}`} role="img" aria-label="RAAHA — राह">
      {mono ? <g fill="currentColor"><path fillRule="evenodd" d={`${PIN} ${HOLE}`} /><path d={PETALS} /></g>
        : <><path d={PIN} fill="#F59E0B" /><path d={HOLE} fill="#FFF8EE" /><path d={PETALS} fill="#1F1B4D" /></>}
      <g fill="currentColor" fillRule="evenodd"><path d={WORD} /><path d={RULE} /><path d={DEVA} /></g>
    </svg>
  );
}
