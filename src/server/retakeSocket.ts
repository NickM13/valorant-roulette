import type { Server } from "socket.io";
import { retakeEvents } from "./events";
import * as retakeManager from "./retakeManager";
import { ApiError } from "./apiError";

function roomName(code: string): string {
  return `retake:${code}`;
}

export function attachRetakeSocketHandlers(io: Server): void {
  io.on("connection", (socket) => {
    socket.on("retake:subscribe", (payload: unknown) => {
      const { code, playerId, token } = (payload ?? {}) as {
        code?: unknown;
        playerId?: unknown;
        token?: unknown;
      };
      const normalizedCode = String(code ?? "").toUpperCase();
      if (!normalizedCode) return;

      try {
        const state = retakeManager.getState(normalizedCode, String(playerId ?? ""), String(token ?? ""));
        socket.join(roomName(normalizedCode));
        socket.data.retakeCode = normalizedCode;
        socket.data.retakePlayerId = String(playerId ?? "");
        socket.data.retakeToken = String(token ?? "");
        socket.emit("retake:update", state);
      } catch (err) {
        if (err instanceof ApiError) socket.emit("retake:error", err.message);
      }
    });
  });

  // Every mutation just signals "code X changed" (see events.ts) because the
  // right payload differs per viewer (blind picks between teams) — so on
  // each signal, recompute and push a personalized state to every socket
  // subscribed to that session individually, instead of one room broadcast.
  retakeEvents.on("update", (code: string) => {
    const room = io.sockets.adapter.rooms.get(roomName(code));
    if (!room) return;

    for (const socketId of room) {
      const socket = io.sockets.sockets.get(socketId);
      if (!socket || socket.data.retakeCode !== code) continue;
      try {
        const state = retakeManager.getState(code, socket.data.retakePlayerId ?? "", socket.data.retakeToken ?? "");
        socket.emit("retake:update", state);
      } catch (err) {
        if (err instanceof ApiError) socket.emit("retake:error", err.message);
      }
    }
  });
}
