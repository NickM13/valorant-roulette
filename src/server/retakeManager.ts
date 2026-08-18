import crypto from "node:crypto";
import { db } from "./db";
import { ApiError } from "./apiError";
import { emitRetakeUpdate } from "./events";
import { allAgentIds, getAgent } from "./agents";
import { getMap, allMapIds } from "./maps";
import { sampleN, shuffle } from "./random";
import { randomId, randomToken } from "./ids";
import {
  MAP_VOTE_TIMEOUT_MS,
  PICK_TIMEOUT_MS,
  RETAKE_MAP_VOTE_CANDIDATES,
  RETAKE_PLAYERS_PER_TEAM,
  RETAKE_REQUIRED_PLAYERS,
  SESSION_CODE_ALPHABET,
  SESSION_CODE_LENGTH,
} from "./constants";
import type {
  RetakeDraftHistoryEntry,
  RetakePlayerPublic,
  RetakeSessionState,
  RetakeStatus,
  RetakeTeamId,
  RetakeTeamPublic,
} from "../shared/types";

interface RetakeSessionRow {
  code: string;
  status: RetakeStatus;
  host_player_id: string | null;
  map_candidates: string | null; // JSON string[]
  map_votes: string; // JSON: { [playerId]: mapId }
  chosen_map: string | null;
  map_vote_deadline: number | null; // epoch ms
  created_at: number;
}

interface RetakePlayerRow {
  id: string;
  session_code: string;
  name: string;
  token: string;
  join_order: number;
  team: RetakeTeamId | null;
  assigned_agent: string | null;
  created_at: number;
}

interface RetakeTeamDraftRow {
  session_code: string;
  team: RetakeTeamId;
  turn_order: string | null; // JSON string[]
  current_turn_index: number;
  agent_pool: string | null; // JSON string[]
  current_choices: string | null; // JSON string[]
  pick_deadline: number | null; // epoch ms
}

interface RetakeHistoryRow {
  id: number;
  session_code: string;
  round: number;
  completed_at: number;
  map: string;
  results: string; // JSON: { playerId: string; team: RetakeTeamId; agentId: string }[]
}

function generateSessionCode(): string {
  const exists = db.prepare("SELECT 1 FROM retake_sessions WHERE code = ?");
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = "";
    for (let i = 0; i < SESSION_CODE_LENGTH; i++) {
      code += SESSION_CODE_ALPHABET[crypto.randomInt(SESSION_CODE_ALPHABET.length)];
    }
    if (!exists.get(code)) return code;
  }
  throw new ApiError(500, "Could not generate a unique session code, try again.");
}

function getSessionRow(code: string): RetakeSessionRow | undefined {
  return db.prepare("SELECT * FROM retake_sessions WHERE code = ?").get(code) as
    | RetakeSessionRow
    | undefined;
}

function getPlayerRows(code: string): RetakePlayerRow[] {
  return db
    .prepare("SELECT * FROM retake_players WHERE session_code = ? ORDER BY join_order ASC")
    .all(code) as RetakePlayerRow[];
}

function getTeamDraftRow(code: string, team: RetakeTeamId): RetakeTeamDraftRow | undefined {
  return db
    .prepare("SELECT * FROM retake_team_draft WHERE session_code = ? AND team = ?")
    .get(code, team) as RetakeTeamDraftRow | undefined;
}

function requireSession(code: string): RetakeSessionRow {
  const session = getSessionRow(code);
  if (!session) throw new ApiError(404, "Session not found.");
  return session;
}

function requirePlayer(code: string, playerId: string, token: string): RetakePlayerRow {
  const player = db
    .prepare("SELECT * FROM retake_players WHERE id = ? AND session_code = ?")
    .get(playerId, code) as RetakePlayerRow | undefined;
  if (!player || player.token !== token) {
    throw new ApiError(403, "You are not a recognized player in this session.");
  }
  return player;
}

function requireHost(session: RetakeSessionRow, player: RetakePlayerRow): void {
  if (session.host_player_id !== player.id) {
    throw new ApiError(403, "Only the host can do that.");
  }
}

// In-memory timers — lost on process restart, but resumeTimers() (called
// once at server startup) reschedules any still-pending ones from the
// deadlines persisted in the DB, firing immediately for any whose deadline
// already passed while the process was down.
const mapVoteTimers = new Map<string, NodeJS.Timeout>();
const teamPickTimers = new Map<string, NodeJS.Timeout>();

function teamTimerKey(code: string, team: RetakeTeamId): string {
  return `${code}:${team}`;
}

function clearMapVoteTimer(code: string): void {
  const timer = mapVoteTimers.get(code);
  if (timer) {
    clearTimeout(timer);
    mapVoteTimers.delete(code);
  }
}

function scheduleMapVoteTimer(code: string, deadline: number): void {
  clearMapVoteTimer(code);
  const delay = Math.max(0, deadline - Date.now());
  const timer = setTimeout(() => mapVoteTimeout(code), delay);
  timer.unref();
  mapVoteTimers.set(code, timer);
}

function clearTeamPickTimer(code: string, team: RetakeTeamId): void {
  const key = teamTimerKey(code, team);
  const timer = teamPickTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    teamPickTimers.delete(key);
  }
}

function scheduleTeamPickTimer(code: string, team: RetakeTeamId, deadline: number): void {
  clearTeamPickTimer(code, team);
  const delay = Math.max(0, deadline - Date.now());
  const timer = setTimeout(() => teamPickTimeout(code, team), delay);
  timer.unref();
  teamPickTimers.set(teamTimerKey(code, team), timer);
}

// Fires when a map vote's 30s window elapses without everyone voting —
// resolves using whichever votes exist (most-voted wins, ties broken
// randomly), which also correctly handles zero votes: every candidate ties
// at 0, so the existing tie-break just picks one at random.
function mapVoteTimeout(code: string): void {
  mapVoteTimers.delete(code);
  const session = getSessionRow(code);
  if (!session || session.status !== "map_vote") return;

  const candidates: string[] = session.map_candidates ? JSON.parse(session.map_candidates) : [];
  if (candidates.length === 0) return;

  const votes: Record<string, string> = JSON.parse(session.map_votes || "{}");
  const players = getPlayerRows(code);
  try {
    resolveMapVote(code, candidates, players, votes);
    emitRetakeUpdate(code);
  } catch (err) {
    console.error(`Map vote timeout resolution failed for ${code}:`, err);
  }
}

// Fires when a team's 30s pick window elapses — locks in a random one of
// the current turn player's two offered agents on their behalf.
function teamPickTimeout(code: string, team: RetakeTeamId): void {
  teamPickTimers.delete(teamTimerKey(code, team));
  const session = getSessionRow(code);
  if (!session || session.status !== "drafting") return;

  const draft = getTeamDraftRow(code, team);
  if (!draft) return;

  const turnOrder = JSON.parse(draft.turn_order ?? "[]") as string[];
  const currentPlayerId = turnOrder[draft.current_turn_index];
  if (!currentPlayerId) return;

  const choices = JSON.parse(draft.current_choices ?? "[]") as string[];
  if (choices.length === 0) return;

  const agentId = sampleN(choices, 1)[0];
  try {
    applyRetakePick(session, team, currentPlayerId, agentId);
    emitRetakeUpdate(code);
  } catch (err) {
    console.error(`Auto-pick failed for retake session ${code} team ${team}:`, err);
  }
}

export function resumeTimers(): void {
  const voteRows = db
    .prepare(
      "SELECT code, map_vote_deadline FROM retake_sessions WHERE status = 'map_vote' AND map_vote_deadline IS NOT NULL"
    )
    .all() as { code: string; map_vote_deadline: number }[];
  for (const row of voteRows) {
    scheduleMapVoteTimer(row.code, row.map_vote_deadline);
  }

  const pickRows = db
    .prepare(
      `SELECT rtd.session_code AS code, rtd.team, rtd.pick_deadline
       FROM retake_team_draft rtd
       JOIN retake_sessions rs ON rs.code = rtd.session_code
       WHERE rs.status = 'drafting' AND rtd.pick_deadline IS NOT NULL`
    )
    .all() as { code: string; team: RetakeTeamId; pick_deadline: number }[];
  for (const row of pickRows) {
    scheduleTeamPickTimer(row.code, row.team, row.pick_deadline);
  }
}

function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new ApiError(400, "Name is required.");
  if (name.length > 24) throw new ApiError(400, "Name must be 24 characters or fewer.");
  return name;
}

function toPlayerPublic(
  p: RetakePlayerRow,
  hostPlayerId: string | null,
  canSeeAgent: boolean
): RetakePlayerPublic {
  return {
    id: p.id,
    name: p.name,
    joinOrder: p.join_order,
    isHost: p.id === hostPlayerId,
    team: p.team,
    hasPicked: !!p.assigned_agent,
    assignedAgent: canSeeAgent && p.assigned_agent ? getAgent(p.assigned_agent) ?? null : null,
  };
}

function toTeamPublic(
  code: string,
  team: RetakeTeamId,
  teamPlayers: RetakePlayerRow[],
  hostPlayerId: string | null,
  visible: boolean
): RetakeTeamPublic | null {
  if (teamPlayers.length === 0) return null;

  const draft = getTeamDraftRow(code, team);
  const turnOrder: string[] | null = draft?.turn_order ? JSON.parse(draft.turn_order) : null;
  const currentChoiceIds: string[] | null =
    visible && draft?.current_choices ? JSON.parse(draft.current_choices) : null;
  const currentTurnPlayerId =
    visible && turnOrder ? turnOrder[draft!.current_turn_index] ?? null : null;

  return {
    id: team,
    players: teamPlayers.map((p) => toPlayerPublic(p, hostPlayerId, visible)),
    currentTurnPlayerId,
    currentChoices: currentChoiceIds
      ? currentChoiceIds.map((id) => getAgent(id)).filter((a): a is NonNullable<typeof a> => !!a)
      : null,
    pickDeadline: visible ? draft?.pick_deadline ?? null : null,
    done: teamPlayers.length === RETAKE_PLAYERS_PER_TEAM && teamPlayers.every((p) => p.assigned_agent),
  };
}

function getHistoryRows(code: string): RetakeHistoryRow[] {
  return db
    .prepare("SELECT * FROM retake_history WHERE session_code = ? ORDER BY round ASC")
    .all(code) as RetakeHistoryRow[];
}

function toPublicHistory(code: string, players: RetakePlayerRow[]): RetakeDraftHistoryEntry[] {
  const nameById = new Map(players.map((p) => [p.id, p.name]));
  return getHistoryRows(code)
    .map((row) => {
      const map = getMap(row.map);
      if (!map) return null;
      const results = JSON.parse(row.results) as { playerId: string; team: RetakeTeamId; agentId: string }[];
      return {
        round: row.round,
        completedAt: row.completed_at,
        map,
        results: results
          .map((r) => {
            const agent = getAgent(r.agentId);
            if (!agent) return null;
            return { playerId: r.playerId, playerName: nameById.get(r.playerId) ?? "Unknown", team: r.team, agent };
          })
          .filter((r): r is NonNullable<typeof r> => !!r),
      };
    })
    .filter((r): r is NonNullable<typeof r> => !!r);
}

function getStateForViewer(code: string, viewerPlayerId: string | null): RetakeSessionState {
  const session = requireSession(code);
  const players = getPlayerRows(code);
  const viewer = players.find((p) => p.id === viewerPlayerId) ?? null;
  const viewerTeam = viewer?.team ?? null;
  const revealAll = session.status === "complete";

  const teamAPlayers = players.filter((p) => p.team === "A");
  const teamBPlayers = players.filter((p) => p.team === "B");

  const teamA = toTeamPublic(code, "A", teamAPlayers, session.host_player_id, revealAll || viewerTeam === "A");
  const teamB = toTeamPublic(code, "B", teamBPlayers, session.host_player_id, revealAll || viewerTeam === "B");

  const candidates: string[] | null = session.map_candidates ? JSON.parse(session.map_candidates) : null;
  const votes: Record<string, string> = JSON.parse(session.map_votes || "{}");
  const resolved = !!session.chosen_map;

  const mapVote = candidates
    ? {
        candidates: candidates.map((id) => getMap(id)).filter((m): m is NonNullable<typeof m> => !!m),
        votedPlayerIds: Object.keys(votes),
        myVote: (viewerPlayerId && votes[viewerPlayerId]) || null,
        chosenMap: session.chosen_map ? getMap(session.chosen_map) ?? null : null,
        tally: resolved
          ? candidates.reduce<Record<string, number>>((acc, id) => {
              acc[id] = Object.values(votes).filter((v) => v === id).length;
              return acc;
            }, {})
          : null,
        voteDeadline: session.map_vote_deadline,
      }
    : null;

  return {
    code: session.code,
    status: session.status,
    hostPlayerId: session.host_player_id,
    requiredPlayers: RETAKE_REQUIRED_PLAYERS,
    players: players.map((p) => toPlayerPublic(p, session.host_player_id, true)),
    teamA,
    teamB,
    mapVote,
    history: toPublicHistory(code, players),
  };
}

function publishAndReturn(code: string, viewerPlayerId: string): RetakeSessionState {
  const state = getStateForViewer(code, viewerPlayerId);
  emitRetakeUpdate(code);
  return state;
}

export function createSession(
  hostName: string
): { code: string; playerId: string; token: string; state: RetakeSessionState } {
  const name = normalizeName(hostName);
  const code = generateSessionCode();
  const playerId = randomId();
  const token = randomToken();
  const now = Date.now();

  db.transaction(() => {
    db.prepare(
      `INSERT INTO retake_sessions (code, status, host_player_id, map_candidates, map_votes, chosen_map, created_at)
       VALUES (?, 'waiting', ?, NULL, '{}', NULL, ?)`
    ).run(code, playerId, now);
    db.prepare(
      `INSERT INTO retake_players (id, session_code, name, token, join_order, team, assigned_agent, created_at)
       VALUES (?, ?, ?, ?, 0, NULL, NULL, ?)`
    ).run(playerId, code, name, token, now);
  })();

  return { code, playerId, token, state: getStateForViewer(code, playerId) };
}

export function joinSession(
  code: string,
  rawName: string
): { playerId: string; token: string; state: RetakeSessionState } {
  const session = requireSession(code);
  if (session.status !== "waiting") {
    throw new ApiError(409, "This session already has its 6 players and has moved on to team setup.");
  }

  const name = normalizeName(rawName);
  const players = getPlayerRows(code);

  if (players.length >= RETAKE_REQUIRED_PLAYERS) {
    throw new ApiError(409, `This session already has all ${RETAKE_REQUIRED_PLAYERS} players.`);
  }
  if (players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
    throw new ApiError(409, "Someone in this session already used that name.");
  }

  const playerId = randomId();
  const token = randomToken();
  const now = Date.now();
  const willBeFull = players.length + 1 === RETAKE_REQUIRED_PLAYERS;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO retake_players (id, session_code, name, token, join_order, team, assigned_agent, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, ?)`
    ).run(playerId, code, name, token, players.length, now);
    if (willBeFull) {
      db.prepare("UPDATE retake_sessions SET status = 'teams' WHERE code = ?").run(code);
    }
  })();

  return { playerId, token, state: publishAndReturn(code, playerId) };
}

export function getState(code: string, playerId: string, token: string): RetakeSessionState {
  requireSession(code);
  const player = requirePlayer(code, playerId, token);
  return getStateForViewer(code, player.id);
}

export function assignTeam(
  code: string,
  playerId: string,
  token: string,
  targetPlayerId: string,
  team: RetakeTeamId | null
): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);
  requireHost(session, player);

  if (session.status !== "teams") {
    throw new ApiError(409, "Teams can only be changed during the team-assignment phase.");
  }
  if (team !== "A" && team !== "B" && team !== null) {
    throw new ApiError(400, "Invalid team.");
  }

  const players = getPlayerRows(code);
  const target = players.find((p) => p.id === targetPlayerId);
  if (!target) throw new ApiError(404, "Player not found in this session.");

  if (team) {
    const currentOnTeam = players.filter((p) => p.team === team && p.id !== target.id).length;
    if (currentOnTeam >= RETAKE_PLAYERS_PER_TEAM) {
      throw new ApiError(409, `Team ${team} already has ${RETAKE_PLAYERS_PER_TEAM} players.`);
    }
  }

  db.prepare("UPDATE retake_players SET team = ? WHERE id = ?").run(team, target.id);
  return publishAndReturn(code, player.id);
}

export function randomizeTeams(code: string, playerId: string, token: string): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);
  requireHost(session, player);

  if (session.status !== "teams") {
    throw new ApiError(409, "Teams can only be changed during the team-assignment phase.");
  }

  const players = getPlayerRows(code);
  const shuffled = shuffle(players.map((p) => p.id));
  const teamA = shuffled.slice(0, RETAKE_PLAYERS_PER_TEAM);

  db.transaction(() => {
    const update = db.prepare("UPDATE retake_players SET team = ? WHERE id = ?");
    for (const id of shuffled) {
      update.run(teamA.includes(id) ? "A" : "B", id);
    }
  })();

  return publishAndReturn(code, player.id);
}

export function confirmTeams(code: string, playerId: string, token: string): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);
  requireHost(session, player);

  if (session.status !== "teams") {
    throw new ApiError(409, "Teams have already been confirmed.");
  }

  const players = getPlayerRows(code);
  const teamACount = players.filter((p) => p.team === "A").length;
  const teamBCount = players.filter((p) => p.team === "B").length;
  if (teamACount !== RETAKE_PLAYERS_PER_TEAM || teamBCount !== RETAKE_PLAYERS_PER_TEAM) {
    throw new ApiError(409, `Both teams need exactly ${RETAKE_PLAYERS_PER_TEAM} players before you can continue.`);
  }

  const candidates = sampleN(allMapIds(), RETAKE_MAP_VOTE_CANDIDATES);
  const deadline = Date.now() + MAP_VOTE_TIMEOUT_MS;

  db.prepare(
    "UPDATE retake_sessions SET status = 'map_vote', map_candidates = ?, map_votes = '{}', chosen_map = NULL, map_vote_deadline = ? WHERE code = ?"
  ).run(JSON.stringify(candidates), deadline, code);

  scheduleMapVoteTimer(code, deadline);

  return publishAndReturn(code, player.id);
}

function beginTeamDraft(code: string, team: RetakeTeamId, teamPlayerIds: string[]): void {
  const turnOrder = shuffle(teamPlayerIds);
  const pool = allAgentIds();
  const firstChoices = sampleN(pool, 2);
  const deadline = Date.now() + PICK_TIMEOUT_MS;

  db.prepare(
    `INSERT INTO retake_team_draft (session_code, team, turn_order, current_turn_index, agent_pool, current_choices, pick_deadline)
     VALUES (?, ?, ?, 0, ?, ?, ?)
     ON CONFLICT (session_code, team) DO UPDATE SET
       turn_order = excluded.turn_order,
       current_turn_index = 0,
       agent_pool = excluded.agent_pool,
       current_choices = excluded.current_choices,
       pick_deadline = excluded.pick_deadline`
  ).run(code, team, JSON.stringify(turnOrder), JSON.stringify(pool), JSON.stringify(firstChoices), deadline);

  scheduleTeamPickTimer(code, team, deadline);
}

// Shared by voteMap (all 6 voted) and mapVoteTimeout (30s elapsed without
// everyone voting) — tallies whatever votes exist, picks a winner (ties,
// including an all-0 tie when nobody voted, broken randomly), and kicks off
// both teams' drafts.
function resolveMapVote(
  code: string,
  candidates: string[],
  players: RetakePlayerRow[],
  votes: Record<string, string>
): void {
  const tally = candidates.reduce<Record<string, number>>((acc, id) => {
    acc[id] = Object.values(votes).filter((v) => v === id).length;
    return acc;
  }, {});
  const maxVotes = Math.max(...Object.values(tally));
  const winners = candidates.filter((id) => tally[id] === maxVotes);
  const chosenMap = winners.length === 1 ? winners[0] : sampleN(winners, 1)[0];

  db.transaction(() => {
    db.prepare(
      "UPDATE retake_sessions SET map_votes = ?, chosen_map = ?, status = 'drafting', map_vote_deadline = NULL WHERE code = ?"
    ).run(JSON.stringify(votes), chosenMap, code);

    beginTeamDraft(code, "A", players.filter((p) => p.team === "A").map((p) => p.id));
    beginTeamDraft(code, "B", players.filter((p) => p.team === "B").map((p) => p.id));
  })();

  clearMapVoteTimer(code);
}

export function voteMap(code: string, playerId: string, token: string, mapId: string): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);

  if (session.status !== "map_vote") {
    throw new ApiError(409, "Map voting isn't open right now.");
  }

  const candidates: string[] = session.map_candidates ? JSON.parse(session.map_candidates) : [];
  if (!candidates.includes(mapId)) {
    throw new ApiError(400, "That map isn't one of the current options.");
  }

  const votes: Record<string, string> = JSON.parse(session.map_votes || "{}");
  votes[player.id] = mapId;

  const players = getPlayerRows(code);
  const allVoted = players.every((p) => votes[p.id]);

  if (allVoted) {
    resolveMapVote(code, candidates, players, votes);
  } else {
    db.prepare("UPDATE retake_sessions SET map_votes = ? WHERE code = ?").run(JSON.stringify(votes), code);
  }

  return publishAndReturn(code, player.id);
}

export function rerollDraft(code: string, playerId: string, token: string): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);
  requireHost(session, player);

  if (session.status !== "complete") {
    throw new ApiError(409, "You can only reroll once a draft is complete.");
  }
  if (!session.chosen_map) {
    throw new ApiError(409, "Nothing to reroll yet.");
  }

  const players = getPlayerRows(code);
  const nextRound = getHistoryRows(code).length + 1;
  const results = players.map((p) => ({ playerId: p.id, team: p.team, agentId: p.assigned_agent }));

  db.transaction(() => {
    db.prepare(
      "INSERT INTO retake_history (session_code, round, completed_at, map, results) VALUES (?, ?, ?, ?, ?)"
    ).run(code, nextRound, Date.now(), session.chosen_map, JSON.stringify(results));

    db.prepare("UPDATE retake_players SET team = NULL, assigned_agent = NULL WHERE session_code = ?").run(code);
    db.prepare("DELETE FROM retake_team_draft WHERE session_code = ?").run(code);
    db.prepare(
      "UPDATE retake_sessions SET status = 'teams', map_candidates = NULL, map_votes = '{}', chosen_map = NULL, map_vote_deadline = NULL WHERE code = ?"
    ).run(code);
  })();

  // Deleting the team_draft rows doesn't cancel any pending in-memory
  // timers on its own.
  clearTeamPickTimer(code, "A");
  clearTeamPickTimer(code, "B");
  clearMapVoteTimer(code);

  return publishAndReturn(code, player.id);
}

// Core pick logic, shared by the authenticated public API (pickAgent) and
// the timer-driven auto-pick (teamPickTimeout, which has no player token to
// check — it's the server acting on an already-fresh, already-verified
// session row).
function applyRetakePick(session: RetakeSessionRow, team: RetakeTeamId, playerId: string, agentId: string): void {
  const code = session.code;

  const draft = getTeamDraftRow(code, team);
  if (!draft) throw new ApiError(409, "Your team's draft hasn't started yet.");

  const turnOrder = JSON.parse(draft.turn_order ?? "[]") as string[];
  const currentTurnPlayerId = turnOrder[draft.current_turn_index];
  if (currentTurnPlayerId !== playerId) {
    throw new ApiError(403, "It's not your turn.");
  }

  const currentChoices = JSON.parse(draft.current_choices ?? "[]") as string[];
  if (!currentChoices.includes(agentId)) {
    throw new ApiError(400, "That agent isn't one of your current choices.");
  }

  const pool = (JSON.parse(draft.agent_pool ?? "[]") as string[]).filter((id) => id !== agentId);
  const nextIndex = draft.current_turn_index + 1;
  const teamDone = nextIndex >= turnOrder.length;
  const nextChoices = teamDone ? null : sampleN(pool, 2);
  const nextDeadline = teamDone ? null : Date.now() + PICK_TIMEOUT_MS;

  db.transaction(() => {
    db.prepare("UPDATE retake_players SET assigned_agent = ? WHERE id = ?").run(agentId, playerId);
    db.prepare(
      "UPDATE retake_team_draft SET agent_pool = ?, current_turn_index = ?, current_choices = ?, pick_deadline = ? WHERE session_code = ? AND team = ?"
    ).run(
      JSON.stringify(pool),
      nextIndex,
      nextChoices ? JSON.stringify(nextChoices) : null,
      nextDeadline,
      code,
      team
    );

    const allPlayers = getPlayerRows(code);
    const bothTeamsDone = allPlayers.length === RETAKE_REQUIRED_PLAYERS && allPlayers.every((p) => p.assigned_agent);
    if (bothTeamsDone) {
      db.prepare("UPDATE retake_sessions SET status = 'complete' WHERE code = ?").run(code);
    }
  })();

  if (teamDone || nextDeadline === null) {
    clearTeamPickTimer(code, team);
  } else {
    scheduleTeamPickTimer(code, team, nextDeadline);
  }
}

export function pickAgent(code: string, playerId: string, token: string, agentId: string): RetakeSessionState {
  const session = requireSession(code);
  const player = requirePlayer(code, playerId, token);

  if (session.status !== "drafting") {
    throw new ApiError(409, "The draft isn't active right now.");
  }
  if (!player.team) {
    throw new ApiError(403, "You aren't on a team.");
  }

  applyRetakePick(session, player.team, player.id, agentId);
  return publishAndReturn(code, player.id);
}
