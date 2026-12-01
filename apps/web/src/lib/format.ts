/** Rupee + number formatting with Indian digit grouping (12,34,567). */
const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf1 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 1 });

export const fmtNum = (n: number, decimals = 0) => (decimals === 0 ? nf0 : decimals === 1 ? nf1 : nf2).format(n);
/** ₹1,23,456 — whole rupees by default, "paise" only when asked for (or when the amount has them and `auto` is set). */
export function fmtINR(n: number, opts: { decimals?: 0 | 2 | "auto"; sign?: boolean } = {}) {
  const { decimals = 0, sign } = opts;
  const d = decimals === "auto" ? (Math.abs(n % 1) > 0.004 ? 2 : 0) : decimals;
  const body = (d === 2 ? nf2 : nf0).format(Math.abs(n));
  return `${n < 0 ? "−" : sign && n > 0 ? "+" : ""}₹${body}`;
}
export const fmtDate = (iso: string | Date, o: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" }) => new Date(iso).toLocaleDateString("en-IN", o);
export const fmtTime = (iso: string | Date) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
/** "Railway Parallel Road, Kumara Park East, High Grounds, …" → "Railway Parallel Road, Kumara Park East" */
export const shortPlace = (label: string) => label.split(",").slice(0, 2).map((s) => s.trim()).join(", ");
