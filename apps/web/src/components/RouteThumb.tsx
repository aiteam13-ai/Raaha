/** A tiny schematic route (pickup dot → curved road → saffron pin). The history API carries no coordinates, so the shape is
 *  derived from the ride id: stable per ride, purely decorative, and never mistaken for the real path (that's the replay map). */
export function RouteThumb({ seed, className = "h-14 w-20" }: { seed: string; className?: string }) {
  let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = 8 + (h % 14), b = 8 + ((h >> 4) % 14), c = 6 + ((h >> 8) % 12);
  const d = `M10 ${40 - a} C ${28} ${a} , ${34} ${46 - b}, ${50} ${28 - c / 2} S ${62} ${12 + c / 2}, ${70} ${14 + (h % 6)}`;
  return (
    <svg viewBox="0 0 80 56" className={`${className} shrink-0 rounded-2xl bg-sand/70 dark:bg-surface-2`} aria-hidden>
      <path d="M0 18h80M0 38h80M22 0v56M56 0v56" stroke="currentColor" strokeOpacity=".07" strokeWidth="5" />
      <path d={d} fill="none" stroke="#fff" strokeWidth="5.5" strokeLinecap="round" />
      <path d={d} fill="none" stroke="#1F1B4D" strokeWidth="2.6" strokeLinecap="round" className="dark:stroke-[#B7B2F5]" />
      <circle cx="10" cy={40 - a} r="3.4" fill="#1F1B4D" stroke="#fff" strokeWidth="1.6" />
      <path d={`M70 ${14 + (h % 6) - 9}a5 5 0 0 1 5 5c0 4-5 8-5 8s-5-4-5-8a5 5 0 0 1 5-5z`} fill="#F59E0B" stroke="#fff" strokeWidth="1.2" />
    </svg>
  );
}
