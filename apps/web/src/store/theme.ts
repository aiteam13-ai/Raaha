import { create } from "zustand";

// Light is the default. A stored choice wins; the old "pulse.theme" key is read once so nobody's setting is lost.
const read = (): boolean => {
  try {
    const v = localStorage.getItem("raaha.theme") ?? localStorage.getItem("pulse.theme");
    if (v) return v === "dark";
  } catch { /* ignore */ }
  return false;
};
const apply = (dark: boolean) => {
  document.documentElement.classList.toggle("dark", dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#15122F" : "#FFF8EE");
};

export const useTheme = create<{ dark: boolean; toggle: () => void }>((set, get) => {
  const dark = read();
  apply(dark);
  return {
    dark,
    toggle: () => {
      const next = !get().dark;
      apply(next);
      try { localStorage.setItem("raaha.theme", next ? "dark" : "light"); } catch { /* ignore */ }
      set({ dark: next });
    },
  };
});
