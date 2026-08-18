import crypto from "node:crypto";
import { db } from "./db";
import { ApiError } from "./apiError";
import { emitSessionUpdate } from "./events";
import { AGENTS, allAgentIds, getAgent } from "./agents";
import {
  MAX_PLAYERS,
  MIN_PLAYERS_TO_START,
  SESSION_CODE_ALPHABET,
  SESSION_CODE_LENGTH,
} from "./constants";
import type { DraftHistoryEntry, PlayerPublic, SessionState } from "../shared/types";

interface SessionRow {
  code: string;
  status: "waiting" | "active" | "complete";
  host_player_id: string | null;
  turn_order: string | null; // JSON string[]
  current_turn_index: number;
  agent_pool: string; // JSON string[]
  current_choices: string | null; // JSON string[]
  created_at: number;
}

interface PlayerRow {
  id: string;
  session_code: string;
  name: string;
  token: string;
  join_order: number;
  assigned_agent: string | null;
  created_at: number;
}

interface HistoryRow {
  id: number;
  session_code: string;
  round: number;
  completed_at: number;
  results: string; // JSON: { playerId: string; agentId: string }[]
}

function randomId(): string {
  return crypto.randomBytes(12).toString("hex");
}

function randomToken(): string {
  return crypto.randomBytes(24).toString("hex");
}

function shuffle<T>(items: T[]): T[] {
  const result = items.slice();
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function sampleTwo(pool: string[]): string[] {
  return shuffle(pool).slice(0, 2);
}

function generateSessionCode(): string {
  const exists = db.prepare("SELECT 1 FROM sessions WHERE code = ?");
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < SESSION_CODE_LENGTH; i++) {
      code += SESSION_CODE_ALPHABET[crypto.randomInt(SESSION_CODE_ALPHABET.length)];
    }
    if (!exists.get(code)) return code;
  }
  throw new ApiError(500, "Could not generate a unique session code, try again.");
}

function getSessionRow(code: string): SessionRow | undefined {
  return db.prepare("SELECT * FROM sessions WHERE code = ?").get(code) as SessionRow | undefined;
}

function getPlayerRows(code: string): PlayerRow[] {
  return db
    .prepare("SELECT * FROM players WHERE session_code = ? ORDER BY join_order ASC")
    .all(code) as PlayerRow[];
}

function requireSession(code: string): SessionRow {
  const session = getSessionRow(code);
  if (!session) throw new ApiError(404, "Session not found.");
  return session;
}

function requirePlayer(code: string, playerId: string, token: string): PlayerRow {
  const player = db
    .prepare("SELECT * FROM players WHERE id = ? AND session_code = ?")
    .get(playerId, code) as PlayerRow | undefined;
  if (!player || player.token !== token) {
    throw new ApiError(403, "You are not a recognized player in this session.");
  }
  return player;
}

function getHistoryRows(code: string): HistoryRow[] {
  return db
    .prepare("SELECT * FROM draft_history WHERE session_code = ? ORDER BY round ASC")
    .all(code) as HistoryRow[];
}

function toPublicHistory(code: string, players: PlayerRow[]): DraftHistoryEntry[] {
  const nameById = new Map(players.map((p) => [p.id, p.name]));
  return getHistoryRows(code).map((row) => {
    const results = JSON.parse(row.results) as { playerId: string; agentId: string }[];
    return {
      round: row.round,
      completedAt: row.completed_at,
      results: results
        .map((r) => {
          const agent = getAgent(r.agentId);
          if (!agent) return null;
          return { playerId: r.playerId, playerName: nameById.get(r.playerId) ?? "Unknown", agent };
        })
        .filter((r): r is NonNullable<typeof r> => !!r),
    };
  });
}

// Shared by startDraft (from "waiting") and restartDraft (from "complete"):
// shuffles turn order, resets the agent pool, and offers the first choices.
function beginRound(code: string, playerIds: string[]): void {
  const turnOrder = shuffle(playerIds);
  const pool = allAgentIds();
  const firstChoices = sampleTwo(pool);

  db.prepare(
    `UPDATE sessions SET status = 'active', turn_order = ?, current_turn_index = 0, agent_pool = ?, current_choices = ? WHERE code = ?`
  ).run(JSON.stringify(turnOrder), JSON.stringify(pool), JSON.stringify(firstChoices), code);
}

function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new ApiError(400, "Name is required.");
  if (name.length > 24) throw new ApiError(400, "Name must be 24 characters or fewer.");
  return name;
}

function toPublicState(code: string): SessionState {
  const session = requireSession(code);
  const players = getPlayerRows(code);

  const currentChoicesIds: string[] | null = session.current_choices
    ? JSON.parse(session.current_choices)
    : null;
  const turnOrder: string[] | null = session.turn_order ? JSON.parse(session.turn_order) : null;

  const currentTurnPlayerId =
    session.status === "active" && turnOrder ? turnOrder[session.current_turn_index] ?? null : null;

  const playersPublic: PlayerPublic[] = players.map((p) => ({
    id: p.id,
    name: p.name,
    joinOrder: p.join_order,
    isHost: p.id === session.host_player_id,
    assignedAgent: p.assigned_agent ? getAgent(p.assigned_agent) ?? null : null,
  }));

  return {
    code: session.code,
    status: session.status,
    maxPlayers: MAX_PLAYERS,
    minPlayers: MIN_PLAYERS_TO_START,
    players: playersPublic,
    hostPlayerId: session.host_player_id,
    currentTurnPlayerId,
    currentChoices: currentChoicesIds
      ? currentChoicesIds.map((id) => getAgent(id)).filter((a): a is NonNullable<typeof a> => !!a)
      : null,
    remainingAgentCount: (JSON.parse(session.agent_pool) as string[]).length,
    history: toPublicHistory(code, players),
  };
}

function publishAndReturn(code: string): SessionState {
  const state = toPublicState(code);
  emitSessionUpdate(code, state);
  return state;
}

export function createSession(hostName: string): { code: string; playerId: string; token: string; state: SessionState } {
  const name = normalizeName(hostName);
  const code = generateSessionCode();
  const playerId = randomId();
  const token = randomToken();
  const now = Date.now();

  const insertSession = db.prepare(
    `INSERT INTO sessions (code, status, host_player_id, turn_order, current_turn_index, agent_pool, current_choices, created_at)
     VALUES (?, 'waiting', ?, NULL, 0, ?, NULL, ?)`
  );
  const insertPlayer = db.prepare(
    `INSERT INTO players (id, session_code, name, token, join_order, assigned_agent, created_at)
     VALUES (?, ?, ?, ?, 0, NULL, ?)`
  );

  db.transaction(() => {
    insertSession.run(code, playerId, JSON.stringify(allAgentIds()), now);
    insertPlayer.run(playerId, code, name, token, now);
  })();

  return { code, playerId, token, state: toPublicState(code) };
}

export function joinSession(code: string, rawName: string): { playerId: string; token: string; state: SessionState } {
  const session = requireSession(code);
  if (session.status !== "waiting") {
    throw new ApiError(409, "This session has already started.");
  }

  const name = normalizeName(rawName);
  const players = getPlayerRows(code);

  if (players.length >= MAX_PLAYERS) {
    throw new ApiError(409, `This session already has the maximum of ${MAX_PLAYERS} players.`);
  }
  if (players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    throw new ApiError(409, "Someone in this session already used that name.");
  }

  const playerId = randomId();
  const token = randomToken();
  const now = Date.now();

  db.prepare(
    `INSERT INTO players (id, session_code, name, token, join_order, assigned_agent, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`
  ).run(playerId, code, name, token, players.length, now);

  return { playerId, token, state: publishAndReturn(code) };
}

export function getState(code: string): SessionState {
  return toPublicState(code);
}

export function startDraft(code: string, playerId: string, token: string): SessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);

  if (session.host_player_id !== player.id) {
    throw new ApiError(403, "Only the host can start the draft.");
  }
  if (session.status !== "waiting") {
    throw new ApiError(409, "This session has already started.");
  }

  const players = getPlayerRows(code);
  if (players.length < MIN_PLAYERS_TO_START) {
    throw new ApiError(409, `Need at least ${MIN_PLAYERS_TO_START} players to start.`);
  }

  beginRound(code, players.map((p) => p.id));

  return publishAndReturn(code);
}

export function restartDraft(code: string, playerId: string, token: string): SessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);

  if (session.host_player_id !== player.id) {
    throw new ApiError(403, "Only the host can restart the draft.");
  }
  if (session.status !== "complete") {
    throw new ApiError(409, "The draft isn't finished yet.");
  }

  const players = getPlayerRows(code);
  const nextRound = getHistoryRows(code).length + 1;
  const results = players.map((p) => ({ playerId: p.id, agentId: p.assigned_agent }));

  db.transaction(() => {
    db.prepare(
      "INSERT INTO draft_history (session_code, round, completed_at, results) VALUES (?, ?, ?, ?)"
    ).run(code, nextRound, Date.now(), JSON.stringify(results));
    db.prepare("UPDATE players SET assigned_agent = NULL WHERE session_code = ?").run(code);
    beginRound(code, players.map((p) => p.id));
  })();

  return publishAndReturn(code);
}

export function pickAgent(code: string, playerId: string, token: string, agentId: string): SessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);

  if (session.status !== "active") {
    throw new ApiError(409, "The draft is not currently active.");
  }

  const turnOrder = JSON.parse(session.turn_order ?? "[]") as string[];
  const currentTurnPlayerId = turnOrder[session.current_turn_index];
  if (currentTurnPlayerId !== player.id) {
    throw new ApiError(403, "It's not your turn.");
  }

  const currentChoices = JSON.parse(session.current_choices ?? "[]") as string[];
  if (!currentChoices.includes(agentId)) {
    throw new ApiError(400, "That agent isn't one of your current choices.");
  }

  const pool = (JSON.parse(session.agent_pool) as string[]).filter((id) => id !== agentId);
  const nextIndex = session.current_turn_index + 1;
  const isComplete = nextIndex >= turnOrder.length;
  const nextChoices = isComplete ? null : sampleTwo(pool);

  db.transaction(() => {
    db.prepare("UPDATE players SET assigned_agent = ? WHERE id = ?").run(agentId, player.id);
    db.prepare(
      `UPDATE sessions SET agent_pool = ?, current_turn_index = ?, current_choices = ?, status = ? WHERE code = ?`
    ).run(
      JSON.stringify(pool),
      nextIndex,
      nextChoices ? JSON.stringify(nextChoices) : null,
      isComplete ? "complete" : "active",
      code
    );
  })();

  return publishAndReturn(code);
}

export { AGENTS };
