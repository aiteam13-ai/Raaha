import { create } from "zustand";
import type { PublicUser } from "@raaha/shared";
import { api, getToken } from "../lib/api";
import { connectSocket, disconnectSocket } from "../lib/socket";

interface AuthState {
  user: PublicUser | null;
  ready: boolean;
  socketConnected: boolean;
  init: () => Promise<void>;
  setSession: (token: string, user: PublicUser) => void;
  logout: () => void;
}

function startSocket(token: string, set: (p: Partial<AuthState>) => void) {
  const s = connectSocket(token);
  s.on("connect", () => set({ socketConnected: true }));
  s.on("disconnect", () => set({ socketConnected: false }));
}

export const useAuth = create<AuthState>((set) => ({
  user: null, ready: false, socketConnected: false,
  init: async () => {
    const token = getToken();
    if (!token) return set({ ready: true });
    try {
      const { user } = await api.me();
      set({ user, ready: true });
      startSocket(token, set);
    } catch {
      try { sessionStorage.removeItem("raaha.token"); } catch { /* ignore */ }
      set({ user: null, ready: true });
    }
  },
  setSession: (token, user) => {
    try { sessionStorage.setItem("raaha.token", token); } catch { /* ignore */ }
    set({ user });
    startSocket(token, set);
  },
  logout: () => {
    try { sessionStorage.removeItem("raaha.token"); } catch { /* ignore */ }
    disconnectSocket();
    set({ user: null, socketConnected: false });
  },
}));
