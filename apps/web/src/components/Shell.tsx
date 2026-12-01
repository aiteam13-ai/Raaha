import { useState, type ReactNode } from "react";
import { NavLink, Navigate, useLocation } from "react-router-dom";
import { CalendarClock, Car, Languages, LogOut, Moon, Navigation, Receipt, Settings, Sun, Wallet, Activity, Users, Sparkles, BadgeIndianRupee, Siren, ListChecks, IndianRupee, type LucideIcon } from "lucide-react";
import { ROLE_HOME, type Role } from "@raaha/shared";
import { useAuth } from "../store/auth";
import { useTheme } from "../store/theme";
import { greetingKey, useLang, useT } from "../lib/i18n";
import { Logo, LogoMark } from "./Logo";
import { Avatar, BottomSheet, Button, Chip, NavTabs, SegmentedControl, Spinner, Toggle, cx, useToast } from "./ui";
import { usePassEvents } from "../lib/usePassEvents";

export function Protected({ role, children }: { role: Role; children: ReactNode }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="grid min-h-dvh place-items-center"><div className="flex flex-col items-center gap-3"><LogoMark className="h-16 w-16 animate-pulse" /><Spinner /></div></div>;
  if (!user) return <Navigate to="/login" state={{ from: loc.pathname }} replace />;
  if (user.role !== role) return <Navigate to={ROLE_HOME[user.role]} replace />;
  return <>{children}</>;
}

type NavItem = { to: string; key: Parameters<ReturnType<typeof useT>>[0]; icon: LucideIcon };
const RIDER_NAV: NavItem[] = [
  { to: "/passenger", key: "nav.ride", icon: Car }, { to: "/passenger/pass", key: "nav.pass", icon: CalendarClock },
  { to: "/passenger/history", key: "nav.trips", icon: Receipt }, { to: "/passenger/account", key: "nav.wallet", icon: Wallet },
];
const DRIVER_NAV: NavItem[] = [
  { to: "/driver", key: "nav.drive", icon: Navigation }, { to: "/driver/history", key: "nav.trips", icon: Receipt }, { to: "/driver/earnings", key: "nav.earnings", icon: IndianRupee },
];
const ADMIN_NAV: { to: string; key: NavItem["key"]; icon: LucideIcon }[] = [
  { to: "/admin", key: "nav.live", icon: Activity }, { to: "/admin/approvals", key: "nav.approvals", icon: Users }, { to: "/admin/impact", key: "nav.predict", icon: Sparkles },
  { to: "/admin/pricing", key: "nav.pricing", icon: BadgeIndianRupee }, { to: "/admin/safety", key: "nav.safety", icon: Siren }, { to: "/admin/rides", key: "nav.rides", icon: ListChecks },
  { to: "/admin/commute", key: "nav.pass", icon: CalendarClock },
];

function LiveChip() {
  const connected = useAuth((s) => s.socketConnected);
  const t = useT();
  return <Chip tone={connected ? "success" : "warn"} dot>{connected ? t("common.live") : t("common.reconnecting")}</Chip>;
}

/** Language, theme and sign-out live in one settings sheet so the top bar stays calm. */
function SettingsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, logout } = useAuth();
  const { dark, toggle } = useTheme();
  const { lang, setLang } = useLang();
  const t = useT();
  return (
    <BottomSheet open={open} onClose={onClose} title="Settings">
      <div className="space-y-5">
        <div className="flex items-center gap-3"><Avatar name={user?.name ?? "?"} size={48} /><div><p className="font-bold">{user?.name}</p><p className="text-sm capitalize text-muted">{user?.role}</p></div></div>
        <div><p className="mb-1.5 flex items-center gap-1.5 text-sm font-semibold"><Languages className="h-4 w-4" aria-hidden />Language / भाषा</p>
          <SegmentedControl label="Language" value={lang} onChange={setLang} options={[{ value: "en", label: "English" }, { value: "hi", label: "हिन्दी" }]} /></div>
        <div className="flex items-center justify-between"><span className="flex items-center gap-2 text-sm font-semibold">{dark ? <Moon className="h-4 w-4" aria-hidden /> : <Sun className="h-4 w-4" aria-hidden />}Dark theme</span><Toggle checked={dark} onChange={toggle} label="Dark theme" /></div>
        <Button variant="outline" className="w-full" icon={LogOut} onClick={logout}>{t("common.logout")}</Button>
      </div>
    </BottomSheet>
  );
}

function Greeting() {
  const { user } = useAuth();
  const t = useT();
  return <>{t(greetingKey())}, {user?.name?.split(" ")[0]}</>;
}

/** Rider / driver: a phone-sized app (centred on desktop) with a bottom tab bar. `map` pages fill the screen edge to edge. */
function PhoneShell({ title, children, map, nav }: { title: string; children: ReactNode; map?: boolean; nav: NavItem[] }) {
  const t = useT();
  const { user } = useAuth();
  const toast = useToast();
  usePassEvents(toast, user?.role === "passenger"); // auto-booked commute rides announce themselves on every rider screen
  const [settings, setSettings] = useState(false);
  return (
    <div className="jaali min-h-dvh bg-sand/40 dark:bg-bg">
      <div className="mx-auto flex h-dvh max-w-[28rem] flex-col bg-bg shadow-float sm:border-x sm:border-line">
        <header className="flex shrink-0 items-center gap-3 px-4 py-2.5">
          <Logo variant="header" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs text-muted"><Greeting /></p>
            <h1 className="truncate text-base font-extrabold leading-tight">{title}</h1>
          </div>
          <LiveChip />
          <button onClick={() => setSettings(true)} aria-label="Settings" className="grid h-12 w-12 place-items-center rounded-full hover:bg-sand/70 dark:hover:bg-surface-2"><Settings className="h-5 w-5" aria-hidden /></button>
        </header>
        <main className={cx("min-h-0 flex-1", map ? "relative" : "overflow-y-auto px-4 pb-6 pt-1")}>{children}</main>
        <nav aria-label="Main" className="shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
          <ul className="grid" style={{ gridTemplateColumns: `repeat(${nav.length}, minmax(0, 1fr))` }}>
            {nav.map((n) => (
              <li key={n.to}>
                <NavLink to={n.to} end className={({ isActive }) => cx("flex min-h-16 flex-col items-center justify-center gap-0.5 text-[11px] font-semibold transition", isActive ? "text-indigo-deep dark:text-saffron" : "text-muted hover:text-ink")}>
                  {({ isActive }) => (<>
                    <span className={cx("grid h-8 w-14 place-items-center rounded-full transition", isActive && "bg-saffron/90 text-indigo-deep")}><n.icon className="h-5 w-5" aria-hidden /></span>
                    <span className="max-w-full truncate px-1">{t(n.key)}</span>
                  </>)}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <SettingsSheet open={settings} onClose={() => setSettings(false)} />
      <span className="sr-only">{user?.name}</span>
    </div>
  );
}

/** Admin: full-width "RAAHA Ops" with a top tab bar. */
function OpsShell({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  const t = useT();
  const [settings, setSettings] = useState(false);
  return (
    <div className={cx("mx-auto flex min-h-dvh flex-col px-4", wide ? "max-w-[96rem]" : "max-w-6xl")}>
      <header className="flex items-center justify-between gap-3 pt-4">
        <div className="flex items-center gap-3"><Logo variant="header" /><Chip tone="info" className="uppercase tracking-wide">Ops</Chip></div>
        <div className="flex items-center gap-2"><LiveChip /><button onClick={() => setSettings(true)} aria-label="Settings" className="grid h-12 w-12 place-items-center rounded-full hover:bg-sand/70 dark:hover:bg-surface-2"><Settings className="h-5 w-5" aria-hidden /></button></div>
      </header>
      <div className="mt-3"><NavTabs items={ADMIN_NAV.map((n) => ({ to: n.to, label: t(n.key), icon: n.icon }))} /></div>
      <h1 className="mt-4 text-xl font-extrabold">{title}</h1>
      <main className="flex-1 pb-10 pt-3">{children}</main>
      <SettingsSheet open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}

export function AppShell({ title, children, wide, map }: { title: string; children: ReactNode; wide?: boolean; map?: boolean }) {
  const user = useAuth((s) => s.user);
  if (user?.role === "admin") return <OpsShell title={title} wide={wide}>{children}</OpsShell>;
  return <PhoneShell title={title} map={map} nav={user?.role === "driver" ? DRIVER_NAV : RIDER_NAV}>{children}</PhoneShell>;
}
