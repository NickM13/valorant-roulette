import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const dataDir = path.join(__dirname, "..", "..", "data");
fs.mkdirSync(dataDir, { recursive: true });

export const db = new Database(path.join(dataDir, "valorant-roulette.db"));
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    code TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'waiting',
    host_player_id TEXT,
    turn_order TEXT,
    current_turn_index INTEGER NOT NULL DEFAULT 0,
    agent_pool TEXT NOT NULL,
    current_choices TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS players (
    id TEXT PRIMARY KEY,
    session_code TEXT NOT NULL REFERENCES sessions(code),
    name TEXT NOT NULL,
    token TEXT NOT NULL,
    join_order INTEGER NOT NULL,
    assigned_agent TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_players_session ON players(session_code);

  CREATE TABLE IF NOT EXISTS draft_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_code TEXT NOT NULL REFERENCES sessions(code),
    round INTEGER NOT NULL,
    completed_at INTEGER NOT NULL,
    results TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_history_session ON draft_history(session_code);

  CREATE TABLE IF NOT EXISTS retake_sessions (
    code TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'waiting',
    host_player_id TEXT,
    map_candidates TEXT,
    map_votes TEXT NOT NULL DEFAULT '{}',
    chosen_map TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS retake_players (
    id TEXT PRIMARY KEY,
    session_code TEXT NOT NULL REFERENCES retake_sessions(code),
    name TEXT NOT NULL,
    token TEXT NOT NULL,
    join_order INTEGER NOT NULL,
    team TEXT,
    assigned_agent TEXT,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_retake_players_session ON retake_players(session_code);

  CREATE TABLE IF NOT EXISTS retake_team_draft (
    session_code TEXT NOT NULL REFERENCES retake_sessions(code),
    team TEXT NOT NULL,
    turn_order TEXT,
    current_turn_index INTEGER NOT NULL DEFAULT 0,
    agent_pool TEXT,
    current_choices TEXT,
    PRIMARY KEY (session_code, team)
  );

  CREATE TABLE IF NOT EXISTS retake_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_code TEXT NOT NULL REFERENCES retake_sessions(code),
    round INTEGER NOT NULL,
    completed_at INTEGER NOT NULL,
    map TEXT NOT NULL,
    results TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_retake_history_session ON retake_history(session_code);
`);

// Simple additive migrations: CREATE TABLE IF NOT EXISTS above only shapes a
// brand-new database, so columns added after the fact need to be patched
// onto whatever table already exists (including this app's own earlier
// installs). Safe to run on every startup — no-ops once the column exists.
function addColumnIfMissing(table: string, column: string, definition: string): void {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!columns.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

addColumnIfMissing("sessions", "pick_deadline", "INTEGER");
addColumnIfMissing("retake_sessions", "map_vote_deadline", "INTEGER");
addColumnIfMissing("retake_team_draft", "pick_deadline", "INTEGER");
