import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { NavLink } from "react-router-dom";
import { LogoMark } from "../Logo";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, type LucideIcon } from "lucide-react";

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/* ------------------------------------------------------------------ Button */
type Variant = "primary" | "secondary" | "ghost" | "danger" | "outline";
const variants: Record<Variant, string> = {
  primary: "bg-saffron text-indigo-deep shadow-sm hover:brightness-95 active:brightness-90 disabled:opacity-50",
  secondary: "bg-sand text-indigo-deep hover:brightness-95 dark:bg-surface-2 dark:text-ink",
  ghost: "bg-transparent text-ink hover:bg-sand/70 dark:hover:bg-surface-2",
  outline: "border border-line bg-surface text-ink hover:bg-sand/50 dark:hover:bg-surface-2",
  danger: "bg-terracotta text-white hover:brightness-95 disabled:opacity-50",
};
export function Button({ variant = "primary", loading, size = "md", icon: Icon, className, children, disabled, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; size?: "md" | "lg" | "sm"; icon?: LucideIcon }) {
  const sz = size === "lg" ? "min-h-14 px-6 text-base" : size === "sm" ? "min-h-10 px-4 text-sm" : "min-h-12 px-5 text-sm";
  return (
    <button {...rest} disabled={disabled || loading}
      className={cx("inline-flex items-center justify-center gap-2 rounded-full font-semibold transition active:scale-[.98] disabled:cursor-not-allowed", sz, variants[variant], className)}>
      {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : Icon && <Icon className="h-4 w-4" aria-hidden />}
      {children}
    </button>
  );
}
export function IconButton({ icon: Icon, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string }) {
  return <button {...rest} aria-label={label} title={label} className={cx("grid h-12 w-12 place-items-center rounded-full text-ink transition hover:bg-sand/70 dark:hover:bg-surface-2", className)}><Icon className="h-5 w-5" aria-hidden /></button>;
}

/* ------------------------------------------------------------------ Card / Chip / Avatar */
export function Card({ className, children, tone, onClick }: { className?: string; children: ReactNode; tone?: "plain" | "sand" | "gradient"; onClick?: () => void }) {
  const t = tone === "sand" ? "bg-sand/60 dark:bg-surface-2" : tone === "gradient" ? "bg-gradient-to-br from-saffron to-terracotta text-white border-transparent" : "bg-surface";
  return <div onClick={onClick} className={cx("rounded-[1.25rem] border border-line p-4 shadow-soft", t, onClick && "cursor-pointer", className)}>{children}</div>;
}

export type Tone = "neutral" | "success" | "warn" | "alert" | "info" | "accent";
const tones: Record<Tone, string> = {
  neutral: "bg-sand text-indigo-deep dark:bg-surface-2 dark:text-ink",
  success: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200",
  warn: "bg-brand-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200",
  alert: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200",
  info: "bg-indigo-deep/10 text-indigo-deep dark:bg-white/10 dark:text-ink",
  accent: "bg-saffron text-indigo-deep",
};
/** Small status pill, or (with onClick) a selectable filter/choice chip. */
export function Chip({ children, tone = "neutral", selected, onClick, icon: Icon, className, dot }: { children: ReactNode; tone?: Tone; selected?: boolean; onClick?: () => void; icon?: LucideIcon; className?: string; dot?: boolean }) {
  const base = cx("inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-xs font-semibold", onClick ? "min-h-10 text-sm" : "min-h-7 py-1", selected ? "bg-saffron text-indigo-deep ring-2 ring-saffron/40" : tones[tone], className);
  const inner = <>{dot && <span className="h-2 w-2 rounded-full bg-current" aria-hidden />}{Icon && <Icon className="h-3.5 w-3.5" aria-hidden />}{children}</>;
  return onClick ? <button type="button" onClick={onClick} aria-pressed={selected} className={cx(base, "transition active:scale-95")}>{inner}</button> : <span className={base}>{inner}</span>;
}

const AV = ["from-saffron to-terracotta", "from-peacock to-emerald-400", "from-indigo-deep to-slate-500", "from-terracotta to-brand-400"];
export function Avatar({ name, size = 40, className }: { name: string; size?: number; className?: string }) {
  const ini = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "?";
  const g = AV[[...name].reduce((a, c) => a + c.charCodeAt(0), 0) % AV.length];
  return <span aria-hidden style={{ width: size, height: size, fontSize: size * 0.38 }} className={cx("grid shrink-0 place-items-center rounded-full bg-gradient-to-br font-bold text-white", g, className)}>{ini}</span>;
}

/* ------------------------------------------------------------------ Inputs */
export const inputCls = "min-h-12 w-full rounded-2xl border border-line bg-surface px-4 text-base text-ink placeholder:text-muted/70 focus:border-saffron focus:outline-none focus:ring-2 focus:ring-saffron/40";
export function Input({ label, hint, error, prefix, className, id, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label?: string; hint?: string; error?: string; prefix?: ReactNode }) {
  const auto = useId(), fid = id ?? auto;
  return (
    <div className={className}>
      {label && <label htmlFor={fid} className="mb-1.5 block text-sm font-semibold text-ink">{label}</label>}
      <div className="relative flex items-center">
        {prefix && <span className="pointer-events-none absolute left-4 text-base font-semibold text-muted">{prefix}</span>}
        <input id={fid} aria-invalid={!!error} aria-describedby={error || hint ? `${fid}-d` : undefined} {...rest} className={cx(inputCls, prefix && "pl-14", error && "border-terracotta")} />
      </div>
      {(error || hint) && <p id={`${fid}-d`} className={cx("mt-1 text-xs", error ? "text-terracotta" : "text-muted")}>{error ?? hint}</p>}
    </div>
  );
}
export function Select({ label, className, id, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  const auto = useId(), fid = id ?? auto;
  return (
    <div className={className}>
      {label && <label htmlFor={fid} className="mb-1.5 block text-sm font-semibold">{label}</label>}
      <select id={fid} {...rest} className={inputCls}>{children}</select>
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled, size = "md" }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; size?: "md" | "lg" }) {
  const lg = size === "lg";
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cx("relative shrink-0 rounded-full transition-colors disabled:opacity-50", lg ? "h-10 w-[4.5rem]" : "h-7 w-12", checked ? "bg-peacock" : "bg-slate-300 dark:bg-slate-600")}>
      <span className={cx("absolute top-1 grid place-items-center rounded-full bg-white shadow transition-all", lg ? "h-8 w-8" : "h-5 w-5", checked ? (lg ? "left-[2.15rem]" : "left-6") : "left-1")} />
    </button>
  );
}

export function SegmentedControl<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: ReactNode; icon?: LucideIcon }[]; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("inline-flex w-full gap-1 rounded-full bg-sand p-1 dark:bg-surface-2", className)}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={cx("flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-semibold transition", on ? "bg-surface text-ink shadow-soft" : "text-muted hover:text-ink")}>
            {o.icon && <o.icon className="h-4 w-4" aria-hidden />}{o.label}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ Tabs */
/** Router tabs with a saffron underline (admin top bar). */
export function NavTabs({ items, label = "Main" }: { items: { to: string; label: ReactNode; icon?: LucideIcon }[]; label?: string }) {
  return (
    <nav aria-label={label} className="flex gap-1 overflow-x-auto border-b border-line">
      {items.map((n) => (
        <NavLink key={n.to} to={n.to} end className={({ isActive }) => cx("flex min-h-12 shrink-0 items-center gap-1.5 border-b-[3px] px-4 text-sm font-semibold transition", isActive ? "border-saffron text-ink" : "border-transparent text-muted hover:text-ink")}>
          {n.icon && <n.icon className="h-4 w-4" aria-hidden />}{n.label}
        </NavLink>
      ))}
    </nav>
  );
}
/** Controlled tabs (in-page). */
export function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { value: T; label: ReactNode }[] }) {
  return (
    <div role="tablist" className="flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={t.value === value} onClick={() => onChange(t.value)}
          className={cx("min-h-12 shrink-0 border-b-[3px] px-4 text-sm font-semibold", t.value === value ? "border-saffron text-ink" : "border-transparent text-muted hover:text-ink")}>{t.label}</button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ Stat / empty / loading */
export function StatCard({ label, value, hint, tone, icon: Icon, spark, className }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "good" | "warn" | "bad"; icon?: LucideIcon; spark?: ReactNode; className?: string }) {
  const ring = tone === "good" ? "text-peacock" : tone === "warn" ? "text-amber-600 dark:text-saffron" : tone === "bad" ? "text-terracotta" : "text-ink";
  return (
    <div className={cx("rounded-[1.25rem] border border-line bg-surface p-4 shadow-soft", className)}>
      <div className="flex items-center justify-between gap-2 text-xs font-semibold uppercase tracking-wide text-muted"><span>{label}</span>{Icon && <Icon className="h-4 w-4" aria-hidden />}</div>
      <div className={cx("mt-1 text-2xl font-extrabold tabular-nums", ring)}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted">{hint}</div>}
      {spark && <div className="mt-2">{spark}</div>}
    </div>
  );
}

export function EmptyState({ icon: Icon, title, text, action, className }: { icon?: LucideIcon; title: string; text?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx("jaali relative flex flex-col items-center gap-2 overflow-hidden rounded-[1.25rem] border border-dashed border-line px-6 py-10 text-center", className)}>
      <LogoMark className="pointer-events-none absolute -bottom-4 -right-4 h-20 w-20 opacity-10" />
      <span className="grid h-16 w-16 place-items-center rounded-full bg-brand-100 text-amber-700 dark:bg-saffron/15 dark:text-saffron">{Icon ? <Icon className="h-8 w-8" aria-hidden /> : <Info className="h-8 w-8" aria-hidden />}</span>
      <h3 className="text-base font-bold">{title}</h3>
      {text && <p className="max-w-xs text-sm text-muted">{text}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}
export const Skeleton = ({ className }: { className?: string }) => <div className={cx("animate-pulse rounded-2xl bg-sand dark:bg-surface-2", className)} aria-hidden />;
export const Spinner = ({ className }: { className?: string }) => <Loader2 className={cx("h-5 w-5 animate-spin text-muted", className)} aria-label="Loading" />;
export function ErrorState({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return <div role="alert" className="flex flex-col items-center gap-2 rounded-[1.25rem] border border-red-200 bg-red-50 p-6 text-center dark:border-red-900 dark:bg-red-950/40"><AlertTriangle className="h-7 w-7 text-terracotta" aria-hidden /><p className="text-sm text-red-800 dark:text-red-200">{text}</p>{onRetry && <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>}</div>;
}

/* ------------------------------------------------------------------ Sheets & modals */
function useDialog(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && ref.current) { // keep focus inside the dialog
        const f = ref.current.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select,textarea,[tabindex]:not([tabindex="-1"])');
        if (!f.length) return;
        const first = f[0]!, last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("[data-autofocus],input,button")?.focus();
    return () => { window.removeEventListener("keydown", onKey); prev?.focus?.(); };
  }, [open, onClose]);
  return ref;
}
/** Bottom sheet on phones, centred dialog on larger screens. */
export function BottomSheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[2000] flex items-end justify-center bg-indigo-deep/50 backdrop-blur-[2px] sm:items-center" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}
        className="max-h-[88dvh] w-full max-w-md animate-slide-up overflow-y-auto rounded-t-[1.75rem] bg-surface p-5 shadow-float sm:rounded-[1.75rem]">
        <div className="mx-auto mb-3 h-1.5 w-10 rounded-full bg-line sm:hidden" aria-hidden />
        <div className="mb-3 flex items-center justify-between"><h2 className="text-lg font-extrabold">{title}</h2><IconButton icon={X} label="Close" onClick={onClose} /></div>
        {children}
      </div>
    </div>
  );
}
export const Sheet = BottomSheet;
/** Centred dialog for confirmations and forms. */
export function Modal({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useDialog(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[2000] grid place-items-center bg-indigo-deep/50 p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()} className="w-full max-w-md animate-[fade-in_.2s_ease-out] rounded-[1.75rem] bg-surface p-6 shadow-float">
        <h2 className="text-lg font-extrabold">{title}</h2>
        <div className="mt-2 text-sm text-muted">{children}</div>
        {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Toasts */
type ToastKind = "info" | "success" | "error";
interface ToastItem { id: number; kind: ToastKind; text: string }
const ToastCtx = createContext<(text: string, kind?: ToastKind) => void>(() => {});
export const useToast = () => useContext(ToastCtx);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((text: string, kind: ToastKind = "info") => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((s) => s.filter((t) => t.id !== id)), 4500);
  }, []);
  const style: Record<ToastKind, [string, LucideIcon]> = { info: ["bg-indigo-deep text-white", Info], success: ["bg-peacock text-white", CheckCircle2], error: ["bg-terracotta text-white", AlertTriangle] };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-3 z-[2100] flex flex-col items-center gap-2 px-4" role="status" aria-live="polite">
        {items.map((t) => { const [c, I] = style[t.kind]; return (
          <div key={t.id} className={cx("pointer-events-auto flex max-w-md animate-toast-in items-start gap-2.5 rounded-2xl px-4 py-3 text-sm font-medium shadow-float", c)}><I className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{t.text}</div>
        ); })}
      </div>
    </ToastCtx.Provider>
  );
}
