# Valorant Roulette

Create a session, send friends the invite link, and draft Valorant agents together. Each turn the current player is offered two random agents and picks one; then it's the next person's turn. Sessions hold up to 5 players.

## Stack

- **Server:** TypeScript + Express + Socket.IO, SQLite (via `better-sqlite3`) for persistence.
- **Client:** Plain HTML/CSS + vanilla TypeScript compiled straight to ES modules — no frontend framework or bundler. Live updates come from Socket.IO (loaded from the same server at `/socket.io/socket.io.js`).

## How it works

1. Someone creates a session with their name and gets a 6-character invite code / link.
2. Friends open the link, enter their name, and land in the lobby (up to 5 people total).
3. The host starts the draft. Turn order is shuffled randomly.
4. On each person's turn, the server offers 2 random agents from the ones nobody has taken yet. They pick one; the other goes back into the pool for future turns. Then it's the next player's turn.
5. Once everyone has picked, the final squad + agents are shown to the whole group.

All session/player state lives in SQLite (`data/valorant-roulette.db`), so it survives a server restart. The full Valorant agent roster (with role and color) is defined in [src/server/agents.ts](src/server/agents.ts) — update that file when Riot adds or removes agents.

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
  client/     Vanilla TS for the two pages (home + session)
  shared/     Type-only definitions shared by server and client
public/       Static HTML/CSS + compiled client JS (public/js, gitignored)
data/         SQLite database file (gitignored)
```
