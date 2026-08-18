import { EventEmitter } from "node:events";
import type { SessionState } from "../shared/types";

// Decouples sessionManager (plain data mutations) from socket.ts (transport).
// Every mutation that changes session state emits "update" here; socket.ts
// is the only listener, and it fans the state out to the session's room.
export const sessionEvents = new EventEmitter();

export function emitSessionUpdate(code: string, state: SessionState): void {
  sessionEvents.emit("update", code, state);
}

// Retake state is redacted per-viewer (blind picks between teams), so unlike
// sessionEvents above, this can't broadcast one precomputed state — it just
// signals "code X changed"; retakeSocket.ts recomputes a state per socket.
export const retakeEvents = new EventEmitter();

export function emitRetakeUpdate(code: string): void {
  retakeEvents.emit("update", code);
}
