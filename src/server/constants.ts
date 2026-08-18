export const MAX_PLAYERS = 5;
export const MIN_PLAYERS_TO_START = 2;
export const SESSION_CODE_LENGTH = 6;
// No 0/O/1/I/L — avoids codes that are ambiguous when read aloud or typed.
export const SESSION_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

// 3v3 Retake mode
export const RETAKE_REQUIRED_PLAYERS = 6;
export const RETAKE_PLAYERS_PER_TEAM = 3;
export const RETAKE_MAP_VOTE_CANDIDATES = 3;

// How long a player/team has before an auto-pick kicks in. Overridable via
// env var so tests don't have to wait out the real 30s.
export const PICK_TIMEOUT_MS = Number(process.env.PICK_TIMEOUT_MS) || 30_000;
export const MAP_VOTE_TIMEOUT_MS = Number(process.env.MAP_VOTE_TIMEOUT_MS) || 30_000;
