import crypto from "node:crypto";

// Shared by sessionManager.ts (FFA draft) and retakeManager.ts (3v3 mode).
export function randomId(): string {
  return crypto.randomBytes(12).toString("hex");
}

export function randomToken(): string {
  return crypto.randomBytes(24).toString("hex");
}
