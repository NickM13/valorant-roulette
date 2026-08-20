// Home-page "your sessions" list. There's no server-side account system —
// the only record of which sessions this browser has created/joined is the
// per-session identity storage.ts already writes to localStorage (keyed
// "vr:{code}" for FFA, "vr-retake:{code}" for Retake). This scans that back
// out and asks each session's Durable Object for its current live state.

import { apiGet } from "./api.js";
import type { RetakeSessionState, SessionState } from "../shared/types";

const FFA_PREFIX = "vr:";
const RETAKE_PREFIX = "vr-retake:";

interface FoundSession {
  mode: "ffa" | "retake";
  code: string;
  playerId: string;
  token: string;
}

type Category = "waiting" | "inprogress" | "complete";

interface DisplaySession {
  mode: "ffa" | "retake";
  code: string;
  category: Category;
  statusLabel: string;
  playerCount: number;
  maxPlayers: number;
}

const FFA_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting for players",
  active: "Drafting",
  complete: "Complete",
};

const RETAKE_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting for players",
  teams: "Setting teams",
  map_vote: "Voting on map",
  drafting: "Drafting",
  complete: "Complete",
};

function categoryFor(status: string): Category {
  if (status === "complete") return "complete";
  if (status === "waiting") return "waiting";
  return "inprogress";
}

function scanLocalStorage(): FoundSession[] {
  const found: FoundSession[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key) continue;

    let mode: "ffa" | "retake" | null = null;
    let code = "";
    if (key.startsWith(RETAKE_PREFIX)) {
      mode = "retake";
      code = key.slice(RETAKE_PREFIX.length);
    } else if (key.startsWith(FFA_PREFIX)) {
      mode = "ffa";
      code = key.slice(FFA_PREFIX.length);
    }
    if (!mode || !code) continue;

    try {
      const parsed = JSON.parse(localStorage.getItem(key) ?? "");
      if (typeof parsed?.playerId === "string" && typeof parsed?.token === "string") {
        found.push({ mode, code, playerId: parsed.playerId, token: parsed.token });
      }
    } catch {
      // malformed entry — skip it
    }
  }
  return found;
}

// A session that 404s (or otherwise fails) is dropped rather than shown as
// an error — there's no expiry so this shouldn't normally happen, but a
// stale/corrupted localStorage entry shouldn't break the whole list.
async function fetchDisplaySession(found: FoundSession): Promise<DisplaySession | null> {
  try {
    if (found.mode === "ffa") {
      const state = await apiGet<SessionState>(`/api/sessions/${found.code}/state`);
      return {
        mode: "ffa",
        code: found.code,
        category: categoryFor(state.status),
        statusLabel: FFA_STATUS_LABELS[state.status] ?? state.status,
        playerCount: state.players.length,
        maxPlayers: state.maxPlayers,
      };
    }

    const query = `playerId=${encodeURIComponent(found.playerId)}&token=${encodeURIComponent(found.token)}`;
    const state = await apiGet<RetakeSessionState>(`/api/retake/sessions/${found.code}/state?${query}`);
    return {
      mode: "retake",
      code: found.code,
      category: categoryFor(state.status),
      statusLabel: RETAKE_STATUS_LABELS[state.status] ?? state.status,
      playerCount: state.players.length,
      maxPlayers: state.requiredPlayers,
    };
  } catch {
    return null;
  }
}

function buildSessionRow(session: DisplaySession): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "session-row";

  const link = document.createElement("a");
  link.className = "session-row-link";
  link.href = session.mode === "ffa" ? `/s/${session.code}` : `/r/${session.code}`;

  const info = document.createElement("span");
  info.className = "session-row-info";

  const modeBadge = document.createElement("span");
  modeBadge.className = "mode-badge";
  modeBadge.textContent = session.mode === "ffa" ? "FFA" : "3v3";
  info.appendChild(modeBadge);

  const codeSpan = document.createElement("span");
  codeSpan.className = "session-row-code";
  codeSpan.textContent = session.code;
  info.appendChild(codeSpan);

  const statusBadge = document.createElement("span");
  statusBadge.className = `status-badge status-badge--${session.category}`;
  statusBadge.textContent = session.statusLabel;
  info.appendChild(statusBadge);

  const countSpan = document.createElement("span");
  countSpan.className = "session-row-count";
  countSpan.textContent = `${session.playerCount}/${session.maxPlayers}`;
  info.appendChild(countSpan);

  link.appendChild(info);

  const arrow = document.createElement("span");
  arrow.className = "session-row-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.textContent = "→";
  link.appendChild(arrow);

  li.appendChild(link);
  return li;
}

export async function renderYourSessions(container: HTMLElement): Promise<void> {
  const found = scanLocalStorage();
  if (found.length === 0) {
    container.classList.add("hidden");
    return;
  }

  container.classList.remove("hidden");
  container.innerHTML = `<h2>Your sessions</h2><p class="your-sessions-loading">Loading…</p>`;

  const results = await Promise.all(found.map(fetchDisplaySession));
  const sessions = results.filter((s): s is DisplaySession => !!s);

  if (sessions.length === 0) {
    container.classList.add("hidden");
    return;
  }

  // Anything still waiting/in-progress surfaces above finished sessions.
  sessions.sort((a, b) => Number(a.category === "complete") - Number(b.category === "complete"));

  container.innerHTML = "<h2>Your sessions</h2>";
  const list = document.createElement("ul");
  list.className = "session-list";
  for (const session of sessions) list.appendChild(buildSessionRow(session));
  container.appendChild(list);
}
