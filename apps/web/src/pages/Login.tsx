import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { Navigate, useNavigate } from "react-router-dom";
import { ChevronDown, Languages, ShieldCheck } from "lucide-react";
import { ROLE_HOME, VEHICLE_TYPES, type VehicleType } from "@raaha/shared";
import { ApiError, api } from "../lib/api";
import { Button, Card, Input, Select, SegmentedControl, useToast, cx } from "../components/ui";
import { Logo } from "../components/Logo";
import { useLang, useT } from "../lib/i18n";
import { useAuth } from "../store/auth";

const DEMO = [
  { label: "Rider", id: "+919000000101" },
  { label: "Driver", id: "+919000000201" },
  { label: "Admin", id: "+919000000000" },
];

/** Six one-digit boxes: auto-advance, backspace goes back, paste fills them all. */
function OtpBoxes({ value, onChange, onComplete }: { value: string; onChange: (v: string) => void; onComplete?: (v: string) => void }) {
  const refs = useRef<(HTMLInputElement | null)[]>([]);
  const set = (i: number, d: string) => {
    const chars = value.padEnd(6, " ").split("");
    chars[i] = d || " ";
    const next = chars.join("").replace(/ +$/, "");
    onChange(next);
    if (d && i < 5) refs.current[i + 1]?.focus();
    if (next.length === 6 && !next.includes(" ")) onComplete?.(next);
  };
  const key = (i: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace" && !value[i]?.trim() && i > 0) { refs.current[i - 1]?.focus(); }
    if (e.key === "ArrowLeft" && i > 0) refs.current[i - 1]?.focus();
    if (e.key === "ArrowRight" && i < 5) refs.current[i + 1]?.focus();
  };
  const paste = (e: ClipboardEvent) => {
    const d = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, 6);
    if (!d) return;
    e.preventDefault(); onChange(d); refs.current[Math.min(d.length, 5)]?.focus();
    if (d.length === 6) onComplete?.(d);
  };
  return (
    <div className="flex justify-between gap-2" role="group" aria-label="One-time password">
      {Array.from({ length: 6 }, (_, i) => (
        <input key={i} ref={(el) => { refs.current[i] = el; }} inputMode="numeric" autoComplete={i === 0 ? "one-time-code" : "off"} maxLength={1}
          aria-label={`Digit ${i + 1}`} value={value[i]?.trim() ?? ""} onPaste={paste} onKeyDown={(e) => key(i, e)}
          onChange={(e) => set(i, e.target.value.replace(/\D/g, "").slice(-1))} onFocus={(e) => e.target.select()}
          className={cx("h-14 min-w-0 flex-1 rounded-2xl border bg-surface text-center text-xl font-extrabold tabular-nums focus:border-saffron focus:outline-none focus:ring-2 focus:ring-saffron/40", value[i]?.trim() ? "border-saffron" : "border-line")} />
      ))}
    </div>
  );
}

export default function Login() {
  const { user, setSession } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const t = useT();
  const { lang, setLang } = useLang();
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState(false);
  const [emailVal, setEmailVal] = useState("");
  const [otp, setOtp] = useState("");
  const [step, setStep] = useState<"id" | "otp" | "signup">("id");
  const [role, setRole] = useState<"passenger" | "driver">("passenger");
  const [name, setName] = useState("");
  const [vehicleType, setVehicleType] = useState<VehicleType>("auto");
  const [plate, setPlate] = useState("");
  const [busy, setBusy] = useState(false);
  const [resend, setResend] = useState(0);
  const identifier = email ? emailVal.trim() : `+91${phone}`;

  useEffect(() => { if (resend <= 0) return; const id = setTimeout(() => setResend((n) => n - 1), 1000); return () => clearTimeout(id); }, [resend]);
  if (user) return <Navigate to={ROLE_HOME[user.role]} replace />;

  const fail = (e: unknown) => toast(e instanceof Error ? e.message : "Something went wrong", "error");
  const valid = email ? /\S+@\S+\.\S+/.test(emailVal) : /^[6-9]\d{9}$/.test(phone);

  async function sendOtp(id = identifier) {
    setBusy(true);
    try {
      const r = await api.requestOtp(id);
      if (r.devOtp) { setOtp(r.devOtp); toast(`Dev OTP auto-filled: ${r.devOtp}`, "info"); }
      setStep("otp"); setResend(30);
      return r.devOtp;
    } catch (e) { fail(e); } finally { setBusy(false); }
  }

  async function verify(e?: FormEvent, override?: { id: string; otp: string }) {
    e?.preventDefault();
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { identifier: override?.id ?? identifier, otp: override?.otp ?? otp };
      if (step === "signup") Object.assign(payload, { role, name, ...(role === "driver" ? { vehicleType, plate } : {}) });
      const res = await api.verifyOtp(payload);
      setSession(res.token, res.user);
      nav(ROLE_HOME[res.user.role], { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.body.needsSignup) {
        // OTP is consumed on success only; re-issue so signup can verify again.
        const r = await api.requestOtp(identifier);
        if (r.devOtp) setOtp(r.devOtp);
        setStep("signup");
      } else fail(err);
    } finally { setBusy(false); }
  }

  async function demoLogin(id: string) {
    const code = await sendOtp(id);
    if (code) await verify(undefined, { id, otp: code });
  }

  return (
    <div className="relative grid min-h-dvh place-items-center overflow-hidden bg-gradient-to-b from-brand-100 via-offwhite to-sand px-4 py-10 dark:from-[#2a2350] dark:via-bg dark:to-bg">
      <div className="jaali pointer-events-none absolute inset-0 opacity-80" aria-hidden />
      <button onClick={() => setLang(lang === "en" ? "hi" : "en")} className="absolute right-4 top-4 z-10 flex min-h-12 items-center gap-2 rounded-full border border-line bg-surface/80 px-4 text-sm font-semibold backdrop-blur" aria-label="Switch language">
        <Languages className="h-4 w-4" aria-hidden />{lang === "en" ? "हिन्दी" : "English"}
      </button>
      <div className="relative z-[1] w-full max-w-md space-y-6">
        <div className="text-center">
          <Logo className="mx-auto" />
          <h1 className="mt-5 text-3xl font-extrabold tracking-tight">{t("tagline")}</h1>
          <p className="mt-1 text-muted">{t("secondary")}</p>
        </div>

        <Card className="space-y-4 p-6">
          {step === "id" && (
            <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (valid) void sendOtp(); }}>
              {email
                ? <Input label="Email" type="email" value={emailVal} onChange={(e) => setEmailVal(e.target.value)} placeholder="you@example.com" autoComplete="email" />
                : <Input label={t("login.phone")} prefix="+91" inputMode="numeric" value={phone} maxLength={10} onChange={(e) => setPhone(e.target.value.replace(/\D/g, ""))} placeholder="90000 00101" autoComplete="tel-national" error={phone.length === 10 && !valid ? "Enter a valid 10-digit mobile number" : undefined} />}
              <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!valid}>{t("login.sendOtp")}</Button>
              <button type="button" onClick={() => setEmail((v) => !v)} className="min-h-10 w-full text-sm font-semibold text-muted underline-offset-2 hover:underline">{email ? "Use mobile number instead" : "Use email instead"}</button>
            </form>
          )}
          {step === "otp" && (
            <form className="space-y-4" onSubmit={verify}>
              <div><h2 className="text-lg font-extrabold">{t("login.title")}</h2><p className="mt-1 text-sm text-muted">{t("login.otpSent")} <b className="text-ink">{email ? emailVal : `+91 ${phone}`}</b></p></div>
              <OtpBoxes value={otp} onChange={setOtp} onComplete={(v) => { setOtp(v); }} />
              <Button type="submit" size="lg" className="w-full" loading={busy} disabled={otp.replace(/\D/g, "").length < 6}>{t("login.verify")}</Button>
              <div className="flex justify-between text-sm">
                <button type="button" className="min-h-10 font-semibold text-muted hover:text-ink" onClick={() => { setStep("id"); setOtp(""); }}>Change number</button>
                <button type="button" disabled={resend > 0} className="min-h-10 font-semibold text-indigo-deep disabled:text-muted dark:text-saffron" onClick={() => void sendOtp()}>{resend > 0 ? `Resend in ${resend}s` : "Resend OTP"}</button>
              </div>
            </form>
          )}
          {step === "signup" && (
            <form className="space-y-4" onSubmit={verify}>
              <div><h2 className="text-lg font-extrabold">Welcome to RAAHA</h2><p className="text-sm text-muted">New here! Tell us a bit about you.</p></div>
              <SegmentedControl label="Account type" value={role} onChange={setRole} options={[{ value: "passenger", label: "I'm a rider" }, { value: "driver", label: "I'm a driver" }]} />
              <Input label="Full name" value={name} onChange={(e) => setName(e.target.value)} required />
              {role === "driver" && (
                <>
                  <Select label="Vehicle type" value={vehicleType} onChange={(e) => setVehicleType(e.target.value as VehicleType)}>{[...VEHICLE_TYPES].sort((a) => (a === "auto" ? -1 : 0)).map((v) => <option key={v} value={v}>{v}</option>)}</Select>
                  <Input label="Number plate" value={plate} onChange={(e) => setPlate(e.target.value)} required />
                  <p className="flex items-start gap-1.5 text-xs text-muted"><ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />Driver accounts need admin approval before going online.</p>
                </>
              )}
              <Button type="submit" size="lg" className="w-full" loading={busy}>Create account</Button>
            </form>
          )}
        </Card>

        <details className="group rounded-[1.25rem] border border-line bg-surface/80 px-4 backdrop-blur">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between text-sm font-semibold text-muted">{t("login.demo")}<ChevronDown className="h-4 w-4 transition group-open:rotate-180" aria-hidden /></summary>
          <div className="space-y-2 pb-4">
            <div className="flex flex-wrap gap-2">{DEMO.map((d) => <Button key={d.id} variant="secondary" size="sm" disabled={busy} onClick={() => demoLogin(d.id)}>{d.label}</Button>)}</div>
            <p className="text-xs text-muted">Requires <code>npm run seed</code>. OTPs are mocked and also printed in the server console.</p>
          </div>
        </details>
      </div>
    </div>
  );
}
