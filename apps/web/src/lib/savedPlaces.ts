import type { Place } from "./api";

export type SavedKey = "Home" | "Work";
const KEY = "raaha.saved";
const OLD_KEY = "pulse.saved";

export function loadSaved(): Partial<Record<SavedKey, Place>> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY) ?? "{}"); } catch { return {}; }
}
export function savePlace(k: SavedKey, p: Place) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...loadSaved(), [k]: p })); } catch { /* ignore */ }
}
