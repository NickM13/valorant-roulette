import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { ApiError } from "./apiError";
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
} from "./constants";
import type {
  CreateRetakeSessionResponse,
  JoinRetakeSessionResponse,
  RetakeDraftHistoryEntry,
  RetakePlayerPublic,
  RetakeSessionState,
  RetakeStatus,
  RetakeTeamId,
  RetakeTeamPublic,
} from "../shared/types";

// One Durable Object instance per 3v3 Retake session, addressed by session
// code (see worker.ts). See ffaSessionDurableObject.ts for the general
// per-session-DO storage pattern this mirrors.

interface SessionRow {
  code: string;
  status: RetakeStatus;
  host_player_id: string | null;
  map_candidates: string | null; // JSON string[]
  map_votes: string; // JSON: { [playerId]: mapId }
  chosen_map: string | null;
  map_vote_deadline: number | null; // epoch ms
  created_at: number;
}

interface PlayerRow {
  id: string;
  name: string;
  token: string;
  join_order: number;
  team: RetakeTeamId | null;
  assigned_agent: string | null;
  created_at: number;
}

interface TeamDraftRow {
  team: RetakeTeamId;
  turn_order: string | null; // JSON string[]
  current_turn_index: number;
  agent_pool: string | null; // JSON string[]
  current_choices: string | null; // JSON string[]
  pick_deadline: number | null; // epoch ms
}

interface HistoryRow {
  id: number;
  round: number;
  completed_at: number;
  map: string;
  results: string; // JSON: { playerId: string; team: RetakeTeamId; agentId: string }[]
}

function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new ApiError(400, "Name is required.");
  if (name.length > 24) throw new ApiError(400, "Name must be 24 characters or fewer.");
  return name;
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body as object, { status });
}

function errorResponse(err: unknown): Response {
  if (err instanceof ApiError) return Response.json({ error: err.message }, { status: err.status });
  console.error(err);
  return Response.json({ error: "Something went wrong." }, { status: 500 });
}

export class RetakeSessionDurableObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session (
        code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        host_player_id TEXT,
        map_candidates TEXT,
        map_votes TEXT NOT NULL DEFAULT '{}',
        chosen_map TEXT,
        map_vote_deadline INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token TEXT NOT NULL,
        join_order INTEGER NOT NULL,
        team TEXT,
        assigned_agent TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS team_draft (
        team TEXT PRIMARY KEY,
        turn_order TEXT,
        current_turn_index INTEGER NOT NULL DEFAULT 0,
        agent_pool TEXT,
        current_choices TEXT,
        pick_deadline INTEGER
      );

      CREATE TABLE IF NOT EXISTS history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
        map TEXT NOT NULL,
        results TEXT NOT NULL
      );
    `);
  }

  // ---- storage helpers (mirror better-sqlite3's .get()/.all()/.run()) ----

  private one<T>(query: string, ...params: unknown[]): T | undefined {
    return (this.ctx.storage.sql.exec(query, ...params).toArray() as unknown as T[])[0];
  }

  private all<T>(query: string, ...params: unknown[]): T[] {
    return this.ctx.storage.sql.exec(query, ...params).toArray() as unknown as T[];
  }

  private run(query: string, ...params: unknown[]): void {
    this.ctx.storage.sql.exec(query, ...params);
  }

  private tx(fn: () => void): void {
    this.ctx.storage.transactionSync(fn);
  }

  // ---- reads ----

  private getSessionRow(): SessionRow | undefined {
    return this.one<SessionRow>("SELECT * FROM session LIMIT 1");
  }

  private requireSession(): SessionRow {
    const row = this.getSessionRow();
    if (!row) throw new ApiError(404, "Session not found.");
    return row;
  }

  private getPlayerRows(): PlayerRow[] {
    return this.all<PlayerRow>("SELECT * FROM players ORDER BY join_order ASC");
  }

  private getTeamDraftRow(team: RetakeTeamId): TeamDraftRow | undefined {
    return this.one<TeamDraftRow>("SELECT * FROM team_draft WHERE team = ?", team);
  }

  private requirePlayer(playerId: string, token: string): PlayerRow {
    const player = this.one<PlayerRow>("SELECT * FROM players WHERE id = ?", playerId);
    if (!player || player.token !== token) {
      throw new ApiError(403, "You are not a recognized player in this session.");
    }
    return player;
  }

  private requireHost(session: SessionRow, player: PlayerRow): void {
    if (session.host_player_id !== player.id) throw new ApiError(403, "Only the host can do that.");
  }

  private getHistoryRows(): HistoryRow[] {
    return this.all<HistoryRow>("SELECT * FROM history ORDER BY round ASC");
  }

  private toPlayerPublic(p: PlayerRow, hostPlayerId: string | null, canSeeAgent: boolean): RetakePlayerPublic {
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

  private toTeamPublic(
    team: RetakeTeamId,
    teamPlayers: PlayerRow[],
    hostPlayerId: string | null,
    visible: boolean
  ): RetakeTeamPublic | null {
    if (teamPlayers.length === 0) return null;

    const draft = this.getTeamDraftRow(team);
    const turnOrder: string[] | null = draft?.turn_order ? JSON.parse(draft.turn_order) : null;
    const currentChoiceIds: string[] | null =
      visible && draft?.current_choices ? JSON.parse(draft.current_choices) : null;
    const currentTurnPlayerId = visible && turnOrder ? turnOrder[draft!.current_turn_index] ?? null : null;

    return {
      id: team,
      players: teamPlayers.map((p) => this.toPlayerPublic(p, hostPlayerId, visible)),
      currentTurnPlayerId,
      currentChoices: currentChoiceIds
        ? currentChoiceIds.map((id) => getAgent(id)).filter((a): a is NonNullable<typeof a> => !!a)
        : null,
      pickDeadline: visible ? draft?.pick_deadline ?? null : null,
      done: teamPlayers.length === RETAKE_PLAYERS_PER_TEAM && teamPlayers.every((p) => p.assigned_agent),
    };
  }

  private toPublicHistory(players: PlayerRow[]): RetakeDraftHistoryEntry[] {
    const nameById = new Map(players.map((p) => [p.id, p.name]));
    return this.getHistoryRows()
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

  private getStateForViewer(viewerPlayerId: string | null): RetakeSessionState {
    const session = this.requireSession();
    const players = this.getPlayerRows();
    const viewer = players.find((p) => p.id === viewerPlayerId) ?? null;
    const viewerTeam = viewer?.team ?? null;
    const revealAll = session.status === "complete";

    const teamAPlayers = players.filter((p) => p.team === "A");
    const teamBPlayers = players.filter((p) => p.team === "B");

    const teamA = this.toTeamPublic("A", teamAPlayers, session.host_player_id, revealAll || viewerTeam === "A");
    const teamB = this.toTeamPublic("B", teamBPlayers, session.host_player_id, revealAll || viewerTeam === "B");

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
      players: players.map((p) => this.toPlayerPublic(p, session.host_player_id, true)),
      teamA,
      teamB,
      mapVote,
      history: this.toPublicHistory(players),
    };
  }

  // ---- broadcast ----

  // Retake state is redacted per-viewer (blind picks between teams), so
  // unlike the FFA DO there's no single precomputed state to fan out — every
  // subscribed socket gets its own recomputed, permission-checked push.
  private sendStateTo(ws: WebSocket, playerId: string, token: string): void {
    try {
      this.requireSession();
      this.requirePlayer(playerId, token);
      ws.send(JSON.stringify({ event: "retake:update", args: [this.getStateForViewer(playerId)] }));
    } catch (err) {
      if (err instanceof ApiError) ws.send(JSON.stringify({ event: "retake:error", args: [err.message] }));
    }
  }

  private broadcastAll(): void {
    for (const ws of this.ctx.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as { playerId?: string; token?: string } | null;
      if (!attachment?.playerId) continue;
      this.sendStateTo(ws, attachment.playerId, attachment.token ?? "");
    }
  }

  private publishAndReturn(viewerPlayerId: string): RetakeSessionState {
    const state = this.getStateForViewer(viewerPlayerId);
    this.broadcastAll();
    return state;
  }

  // ---- alarm scheduling ----

  // Up to three deadlines can be pending at once (map vote, or both teams'
  // pick timers running concurrently) but a DO only has one alarm — so this
  // always reschedules for whichever is soonest, and alarm() below resolves
  // every deadline that has actually passed each time it fires.
  private async rescheduleAlarm(): Promise<void> {
    const session = this.getSessionRow();
    const deadlines: number[] = [];

    if (session?.status === "map_vote" && session.map_vote_deadline != null) {
      deadlines.push(session.map_vote_deadline);
    }
    if (session?.status === "drafting") {
      for (const team of ["A", "B"] as const) {
        const deadline = this.getTeamDraftRow(team)?.pick_deadline;
        if (deadline != null) deadlines.push(deadline);
      }
    }

    if (deadlines.length === 0) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(Math.min(...deadlines));
    }
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const session = this.getSessionRow();
    if (!session) return;

    if (session.status === "map_vote" && session.map_vote_deadline != null && session.map_vote_deadline <= now) {
      this.mapVoteTimeout();
    }

    if (this.getSessionRow()?.status === "drafting") {
      for (const team of ["A", "B"] as const) {
        const deadline = this.getTeamDraftRow(team)?.pick_deadline;
        if (deadline != null && deadline <= now) this.teamPickTimeout(team);
      }
    }

    await this.rescheduleAlarm();
  }

  // ---- mutations ----

  private createSession(payload: { code?: unknown; name?: unknown }): CreateRetakeSessionResponse {
    if (this.getSessionRow()) throw new ApiError(409, "Session code already in use.");

    const code = String(payload.code ?? "").toUpperCase();
    const name = normalizeName(payload.name);
    const playerId = randomId();
    const token = randomToken();
    const now = Date.now();

    this.tx(() => {
      this.run(
        `INSERT INTO session (code, status, host_player_id, map_candidates, map_votes, chosen_map, created_at)
         VALUES (?, 'waiting', ?, NULL, '{}', NULL, ?)`,
        code,
        playerId,
        now
      );
      this.run(
        `INSERT INTO players (id, name, token, join_order, team, assigned_agent, created_at)
         VALUES (?, ?, ?, 0, NULL, NULL, ?)`,
        playerId,
        name,
        token,
        now
      );
    });

    return { code, playerId, token, state: this.getStateForViewer(playerId) };
  }

  private joinSession(rawName: unknown): JoinRetakeSessionResponse {
    const session = this.requireSession();
    if (session.status !== "waiting") {
      throw new ApiError(409, "This session already has its 6 players and has moved on to team setup.");
    }

    const name = normalizeName(rawName);
    const players = this.getPlayerRows();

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

    this.tx(() => {
      this.run(
        `INSERT INTO players (id, name, token, join_order, team, assigned_agent, created_at)
         VALUES (?, ?, ?, ?, NULL, NULL, ?)`,
        playerId,
        name,
        token,
        players.length,
        now
      );
      if (willBeFull) this.run("UPDATE session SET status = 'teams'");
    });

    return { playerId, token, state: this.publishAndReturn(playerId) };
  }

  private assignTeam(
    playerId: string,
    token: string,
    targetPlayerId: string,
    team: RetakeTeamId | null
  ): RetakeSessionState {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);
    this.requireHost(session, player);

    if (session.status !== "teams") throw new ApiError(409, "Teams can only be changed during the team-assignment phase.");
    if (team !== "A" && team !== "B" && team !== null) throw new ApiError(400, "Invalid team.");

    const players = this.getPlayerRows();
    const target = players.find((p) => p.id === targetPlayerId);
    if (!target) throw new ApiError(404, "Player not found in this session.");

    if (team) {
      const currentOnTeam = players.filter((p) => p.team === team && p.id !== target.id).length;
      if (currentOnTeam >= RETAKE_PLAYERS_PER_TEAM) {
        throw new ApiError(409, `Team ${team} already has ${RETAKE_PLAYERS_PER_TEAM} players.`);
      }
    }

    this.run("UPDATE players SET team = ? WHERE id = ?", team, target.id);
    return this.publishAndReturn(player.id);
  }

  private randomizeTeams(playerId: string, token: string): RetakeSessionState {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);
    this.requireHost(session, player);

    if (session.status !== "teams") throw new ApiError(409, "Teams can only be changed during the team-assignment phase.");

    const players = this.getPlayerRows();
    const shuffled = shuffle(players.map((p) => p.id));
    const teamA = shuffled.slice(0, RETAKE_PLAYERS_PER_TEAM);

    this.tx(() => {
      for (const id of shuffled) {
        this.run("UPDATE players SET team = ? WHERE id = ?", teamA.includes(id) ? "A" : "B", id);
      }
    });

    return this.publishAndReturn(player.id);
  }

  private async confirmTeams(playerId: string, token: string): Promise<RetakeSessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);
    this.requireHost(session, player);

    if (session.status !== "teams") throw new ApiError(409, "Teams have already been confirmed.");

    const players = this.getPlayerRows();
    const teamACount = players.filter((p) => p.team === "A").length;
    const teamBCount = players.filter((p) => p.team === "B").length;
    if (teamACount !== RETAKE_PLAYERS_PER_TEAM || teamBCount !== RETAKE_PLAYERS_PER_TEAM) {
      throw new ApiError(409, `Both teams need exactly ${RETAKE_PLAYERS_PER_TEAM} players before you can continue.`);
    }

    const candidates = sampleN(allMapIds(), RETAKE_MAP_VOTE_CANDIDATES);
    const deadline = Date.now() + MAP_VOTE_TIMEOUT_MS;

    this.run(
      "UPDATE session SET status = 'map_vote', map_candidates = ?, map_votes = '{}', chosen_map = NULL, map_vote_deadline = ?",
      JSON.stringify(candidates),
      deadline
    );

    await this.rescheduleAlarm();

    return this.publishAndReturn(player.id);
  }

  private beginTeamDraft(team: RetakeTeamId, teamPlayerIds: string[]): void {
    const turnOrder = shuffle(teamPlayerIds);
    const pool = allAgentIds();
    const firstChoices = sampleN(pool, 2);
    const deadline = Date.now() + PICK_TIMEOUT_MS;

    this.run(
      `INSERT INTO team_draft (team, turn_order, current_turn_index, agent_pool, current_choices, pick_deadline)
       VALUES (?, ?, 0, ?, ?, ?)
       ON CONFLICT (team) DO UPDATE SET
         turn_order = excluded.turn_order,
         current_turn_index = 0,
         agent_pool = excluded.agent_pool,
         current_choices = excluded.current_choices,
         pick_deadline = excluded.pick_deadline`,
      team,
      JSON.stringify(turnOrder),
      JSON.stringify(pool),
      JSON.stringify(firstChoices),
      deadline
    );
  }

  // Shared by voteMap (all 6 voted) and mapVoteTimeout (30s elapsed without
  // everyone voting) — tallies whatever votes exist, picks a winner (ties,
  // including an all-0 tie when nobody voted, broken randomly), and kicks off
  // both teams' drafts.
  private resolveMapVote(candidates: string[], players: PlayerRow[], votes: Record<string, string>): void {
    const tally = candidates.reduce<Record<string, number>>((acc, id) => {
      acc[id] = Object.values(votes).filter((v) => v === id).length;
      return acc;
    }, {});
    const maxVotes = Math.max(...Object.values(tally));
    const winners = candidates.filter((id) => tally[id] === maxVotes);
    const chosenMap = winners.length === 1 ? winners[0] : sampleN(winners, 1)[0];

    this.tx(() => {
      this.run(
        "UPDATE session SET map_votes = ?, chosen_map = ?, status = 'drafting', map_vote_deadline = NULL",
        JSON.stringify(votes),
        chosenMap
      );
      this.beginTeamDraft("A", players.filter((p) => p.team === "A").map((p) => p.id));
      this.beginTeamDraft("B", players.filter((p) => p.team === "B").map((p) => p.id));
    });
  }

  private async voteMap(playerId: string, token: string, mapId: string): Promise<RetakeSessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);

    if (session.status !== "map_vote") throw new ApiError(409, "Map voting isn't open right now.");

    const candidates: string[] = session.map_candidates ? JSON.parse(session.map_candidates) : [];
    if (!candidates.includes(mapId)) throw new ApiError(400, "That map isn't one of the current options.");

    const votes: Record<string, string> = JSON.parse(session.map_votes || "{}");
    votes[player.id] = mapId;

    const players = this.getPlayerRows();
    const allVoted = players.every((p) => votes[p.id]);

    if (allVoted) {
      this.resolveMapVote(candidates, players, votes);
    } else {
      this.run("UPDATE session SET map_votes = ?", JSON.stringify(votes));
    }

    await this.rescheduleAlarm();

    return this.publishAndReturn(player.id);
  }

  private mapVoteTimeout(): void {
    const session = this.getSessionRow();
    if (!session || session.status !== "map_vote") return;

    const candidates: string[] = session.map_candidates ? JSON.parse(session.map_candidates) : [];
    if (candidates.length === 0) return;

    const votes: Record<string, string> = JSON.parse(session.map_votes || "{}");
    const players = this.getPlayerRows();
    try {
      this.resolveMapVote(candidates, players, votes);
      this.broadcastAll();
    } catch (err) {
      console.error("Map vote timeout resolution failed:", err);
    }
  }

  private async rerollDraft(playerId: string, token: string): Promise<RetakeSessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);
    this.requireHost(session, player);

    if (session.status !== "complete") throw new ApiError(409, "You can only reroll once a draft is complete.");
    if (!session.chosen_map) throw new ApiError(409, "Nothing to reroll yet.");

    const players = this.getPlayerRows();
    const nextRound = this.getHistoryRows().length + 1;
    const results = players.map((p) => ({ playerId: p.id, team: p.team, agentId: p.assigned_agent }));

    this.tx(() => {
      this.run(
        "INSERT INTO history (round, completed_at, map, results) VALUES (?, ?, ?, ?)",
        nextRound,
        Date.now(),
        session.chosen_map,
        JSON.stringify(results)
      );
      this.run("UPDATE players SET team = NULL, assigned_agent = NULL");
      this.run("DELETE FROM team_draft");
      this.run(
        "UPDATE session SET status = 'teams', map_candidates = NULL, map_votes = '{}', chosen_map = NULL, map_vote_deadline = NULL"
      );
    });

    await this.rescheduleAlarm();

    return this.publishAndReturn(player.id);
  }

  // Shared by the authenticated public API (pickAgent) and the alarm-driven
  // teamPickTimeout — the timeout path has no player token to check, it's
  // the server acting on an already-fresh, already-verified session row.
  private applyRetakePick(team: RetakeTeamId, playerId: string, agentId: string): void {
    const draft = this.getTeamDraftRow(team);
    if (!draft) throw new ApiError(409, "Your team's draft hasn't started yet.");

    const turnOrder = JSON.parse(draft.turn_order ?? "[]") as string[];
    const currentTurnPlayerId = turnOrder[draft.current_turn_index];
    if (currentTurnPlayerId !== playerId) throw new ApiError(403, "It's not your turn.");

    const currentChoices = JSON.parse(draft.current_choices ?? "[]") as string[];
    if (!currentChoices.includes(agentId)) throw new ApiError(400, "That agent isn't one of your current choices.");

    const pool = (JSON.parse(draft.agent_pool ?? "[]") as string[]).filter((id) => id !== agentId);
    const nextIndex = draft.current_turn_index + 1;
    const teamDone = nextIndex >= turnOrder.length;
    const nextChoices = teamDone ? null : sampleN(pool, 2);
    const nextDeadline = teamDone ? null : Date.now() + PICK_TIMEOUT_MS;

    this.tx(() => {
      this.run("UPDATE players SET assigned_agent = ? WHERE id = ?", agentId, playerId);
      this.run(
        "UPDATE team_draft SET agent_pool = ?, current_turn_index = ?, current_choices = ?, pick_deadline = ? WHERE team = ?",
        JSON.stringify(pool),
        nextIndex,
        nextChoices ? JSON.stringify(nextChoices) : null,
        nextDeadline,
        team
      );

      const allPlayers = this.getPlayerRows();
      const bothTeamsDone =
        allPlayers.length === RETAKE_REQUIRED_PLAYERS && allPlayers.every((p) => p.assigned_agent);
      if (bothTeamsDone) this.run("UPDATE session SET status = 'complete'");
    });
  }

  private async pickAgent(playerId: string, token: string, agentId: string): Promise<RetakeSessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);

    if (session.status !== "drafting") throw new ApiError(409, "The draft isn't active right now.");
    if (!player.team) throw new ApiError(403, "You aren't on a team.");

    this.applyRetakePick(player.team, player.id, agentId);
    await this.rescheduleAlarm();

    return this.publishAndReturn(player.id);
  }

  private teamPickTimeout(team: RetakeTeamId): void {
    const session = this.getSessionRow();
    if (!session || session.status !== "drafting") return;

    const draft = this.getTeamDraftRow(team);
    if (!draft) return;

    const turnOrder = JSON.parse(draft.turn_order ?? "[]") as string[];
    const currentPlayerId = turnOrder[draft.current_turn_index];
    if (!currentPlayerId) return;

    const choices = JSON.parse(draft.current_choices ?? "[]") as string[];
    if (choices.length === 0) return;

    const agentId = sampleN(choices, 1)[0];
    try {
      this.applyRetakePick(team, currentPlayerId, agentId);
      this.broadcastAll();
    } catch (err) {
      console.error(`Auto-pick failed for team ${team}:`, err);
    }
  }

  // ---- WebSocket (Hibernation API) ----

  private handleWebSocketUpgrade(): Response {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    let parsed: { event?: string; args?: unknown[] };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed.event !== "retake:subscribe") return;

    const [payload] = (parsed.args ?? []) as [{ playerId?: unknown; token?: unknown } | undefined];
    const playerId = String(payload?.playerId ?? "");
    const token = String(payload?.token ?? "");
    // Hibernatable WebSockets can lose their DO instance's in-memory state
    // between messages — serializeAttachment persists this alongside the
    // socket itself so broadcastAll() can recover it after a wake-up.
    ws.serializeAttachment({ playerId, token });
    this.sendStateTo(ws, playerId, token);
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }

  // ---- HTTP ----

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") === "websocket") return this.handleWebSocketUpgrade();

    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    try {
      if (pathname === "/create" && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { code?: unknown; name?: unknown };
        return jsonResponse(this.createSession(body), 201);
      }
      if (pathname.endsWith("/state") && method === "GET") {
        const playerId = url.searchParams.get("playerId") ?? "";
        const token = url.searchParams.get("token") ?? "";
        this.requireSession();
        const player = this.requirePlayer(playerId, token);
        return jsonResponse(this.getStateForViewer(player.id));
      }
      if (pathname.endsWith("/join") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { name?: unknown };
        return jsonResponse(this.joinSession(body.name), 201);
      }
      if (pathname.endsWith("/teams/assign") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          playerId?: string;
          token?: string;
          targetPlayerId?: string;
          team?: RetakeTeamId | null;
        };
        return jsonResponse(
          this.assignTeam(
            String(body.playerId ?? ""),
            String(body.token ?? ""),
            String(body.targetPlayerId ?? ""),
            body.team ?? null
          )
        );
      }
      if (pathname.endsWith("/teams/randomize") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string };
        return jsonResponse(this.randomizeTeams(String(body.playerId ?? ""), String(body.token ?? "")));
      }
      if (pathname.endsWith("/teams/confirm") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string };
        return jsonResponse(await this.confirmTeams(String(body.playerId ?? ""), String(body.token ?? "")));
      }
      if (pathname.endsWith("/vote") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string; mapId?: string };
        return jsonResponse(
          await this.voteMap(String(body.playerId ?? ""), String(body.token ?? ""), String(body.mapId ?? ""))
        );
      }
      if (pathname.endsWith("/reroll") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string };
        return jsonResponse(await this.rerollDraft(String(body.playerId ?? ""), String(body.token ?? "")));
      }
      if (pathname.endsWith("/pick") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          playerId?: string;
          token?: string;
          agentId?: string;
        };
        return jsonResponse(
          await this.pickAgent(String(body.playerId ?? ""), String(body.token ?? ""), String(body.agentId ?? ""))
        );
      }
    } catch (err) {
      return errorResponse(err);
    }

    return new Response("Not found", { status: 404 });
  }
}
