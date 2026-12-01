import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from "react";
import { RefreshCw, WifiOff } from "lucide-react";
import { Button } from "./ui";
import { LogoMark } from "./Logo";

/** Catches render crashes so a bug shows a friendly screen instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error(JSON.stringify({ lvl: "error", msg: "ui-crash", err: error.message, stack: info.componentStack?.slice(0, 400) })); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="grid min-h-dvh place-items-center bg-bg p-6 text-center text-ink">
        <div className="space-y-3"><LogoMark className="mx-auto h-16 w-16" /><h1 className="text-xl font-extrabold">Something went wrong</h1><p className="text-sm text-muted">Your trips and wallet are safe. Reload to continue.</p>
          <Button icon={RefreshCw} onClick={() => location.reload()}>Reload</Button></div>
      </div>
    );
  }
}

/** Slim banner when the browser goes offline. */
export function OfflineBanner() {
  const [offline, setOffline] = useState(typeof navigator !== "undefined" && !navigator.onLine);
  useEffect(() => {
    const on = () => setOffline(false), off = () => setOffline(true);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); };
  }, []);
  if (!offline) return null;
  return <div role="status" className="fixed inset-x-0 top-0 z-[3000] flex items-center justify-center gap-2 bg-terracotta px-4 py-2 text-sm font-semibold text-white"><WifiOff className="h-4 w-4" aria-hidden />You're offline. We'll reconnect automatically.</div>;
}
