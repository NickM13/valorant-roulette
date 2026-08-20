import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { ApiError } from "./apiError";
import { allAgentIds, getAgent } from "./agents";
import { sampleN, shuffle } from "./random";
import { randomId, randomToken } from "./ids";
import { MAX_PLAYERS, MIN_PLAYERS_TO_START, PICK_TIMEOUT_MS } from "./constants";
import type {
  CreateSessionResponse,
  DraftHistoryEntry,
  JoinSessionResponse,
  PlayerPublic,
  SessionState,
} from "../shared/types";

// One Durable Object instance per FFA draft session, addressed by session
// code (see worker.ts). Storage is this DO's own embedded SQLite database —
// since a DO instance IS one session, there's no session_code column /
// WHERE filtering to do; every table here only ever holds this session's rows.

interface SessionRow {
  code: string;
  status: "waiting" | "active" | "complete";
  host_player_id: string | null;
  turn_order: string | null; // JSON string[]
  current_turn_index: number;
  agent_pool: string; // JSON string[]
  current_choices: string | null; // JSON string[]
  pick_deadline: number | null; // epoch ms
  created_at: number;
}

interface PlayerRow {
  id: string;
  name: string;
  token: string;
  join_order: number;
  assigned_agent: string | null;
  created_at: number;
}

interface HistoryRow {
  id: number;
  round: number;
  completed_at: number;
  results: string; // JSON: { playerId: string; agentId: string }[]
}

function sampleTwo(pool: string[]): string[] {
  return sampleN(pool, 2);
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

export class FfaSessionDurableObject extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS session (
        code TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        host_player_id TEXT,
        turn_order TEXT,
        current_turn_index INTEGER NOT NULL DEFAULT 0,
        agent_pool TEXT NOT NULL,
        current_choices TEXT,
        pick_deadline INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS players (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        token TEXT NOT NULL,
        join_order INTEGER NOT NULL,
        assigned_agent TEXT,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS draft_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        round INTEGER NOT NULL,
        completed_at INTEGER NOT NULL,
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

  private requirePlayer(playerId: string, token: string): PlayerRow {
    const player = this.one<PlayerRow>("SELECT * FROM players WHERE id = ?", playerId);
    if (!player || player.token !== token) {
      throw new ApiError(403, "You are not a recognized player in this session.");
    }
    return player;
  }

  private getHistoryRows(): HistoryRow[] {
    return this.all<HistoryRow>("SELECT * FROM draft_history ORDER BY round ASC");
  }

  private toPublicHistory(players: PlayerRow[]): DraftHistoryEntry[] {
    const nameById = new Map(players.map((p) => [p.id, p.name]));
    return this.getHistoryRows().map((row) => {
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

  private toPublicState(): SessionState {
    const session = this.requireSession();
    const players = this.getPlayerRows();

    const currentChoicesIds: string[] | null = session.current_choices ? JSON.parse(session.current_choices) : null;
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
      pickDeadline: session.status === "active" ? session.pick_deadline : null,
      remainingAgentCount: (JSON.parse(session.agent_pool) as string[]).length,
      history: this.toPublicHistory(players),
    };
  }

  // ---- broadcast ----

  private broadcast(state: SessionState): void {
    const payload = JSON.stringify({ event: "session:update", args: [state] });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(payload);
      } catch {
        // dead socket — hibernation cleans these up on its own
      }
    }
  }

  private publish(): SessionState {
    const state = this.toPublicState();
    this.broadcast(state);
    return state;
  }

  // ---- mutations ----

  private beginRound(playerIds: string[]): number {
    const turnOrder = shuffle(playerIds);
    const pool = allAgentIds();
    const firstChoices = sampleTwo(pool);
    const deadline = Date.now() + PICK_TIMEOUT_MS;

    this.run(
      `UPDATE session SET status = 'active', turn_order = ?, current_turn_index = 0, agent_pool = ?, current_choices = ?, pick_deadline = ?`,
      JSON.stringify(turnOrder),
      JSON.stringify(pool),
      JSON.stringify(firstChoices),
      deadline
    );

    return deadline;
  }

  private createSession(payload: { code?: unknown; name?: unknown }): CreateSessionResponse {
    if (this.getSessionRow()) throw new ApiError(409, "Session code already in use.");

    const code = String(payload.code ?? "").toUpperCase();
    const name = normalizeName(payload.name);
    const playerId = randomId();
    const token = randomToken();
    const now = Date.now();

    this.tx(() => {
      this.run(
        `INSERT INTO session (code, status, host_player_id, turn_order, current_turn_index, agent_pool, current_choices, pick_deadline, created_at)
         VALUES (?, 'waiting', ?, NULL, 0, ?, NULL, NULL, ?)`,
        code,
        playerId,
        JSON.stringify(allAgentIds()),
        now
      );
      this.run(
        `INSERT INTO players (id, name, token, join_order, assigned_agent, created_at) VALUES (?, ?, ?, 0, NULL, ?)`,
        playerId,
        name,
        token,
        now
      );
    });

    return { code, playerId, token, state: this.toPublicState() };
  }

  private joinSession(rawName: unknown): JoinSessionResponse {
    const session = this.requireSession();
    if (session.status !== "waiting") throw new ApiError(409, "This session has already started.");

    const name = normalizeName(rawName);
    const players = this.getPlayerRows();

    if (players.length >= MAX_PLAYERS) {
      throw new ApiError(409, `This session already has the maximum of ${MAX_PLAYERS} players.`);
    }
    if (players.some((p) => p.name.toLowerCase() === name.toLowerCase())) {
      throw new ApiError(409, "Someone in this session already used that name.");
    }

    const playerId = randomId();
    const token = randomToken();
    const now = Date.now();

    this.run(
      `INSERT INTO players (id, name, token, join_order, assigned_agent, created_at) VALUES (?, ?, ?, ?, NULL, ?)`,
      playerId,
      name,
      token,
      players.length,
      now
    );

    return { playerId, token, state: this.publish() };
  }

  private async startDraft(playerId: string, token: string): Promise<SessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);

    if (session.host_player_id !== player.id) throw new ApiError(403, "Only the host can start the draft.");
    if (session.status !== "waiting") throw new ApiError(409, "This session has already started.");

    const players = this.getPlayerRows();
    if (players.length < MIN_PLAYERS_TO_START) {
      throw new ApiError(409, `Need at least ${MIN_PLAYERS_TO_START} players to start.`);
    }

    const deadline = this.beginRound(players.map((p) => p.id));
    await this.ctx.storage.setAlarm(deadline);

    return this.publish();
  }

  private async restartDraft(playerId: string, token: string): Promise<SessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);

    if (session.host_player_id !== player.id) throw new ApiError(403, "Only the host can restart the draft.");
    if (session.status !== "complete") throw new ApiError(409, "The draft isn't finished yet.");

    const players = this.getPlayerRows();
    const nextRound = this.getHistoryRows().length + 1;
    const results = players.map((p) => ({ playerId: p.id, agentId: p.assigned_agent }));

    let deadline = 0;
    this.tx(() => {
      this.run(
        "INSERT INTO draft_history (round, completed_at, results) VALUES (?, ?, ?)",
        nextRound,
        Date.now(),
        JSON.stringify(results)
      );
      this.run("UPDATE players SET assigned_agent = NULL");
      deadline = this.beginRound(players.map((p) => p.id));
    });

    await this.ctx.storage.setAlarm(deadline);

    return this.publish();
  }

  // Shared by the authenticated public API (pickAgent) and the alarm-driven
  // auto-pick — auto-pick has no player token to check, it's the server
  // acting on an already-fresh, already-verified session row.
  private async applyPick(session: SessionRow, playerId: string, agentId: string): Promise<SessionState> {
    if (session.status !== "active") throw new ApiError(409, "The draft is not currently active.");

    const turnOrder = JSON.parse(session.turn_order ?? "[]") as string[];
    const currentTurnPlayerId = turnOrder[session.current_turn_index];
    if (currentTurnPlayerId !== playerId) throw new ApiError(403, "It's not your turn.");

    const currentChoices = JSON.parse(session.current_choices ?? "[]") as string[];
    if (!currentChoices.includes(agentId)) throw new ApiError(400, "That agent isn't one of your current choices.");

    const pool = (JSON.parse(session.agent_pool) as string[]).filter((id) => id !== agentId);
    const nextIndex = session.current_turn_index + 1;
    const isComplete = nextIndex >= turnOrder.length;
    const nextChoices = isComplete ? null : sampleTwo(pool);
    const nextDeadline = isComplete ? null : Date.now() + PICK_TIMEOUT_MS;

    this.tx(() => {
      this.run("UPDATE players SET assigned_agent = ? WHERE id = ?", agentId, playerId);
      this.run(
        `UPDATE session SET agent_pool = ?, current_turn_index = ?, current_choices = ?, status = ?, pick_deadline = ?`,
        JSON.stringify(pool),
        nextIndex,
        nextChoices ? JSON.stringify(nextChoices) : null,
        isComplete ? "complete" : "active",
        nextDeadline
      );
    });

    if (nextDeadline === null) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(nextDeadline);
    }

    return this.publish();
  }

  private async pickAgent(playerId: string, token: string, agentId: string): Promise<SessionState> {
    const session = this.requireSession();
    const player = this.requirePlayer(playerId, token);
    return this.applyPick(session, player.id, agentId);
  }

  // Fires when a player's 30s window elapses without a pick — locks in a
  // random one of their two offered agents on their behalf.
  private async autoPick(session: SessionRow): Promise<void> {
    const turnOrder = JSON.parse(session.turn_order ?? "[]") as string[];
    const currentPlayerId = turnOrder[session.current_turn_index];
    if (!currentPlayerId) return;

    const choices = JSON.parse(session.current_choices ?? "[]") as string[];
    if (choices.length === 0) return;

    const agentId = sampleN(choices, 1)[0];
    try {
      await this.applyPick(session, currentPlayerId, agentId);
    } catch (err) {
      console.error("Auto-pick failed:", err);
    }
  }

  async alarm(): Promise<void> {
    const session = this.getSessionRow();
    if (!session || session.status !== "active" || session.pick_deadline == null) return;
    await this.autoPick(session);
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
    let parsed: { event?: string };
    try {
      parsed = JSON.parse(message);
    } catch {
      return;
    }
    if (parsed.event !== "session:subscribe") return;

    try {
      ws.send(JSON.stringify({ event: "session:update", args: [this.toPublicState()] }));
    } catch (err) {
      if (err instanceof ApiError) ws.send(JSON.stringify({ event: "session:error", args: [err.message] }));
    }
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    ws.close(code, reason);
  }

  // ---- HTTP ----

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") === "websocket") return this.handleWebSocketUpgrade();

    const { pathname } = new URL(request.url);
    const method = request.method;

    try {
      if (pathname === "/create" && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { code?: unknown; name?: unknown };
        return jsonResponse(this.createSession(body), 201);
      }
      if (pathname.endsWith("/state") && method === "GET") {
        return jsonResponse(this.toPublicState());
      }
      if (pathname.endsWith("/join") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { name?: unknown };
        return jsonResponse(this.joinSession(body.name), 201);
      }
      if (pathname.endsWith("/start") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string };
        return jsonResponse(await this.startDraft(String(body.playerId ?? ""), String(body.token ?? "")));
      }
      if (pathname.endsWith("/restart") && method === "POST") {
        const body = (await request.json().catch(() => ({}))) as { playerId?: string; token?: string };
        return jsonResponse(await this.restartDraft(String(body.playerId ?? ""), String(body.token ?? "")));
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
