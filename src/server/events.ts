import { EventEmitter } from "node:events";
import type { SessionState } from "../shared/types";

// Decouples sessionManager (plain data mutations) from socket.ts (transport).
// Every mutation that changes session state emits "update" here; socket.ts
// is the only listener, and it fans the state out to the session's room.
export const sessionEvents = new EventEmitter();

export function emitSessionUpdate(code: string, state: SessionState): void {
  sessionEvents.emit("update", code, state);
}
