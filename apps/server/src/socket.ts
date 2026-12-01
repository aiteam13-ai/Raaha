import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { CHAT_EVENTS, SOCKET_EVENTS, chatSchema, locationUpdateSchema } from "@raaha/shared";
import type { SafetyService } from "./safety";
import type { FleetHub } from "./fleet";
import { HttpError } from "./rides";
import type { LocationService } from "./location";
import { verifyToken } from "./auth";
import { env } from "./env";

export function createSocketServer(http: HttpServer) {
  return new Server(http, { cors: { origin: env.CLIENT_ORIGIN, credentials: true } });
}

export function attachSockets(io: Server, loc: LocationService, safety?: SafetyService, hub?: FleetHub) {

  // Authenticate every connection with the same JWT used for REST.
  io.use((socket, next) => {
    const token = typeof socket.handshake.auth?.token === "string" ? socket.handshake.auth.token : "";
    const claims = verifyToken(token);
    if (!claims) return next(new Error("unauthorized"));
    socket.data.userId = claims.sub;
    socket.data.role = claims.role;
    next();
  });

  io.on("connection", (socket) => {
    const { userId, role } = socket.data as { userId: string; role: string };
    socket.join(`user:${userId}`);
    socket.join(`role:${role}`);
    socket.emit(SOCKET_EVENTS.hello, { userId, role, ts: Date.now() });

    if (hub && (role === "admin" || role === "passenger")) hub.subscribe(socket, role);
    if (safety && (role === "passenger" || role === "driver")) {
      // In-ride chat. Callback acks { ok } or { error } so the UI can show failures.
      socket.on(CHAT_EVENTS.send, async (payload: unknown, ack?: (r: unknown) => void) => {
        const parsed = chatSchema.safeParse(payload);
        if (!parsed.success) return void ack?.({ error: "Message can't be empty or longer than 300 characters" });
        try { ack?.({ ok: true, message: await safety.sendChat(userId, parsed.data.rideId, parsed.data.body) }); }
        catch (e) { ack?.({ error: e instanceof HttpError ? e.message : "Couldn't send" }); }
      });
    }
    if (role === "driver") {
      socket.on(SOCKET_EVENTS.driverLocation, (payload: unknown) => {
        const parsed = locationUpdateSchema.safeParse(payload);
        if (parsed.success) loc.update(userId, parsed.data); // ignored unless driver is online
      });
    }
  });
  return io;
}
