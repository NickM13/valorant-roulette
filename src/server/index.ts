import path from "node:path";
import http from "node:http";
import express from "express";
import { Server as SocketIOServer } from "socket.io";
import "./db"; // ensures the sqlite file + schema exist before anything else runs
import { sessionsRouter } from "./routes/sessions";
import { retakeRouter } from "./routes/retake";
import { attachSocketHandlers } from "./socket";
import { attachRetakeSocketHandlers } from "./retakeSocket";
import { resumeTimers as resumeSessionTimers } from "./sessionManager";
import { resumeTimers as resumeRetakeTimers } from "./retakeManager";

const app = express();
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer);

const publicDir = path.join(__dirname, "..", "..", "public");

app.use(express.json());
app.use(express.static(publicDir));

app.use("/api/sessions", sessionsRouter);
app.use("/api/retake/sessions", retakeRouter);

// express.static only auto-resolves index.html for "/" itself, not other
// extensionless paths, so the Retake mode's landing page needs its own route.
app.get("/retake", (_req, res) => {
  res.sendFile(path.join(publicDir, "retake.html"));
});

// Single-page-per-session: the client reads the code out of the URL and
// renders lobby / draft / results from live socket state.
app.get("/s/:code", (_req, res) => {
  res.sendFile(path.join(publicDir, "session.html"));
});

// Same pattern for the 3v3 Retake mode.
app.get("/r/:code", (_req, res) => {
  res.sendFile(path.join(publicDir, "retake-session.html"));
});

attachSocketHandlers(io);
attachRetakeSocketHandlers(io);

// Reschedule any pick/vote timers that were still pending when the process
// last stopped (including a dev-mode auto-restart mid-draft) — otherwise a
// turn or vote from before the restart would be stuck forever with no
// auto-resolve.
resumeSessionTimers();
resumeRetakeTimers();

const PORT = Number(process.env.PORT) || 3000;
httpServer.listen(PORT, () => {
  console.log(`Valorant Roulette listening on http://localhost:${PORT}`);
});
