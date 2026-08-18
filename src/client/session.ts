import { apiPost } from "./api.js";
import { loadIdentity, saveIdentity, type StoredIdentity } from "./storage.js";
import { agentIconImg } from "./icons.js";
import { isSoundEnabled, playTurnChime, primeAudio, setSoundEnabled } from "./sound.js";
import { startCountdown } from "./countdown.js";
import type {
  AgentInfo,
  DraftHistoryEntry,
  JoinSessionResponse,
  PickAgentRequest,
  SessionState,
  StartDraftRequest,
} from "../shared/types";

// socket.io-client is loaded globally via /socket.io/socket.io.js (served by
// the same Express + socket.io server) — no bundler, no npm package needed.
declare const io: (opts?: Record<string, unknown>) => {
  on: (event: string, cb: (...args: any[]) => void) => void;
  emit: (event: string, ...args: any[]) => void;
};

const code = window.location.pathname.split("/").filter(Boolean).pop()!.toUpperCase();

const joinSection = document.querySelector<HTMLElement>("#join-section")!;
const joinForm = document.querySelector<HTMLFormElement>("#join-form")!;
const joinNameInput = document.querySelector<HTMLInputElement>("#join-name")!;
const joinError = document.querySelector<HTMLElement>("#join-error")!;

const appSection = document.querySelector<HTMLElement>("#app-section")!;
const codeLabel = document.querySelector<HTMLElement>("#code-label")!;
const inviteLinkInput = document.querySelector<HTMLInputElement>("#invite-link")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy-link")!;
const copyStatus = document.querySelector<HTMLElement>("#copy-status")!;

const playerList = document.querySelector<HTMLUListElement>("#player-list")!;
const statusMessage = document.querySelector<HTMLElement>("#status-message")!;
const startButton = document.querySelector<HTMLButtonElement>("#start-button")!;
const restartButton = document.querySelector<HTMLButtonElement>("#restart-button")!;
const choicesContainer = document.querySelector<HTMLElement>("#choices")!;
const actionError = document.querySelector<HTMLElement>("#action-error")!;

const historySection = document.querySelector<HTMLElement>("#history-section")!;
const historyList = document.querySelector<HTMLElement>("#history-list")!;

const soundToggle = document.querySelector<HTMLButtonElement>("#sound-toggle")!;
const pickTimer = document.querySelector<HTMLElement>("#pick-timer")!;

inviteLinkInput.value = `${window.location.origin}/s/${code}`;

let identity: StoredIdentity | null = loadIdentity(code);
let latestState: SessionState | null = null;
let wasMyTurn = false;
let stopPickCountdown: () => void = () => {};

function renderSoundToggle(): void {
  const enabled = isSoundEnabled();
  soundToggle.textContent = enabled ? "🔔" : "🔕";
  soundToggle.setAttribute("aria-label", enabled ? "Turn sound on — click to mute" : "Turn sound off — click to unmute");
  soundToggle.title = soundToggle.getAttribute("aria-label")!;
}

soundToggle.addEventListener("click", () => {
  setSoundEnabled(!isSoundEnabled());
  primeAudio();
  renderSoundToggle();
});

renderSoundToggle();

function render(state: SessionState): void {
  latestState = state;
  codeLabel.textContent = state.code;

  playerList.innerHTML = "";
  for (const player of state.players) {
    const li = document.createElement("li");
    li.className = "player-row";
    if (player.id === state.currentTurnPlayerId) li.classList.add("player-row--active");

    const nameSpan = document.createElement("span");
    nameSpan.className = "player-name";
    nameSpan.textContent = player.name;
    if (player.isHost) nameSpan.textContent += " (host)";
    if (player.id === identity?.playerId) nameSpan.textContent += " (you)";
    li.appendChild(nameSpan);

    const agentSpan = document.createElement("span");
    agentSpan.className = "player-agent";
    if (player.assignedAgent) {
      agentSpan.style.color = player.assignedAgent.color;
      agentSpan.appendChild(agentIconImg(player.assignedAgent, "agent-icon agent-icon--small"));
      const label = document.createElement("span");
      label.textContent = player.assignedAgent.name;
      agentSpan.appendChild(label);
    } else if (player.id === state.currentTurnPlayerId && state.currentChoices) {
      state.currentChoices.forEach((choice, index) => {
        if (index > 0) {
          const separator = document.createElement("span");
          separator.className = "choice-separator";
          separator.textContent = "or";
          agentSpan.appendChild(separator);
        }
        agentSpan.appendChild(agentIconImg(choice, "agent-icon agent-icon--small"));
        const label = document.createElement("span");
        label.textContent = choice.name;
        agentSpan.appendChild(label);
      });
    } else if (player.id === state.currentTurnPlayerId) {
      agentSpan.textContent = "picking…";
    } else {
      agentSpan.textContent = "waiting";
    }
    li.appendChild(agentSpan);

    playerList.appendChild(li);
  }

  const isHost = state.hostPlayerId === identity?.playerId;
  const isMyTurn = state.status === "active" && state.currentTurnPlayerId === identity?.playerId;

  if (isMyTurn && !wasMyTurn) playTurnChime();
  wasMyTurn = isMyTurn;

  startButton.classList.toggle("hidden", state.status !== "waiting" || !isHost);
  startButton.disabled = state.players.length < state.minPlayers;

  restartButton.classList.toggle("hidden", state.status !== "complete" || !isHost);
  restartButton.disabled = false;

  choicesContainer.innerHTML = "";
  choicesContainer.classList.toggle("hidden", !isMyTurn || !state.currentChoices);

  if (state.status === "waiting") {
    statusMessage.textContent = isHost
      ? `Waiting for players (${state.players.length}/${state.maxPlayers}). Start whenever you have at least ${state.minPlayers}.`
      : `Waiting for the host to start (${state.players.length}/${state.maxPlayers} joined).`;
  } else if (state.status === "active") {
    const currentPlayer = state.players.find((p) => p.id === state.currentTurnPlayerId);
    if (isMyTurn && state.currentChoices) {
      statusMessage.textContent = "Your turn — pick your agent:";
      for (const agent of state.currentChoices) {
        choicesContainer.appendChild(renderChoiceCard(agent));
      }
    } else {
      statusMessage.textContent = `Waiting on ${currentPlayer?.name ?? "…"} to pick…`;
    }
  } else {
    statusMessage.textContent = "Draft complete! Here's the squad:";
  }

  stopPickCountdown();
  stopPickCountdown = startCountdown(pickTimer, state.pickDeadline, (s) => `⏱ auto-picks in ${s}s`);

  renderHistory(state.history);
}

function renderHistory(history: DraftHistoryEntry[]): void {
  historySection.classList.toggle("hidden", history.length === 0);
  historyList.innerHTML = "";

  for (const entry of history.slice().reverse()) {
    const item = document.createElement("li");
    item.className = "history-entry";

    const heading = document.createElement("div");
    heading.className = "history-heading";
    const when = new Date(entry.completedAt).toLocaleString();
    heading.textContent = `Draft #${entry.round} — ${when}`;
    item.appendChild(heading);

    const resultList = document.createElement("ul");
    resultList.className = "history-results";
    for (const result of entry.results) {
      const resultItem = document.createElement("li");
      const nameSpan = document.createElement("span");
      nameSpan.textContent = result.playerName;
      const agentSpan = document.createElement("span");
      agentSpan.textContent = result.agent.name;
      agentSpan.style.color = result.agent.color;
      resultItem.appendChild(nameSpan);
      resultItem.appendChild(agentSpan);
      resultList.appendChild(resultItem);
    }
    item.appendChild(resultList);

    historyList.appendChild(item);
  }
}

function renderChoiceCard(agent: AgentInfo): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "agent-card";
  button.style.setProperty("--agent-color", agent.color);

  button.appendChild(agentIconImg(agent, "agent-icon agent-icon--large"));

  const roleSpan = document.createElement("span");
  roleSpan.className = "agent-role";
  roleSpan.textContent = agent.role;
  button.appendChild(roleSpan);

  const nameSpan = document.createElement("span");
  nameSpan.className = "agent-name";
  nameSpan.textContent = agent.name;
  button.appendChild(nameSpan);

  button.addEventListener("click", () => pick(agent.id));
  return button;
}

async function pick(agentId: string): Promise<void> {
  if (!identity) return;
  primeAudio();
  actionError.textContent = "";
  const payload: PickAgentRequest = { playerId: identity.playerId, token: identity.token, agentId };
  try {
    await apiPost(`/api/sessions/${code}/pick`, payload);
  } catch (err) {
    actionError.textContent = err instanceof Error ? err.message : "Could not lock in that pick.";
  }
}

startButton.addEventListener("click", async () => {
  if (!identity) return;
  primeAudio();
  actionError.textContent = "";
  startButton.disabled = true;
  const payload: StartDraftRequest = { playerId: identity.playerId, token: identity.token };
  try {
    await apiPost(`/api/sessions/${code}/start`, payload);
  } catch (err) {
    actionError.textContent = err instanceof Error ? err.message : "Could not start the draft.";
    startButton.disabled = false;
  }
});

restartButton.addEventListener("click", async () => {
  if (!identity) return;
  actionError.textContent = "";
  restartButton.disabled = true;
  const payload: StartDraftRequest = { playerId: identity.playerId, token: identity.token };
  try {
    await apiPost(`/api/sessions/${code}/restart`, payload);
  } catch (err) {
    actionError.textContent = err instanceof Error ? err.message : "Could not restart the draft.";
    restartButton.disabled = false;
  }
});

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(inviteLinkInput.value);
    copyStatus.textContent = "Copied!";
    setTimeout(() => (copyStatus.textContent = ""), 1500);
  } catch {
    inviteLinkInput.select();
  }
});

function connectSocket(): void {
  const socket = io();
  socket.on("connect", () => socket.emit("session:subscribe", code));
  socket.on("session:update", (state: SessionState) => render(state));
  socket.on("session:error", (message: string) => {
    statusMessage.textContent = message;
  });
}

function enterApp(): void {
  joinSection.classList.add("hidden");
  appSection.classList.remove("hidden");
  connectSocket();
}

joinForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  primeAudio();
  joinError.textContent = "";
  const submitButton = joinForm.querySelector<HTMLButtonElement>("button[type=submit]")!;
  submitButton.disabled = true;
  try {
    const { playerId, token } = await apiPost<JoinSessionResponse>(`/api/sessions/${code}/join`, {
      name: joinNameInput.value,
    });
    identity = { playerId, token };
    saveIdentity(code, identity);
    enterApp();
  } catch (err) {
    joinError.textContent = err instanceof Error ? err.message : "Could not join session.";
    submitButton.disabled = false;
  }
});

if (identity) {
  enterApp();
} else {
  joinSection.classList.remove("hidden");
}
