import { io, type Socket } from "socket.io-client";

let socket: Socket | null = null;

/** Authenticated socket with automatic reconnection (backoff). Re-reads the token on every reconnect. */
export function connectSocket(token: string): Socket {
  socket?.disconnect();
  const url = (import.meta.env.VITE_SOCKET_URL as string | undefined) || (import.meta.env.VITE_API_URL as string | undefined) || undefined; // same origin in dev (Vite proxy)
  socket = io(url, {
    auth: (cb) => cb({ token }),
    reconnection: true, reconnectionDelay: 500, reconnectionDelayMax: 5000,
    transports: ["websocket", "polling"],
  });
  return socket;
}
export function disconnectSocket() { socket?.disconnect(); socket = null; }
export const getSocket = () => socket;
