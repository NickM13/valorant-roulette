// Shared, type-only definitions used by both the server and the browser
// client. Nothing here has a runtime representation, so both tsconfigs can
// include this file without ever needing to resolve it as a real import at
// runtime — `import type` is erased entirely by the compiler.

export type SessionStatus = "waiting" | "active" | "complete";

export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  color: string;
  icon: string;
}

export interface PlayerPublic {
  id: string;
  name: string;
  joinOrder: number;
  isHost: boolean;
  assignedAgent: AgentInfo | null;
}

export interface DraftHistoryResult {
  playerId: string;
  playerName: string;
  agent: AgentInfo;
}

export interface DraftHistoryEntry {
  round: number;
  completedAt: number;
  results: DraftHistoryResult[];
}

export interface SessionState {
  code: string;
  status: SessionStatus;
  maxPlayers: number;
  minPlayers: number;
  players: PlayerPublic[];
  hostPlayerId: string | null;
  currentTurnPlayerId: string | null;
  currentChoices: AgentInfo[] | null;
  remainingAgentCount: number;
  history: DraftHistoryEntry[];
}

export interface CreateSessionRequest {
  name: string;
}

export interface CreateSessionResponse {
  code: string;
  playerId: string;
  token: string;
  state: SessionState;
}

export interface JoinSessionRequest {
  name: string;
}

export interface JoinSessionResponse {
  playerId: string;
  token: string;
  state: SessionState;
}

export interface StartDraftRequest {
  playerId: string;
  token: string;
}

export interface PickAgentRequest {
  playerId: string;
  token: string;
  agentId: string;
}

export interface ApiErrorResponse {
  error: string;
}
