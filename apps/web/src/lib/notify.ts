/**
 * Browser notifications for events that matter when the tab is in the background
 * (offers, driver arrived, trip complete, chat, SOS). In-app toasts cover the foreground case.
 */
export function canNotify() { return typeof Notification !== "undefined"; }

/** Call from a user gesture (a click). Safe to call repeatedly; only prompts when still undecided. */
export function enableNotifications() {
  try { if (canNotify() && Notification.permission === "default") void Notification.requestPermission(); } catch { /* unsupported */ }
}

export function notify(title: string, body?: string) {
  try {
    if (!canNotify() || Notification.permission !== "granted" || !document.hidden) return;
    const n = new Notification(title, { body, icon: "/favicon.svg", tag: title });
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* some browsers throw outside secure contexts */ }
}

/** Short two-tone beep for urgent alerts (admin SOS). Silent if audio isn't allowed yet. */
export function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [880, 660, 880].forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ctx.destination); g.gain.value = 0.15;
      o.start(ctx.currentTime + i * 0.22); o.stop(ctx.currentTime + i * 0.22 + 0.18);
    });
    setTimeout(() => void ctx.close(), 900);
  } catch { /* ignore */ }
}
