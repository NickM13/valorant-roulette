import type { Server } from "socket.io";
import { sessionEvents } from "./events";
import * as sessionManager from "./sessionManager";
import { ApiError } from "./apiError";

function roomName(code: string): string {
  return `session:${code}`;
}

export function attachSocketHandlers(io: Server): void {
  io.on("connection", (socket) => {
    socket.on("session:subscribe", (rawCode: unknown) => {
      const code = String(rawCode ?? "").toUpperCase();
      if (!code) return;
      socket.join(roomName(code));
      try {
        socket.emit("session:update", sessionManager.getState(code));
      } catch (err) {
        if (err instanceof ApiError) {
          socket.emit("session:error", err.message);
        }
      }
    });
  });

  // Fan every session mutation out to everyone watching that session.
  sessionEvents.on("update", (code: string, state: unknown) => {
    io.to(roomName(code)).emit("session:update", state);
  });
}
