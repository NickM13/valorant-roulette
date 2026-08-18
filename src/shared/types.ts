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
  // Epoch ms when the current pick auto-resolves if nobody picks in time.
  // Null whenever there's no active turn (waiting/complete).
  pickDeadline: number | null;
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

// ---------------------------------------------------------------------
// 3v3 Retake mode: 6 players, host-assigned teams, a map vote, then both
// teams independently run the same two-choice draft — blind to each
// other's picks until both teams finish.
// ---------------------------------------------------------------------

export type RetakeStatus = "waiting" | "teams" | "map_vote" | "drafting" | "complete";
export type RetakeTeamId = "A" | "B";

export interface MapInfo {
  id: string;
  name: string;
  icon: string;
}

export interface RetakePlayerPublic {
  id: string;
  name: string;
  joinOrder: number;
  isHost: boolean;
  team: RetakeTeamId | null;
  // True once this player has locked in an agent, regardless of whether
  // the viewer is allowed to see WHICH agent (see assignedAgent below).
  hasPicked: boolean;
  // Null if unassigned, or if this player is on the other team and that
  // team hasn't finished drafting yet from the current viewer's POV.
  assignedAgent: AgentInfo | null;
}

export interface RetakeTeamPublic {
  id: RetakeTeamId;
  players: RetakePlayerPublic[];
  // Both null unless the viewer can see this team's live draft (their own
  // team, or any team once the whole session is complete).
  currentTurnPlayerId: string | null;
  currentChoices: AgentInfo[] | null;
  // Null unless the viewer can see this team's live draft (see above) AND
  // a turn is actually in progress.
  pickDeadline: number | null;
  done: boolean;
}

export interface RetakeMapVote {
  candidates: MapInfo[];
  // Player ids who have voted so far — reveals THAT they voted, not WHAT,
  // until the vote resolves.
  votedPlayerIds: string[];
  myVote: string | null;
  chosenMap: MapInfo | null;
  tally: Record<string, number> | null;
  // Epoch ms when voting auto-resolves (from whatever votes exist so far,
  // or randomly if none) if it hasn't resolved naturally already.
  voteDeadline: number | null;
}

export interface RetakeDraftHistoryResult {
  playerId: string;
  playerName: string;
  team: RetakeTeamId;
  agent: AgentInfo;
}

export interface RetakeDraftHistoryEntry {
  round: number;
  completedAt: number;
  map: MapInfo;
  results: RetakeDraftHistoryResult[];
}

export interface RetakeSessionState {
  code: string;
  status: RetakeStatus;
  hostPlayerId: string | null;
  requiredPlayers: number;
  players: RetakePlayerPublic[];
  teamA: RetakeTeamPublic | null;
  teamB: RetakeTeamPublic | null;
  mapVote: RetakeMapVote | null;
  history: RetakeDraftHistoryEntry[];
}

export interface CreateRetakeSessionRequest {
  name: string;
}

export interface CreateRetakeSessionResponse {
  code: string;
  playerId: string;
  token: string;
  state: RetakeSessionState;
}

export interface JoinRetakeSessionRequest {
  name: string;
}

export interface JoinRetakeSessionResponse {
  playerId: string;
  token: string;
  state: RetakeSessionState;
}

export interface RetakeAuthRequest {
  playerId: string;
  token: string;
}

export interface AssignTeamRequest extends RetakeAuthRequest {
  targetPlayerId: string;
  team: RetakeTeamId | null;
}

export interface VoteMapRequest extends RetakeAuthRequest {
  mapId: string;
}

export interface RetakePickAgentRequest extends RetakeAuthRequest {
  agentId: string;
}
