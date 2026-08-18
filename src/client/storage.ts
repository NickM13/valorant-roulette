export interface StoredIdentity {
  playerId: string;
  token: string;
}

function key(code: string): string {
  return `vr:${code}`;
}

export function saveIdentity(code: string, identity: StoredIdentity): void {
  localStorage.setItem(key(code), JSON.stringify(identity));
}

export function loadIdentity(code: string): StoredIdentity | null {
  const raw = localStorage.getItem(key(code));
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

export function clearIdentity(code: string): void {
  localStorage.removeItem(key(code));
}
