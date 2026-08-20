// Uses the standard Web Crypto API (available natively on Workers) rather
// than node:crypto, so player ids and bearer tokens stay cryptographically
// random without needing Node compat.

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomId(): string {
  return randomHex(12);
}

export function randomToken(): string {
  return randomHex(24);
}
