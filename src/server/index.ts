import path from "node:path";
import http from "node:http";
import express from "express";
import { Server as SocketIOServer } from "socket.io";
import "./db"; // ensures the sqlite file + schema exist before anything else runs
import { sessionsRouter } from "./routes/sessions";
import { attachSocketHandlers } from "./socket";

const app = express();
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer);

const publicDir = path.join(__dirname, "..", "..", "public");

app.use(express.json());
app.use(express.static(publicDir));

app.use("/api/sessions", sessionsRouter);

// Single-page-per-session: the client reads the code out of the URL and
// renders lobby / draft / results from live socket state.
app.get("/s/:code", (_req, res) => {
  res.sendFile(path.join(publicDir, "session.html"));
});

attachSocketHandlers(io);

const PORT = Number(process.env.PORT) || 3000;
httpServer.listen(PORT, () => {
  console.log(`Valorant Roulette listening on http://localhost:${PORT}`);
});
