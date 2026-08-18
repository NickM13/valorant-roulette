# Valorant Roulette

Create a session, send friends the invite link, and draft Valorant agents together. Two modes:

- **FFA draft** (up to 5 players): each turn the current player is offered two random agents and picks one; then it's the next person's turn.
- **3v3 Retake mode** (exactly 6 players): the host splits everyone into two teams of 3, the group votes on one of 3 random maps, then both teams independently run the same two-choice draft — blind to each other's picks until both teams finish, then everything is revealed at once.

## Stack

- **Server:** TypeScript + Express + Socket.IO, SQLite (via `better-sqlite3`) for persistence.
- **Client:** Plain HTML/CSS + vanilla TypeScript compiled straight to ES modules — no frontend framework or bundler. Live updates come from Socket.IO (loaded from the same server at `/socket.io/socket.io.js`).

## How the FFA draft works

1. Someone creates a session with their name and gets a 6-character invite code / link.
2. Friends open the link, enter their name, and land in the lobby (up to 5 people total).
3. The host starts the draft. Turn order is shuffled randomly.
4. On each person's turn, the server offers 2 random agents from the ones nobody has taken yet. They pick one; the other goes back into the pool for future turns. Then it's the next player's turn.
5. Once everyone has picked, the final squad + agents are shown to the whole group. The host can start another round afterward — past rounds are kept as a per-session draft history.

## How 3v3 Retake mode works

1. Create a session at `/retake`; friends join the same way via invite link. Capped at exactly 6 — once the 6th joins, it moves into team setup automatically.
2. The host assigns each player to Team A or Team B (a "Randomize" button does it in one click, then the host can still hand-adjust). Both teams' rosters are visible to everyone throughout.
3. Once teams are locked in (3/3), the server draws 3 random maps from the maps Riot has enabled for Retake mode ([src/server/maps.ts](src/server/maps.ts)) and everyone votes. Individual votes stay private — you only see who *has* voted, not what they picked — until all 6 are in, then the winning map (most votes; ties broken randomly) is revealed to the group.
4. Both teams then draft agents independently and concurrently, using the exact same two-random-choices mechanic as the FFA mode, with their own separate 29-agent pool (so duplicate agents across the two teams are fine — only within a team is a repeat blocked).
5. While a team drafts, only that team can see its own live turn order, current choices, and finished picks — the other team sees just a name-level roster and a "picked / not yet" progress count, nothing about *which* agent. The instant **both** teams finish their 3rd pick, everyone gets the full reveal: map + both complete rosters.

This blind-pick requirement is why Retake sessions can't just broadcast one shared state to everyone the way the FFA draft does — `retakeManager.getState(code, viewerPlayerId)` computes a redacted view per viewer, and the Socket.IO layer ([src/server/retakeSocket.ts](src/server/retakeSocket.ts)) pushes a personalized payload to each subscribed socket individually rather than to one shared room.

All session/player state lives in SQLite (`data/valorant-roulette.db`), so it survives a server restart. The full Valorant agent roster (with role and color) is defined in [src/server/agents.ts](src/server/agents.ts) — update that file when Riot adds or removes agents. Same idea for the Retake map pool in `maps.ts`, which tracks Riot's own curated (and still-expanding) list of maps enabled for that mode specifically — not the full standard map roster.

## Development

```bash
npm install
npm run dev
```

This runs the TypeScript server (via `tsx watch`, auto-restarting) and a `tsc --watch` for the client bundle at the same time. The app is served at `http://localhost:3000`.

## Production build

```bash
npm install
npm run build
npm start
```

`npm run build` compiles the client to `public/js/` and the server to `dist/`. `npm start` runs the compiled server.

## Project layout

```
src/
  server/     Express app, Socket.IO wiring, session logic, SQLite access
              (sessionManager.ts = FFA draft, retakeManager.ts = 3v3 mode)
  client/     Vanilla TS, one file per page (home/session for FFA,
              retake-home/retake-session for 3v3)
  shared/     Type-only definitions shared by server and client
public/       Static HTML/CSS + compiled client JS (public/js, gitignored)
              img/agents, img/maps — local icon assets (see below)
data/         SQLite database file (gitignored)
```

Agent and map icons are downloaded once from the public `valorant-api.com` data API and committed as local static files (resized down from their ~1-6MB originals to small icon-sized PNGs) rather than hotlinked at runtime — keeps the app working over a LAN-only invite with no internet dependency, consistent with how the Socket.IO client script is served locally too.
