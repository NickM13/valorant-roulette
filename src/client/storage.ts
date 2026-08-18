export interface StoredIdentity {
  playerId: string;
  token: string;
}

// "prefix" namespaces identities so the FFA draft and the 3v3 Retake mode
// never share storage, even in the (astronomically unlikely) case their
// session codes happen to match — they're generated independently.
function key(prefix: string, code: string): string {
  return `${prefix}:${code}`;
}

export function saveIdentity(code: string, identity: StoredIdentity, prefix = "vr"): void {
  localStorage.setItem(key(prefix, code), JSON.stringify(identity));
}

export function loadIdentity(code: string, prefix = "vr"): StoredIdentity | null {
  const raw = localStorage.getItem(key(prefix, code));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed?.playerId === "string" && typeof parsed?.token === "string") {
      return parsed;
    }
  } catch {
    // fall through to null below
  }
  return null;
}

export function clearIdentity(code: string, prefix = "vr"): void {
  localStorage.removeItem(key(prefix, code));
}
