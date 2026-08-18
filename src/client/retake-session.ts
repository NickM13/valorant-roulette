import { apiPost } from "./api.js";
import { loadIdentity, saveIdentity, type StoredIdentity } from "./storage.js";
import { agentIconImg, mapIconImg } from "./icons.js";
import { isSoundEnabled, playTurnChime, primeAudio, setSoundEnabled } from "./sound.js";
import { startCountdown } from "./countdown.js";
import type {
  AgentInfo,
  AssignTeamRequest,
  JoinRetakeSessionResponse,
  MapInfo,
  RetakeAuthRequest,
  RetakeDraftHistoryEntry,
  RetakePickAgentRequest,
  RetakePlayerPublic,
  RetakeSessionState,
  RetakeTeamId,
  RetakeTeamPublic,
  VoteMapRequest,
} from "../shared/types";

declare const io: (opts?: Record<string, unknown>) => {
  on: (event: string, cb: (...args: any[]) => void) => void;
  emit: (event: string, ...args: any[]) => void;
};

const code = window.location.pathname.split("/").filter(Boolean).pop()!.toUpperCase();
const STORAGE_PREFIX = "vr-retake";

const joinSection = document.querySelector<HTMLElement>("#join-section")!;
const joinForm = document.querySelector<HTMLFormElement>("#join-form")!;
const joinNameInput = document.querySelector<HTMLInputElement>("#join-name")!;
const joinError = document.querySelector<HTMLElement>("#join-error")!;

const appSection = document.querySelector<HTMLElement>("#app-section")!;
const codeLabel = document.querySelector<HTMLElement>("#code-label")!;
const inviteLinkInput = document.querySelector<HTMLInputElement>("#invite-link")!;
const copyButton = document.querySelector<HTMLButtonElement>("#copy-link")!;
const copyStatus = document.querySelector<HTMLElement>("#copy-status")!;

const lobbyCard = document.querySelector<HTMLElement>("#lobby-card")!;
const lobbyCount = document.querySelector<HTMLElement>("#lobby-count")!;
const lobbyList = document.querySelector<HTMLUListElement>("#lobby-list")!;

const teamsCard = document.querySelector<HTMLElement>("#teams-card")!;
const teamAList = document.querySelector<HTMLUListElement>("#team-a-list")!;
const teamBList = document.querySelector<HTMLUListElement>("#team-b-list")!;
const teamUnassignedList = document.querySelector<HTMLUListElement>("#team-unassigned-list")!;
const teamsHostControls = document.querySelector<HTMLElement>("#teams-host-controls")!;
const randomizeTeamsButton = document.querySelector<HTMLButtonElement>("#randomize-teams-button")!;
const confirmTeamsButton = document.querySelector<HTMLButtonElement>("#confirm-teams-button")!;
const teamsStatusMessage = document.querySelector<HTMLElement>("#teams-status-message")!;

const mapBanner = document.querySelector<HTMLElement>("#map-banner")!;
const mapBannerIcon = document.querySelector<HTMLImageElement>("#map-banner-icon")!;
const mapBannerName = document.querySelector<HTMLElement>("#map-banner-name")!;

const mapVoteCard = document.querySelector<HTMLElement>("#map-vote-card")!;
const mapVoteChoices = document.querySelector<HTMLElement>("#map-vote-choices")!;
const mapVoteStatus = document.querySelector<HTMLElement>("#map-vote-status")!;
const mapVoteTimer = document.querySelector<HTMLElement>("#map-vote-timer")!;

const draftCard = document.querySelector<HTMLElement>("#draft-card")!;
const draftListA = document.querySelector<HTMLUListElement>("#draft-list-a")!;
const draftListB = document.querySelector<HTMLUListElement>("#draft-list-b")!;
const draftStatusMessage = document.querySelector<HTMLElement>("#draft-status-message")!;
const draftPickTimer = document.querySelector<HTMLElement>("#draft-pick-timer")!;
const draftChoices = document.querySelector<HTMLElement>("#draft-choices")!;
const rerollButton = document.querySelector<HTMLButtonElement>("#reroll-button")!;

const historySection = document.querySelector<HTMLElement>("#retake-history-section")!;
const historyList = document.querySelector<HTMLElement>("#retake-history-list")!;

const actionError = document.querySelector<HTMLElement>("#retake-action-error")!;
const soundToggle = document.querySelector<HTMLButtonElement>("#sound-toggle")!;

inviteLinkInput.value = `${window.location.origin}/r/${code}`;

let identity: StoredIdentity | null = loadIdentity(code, STORAGE_PREFIX);
let wasMyTurn = false;
let stopMapVoteCountdown: () => void = () => {};
let stopDraftPickCountdown: () => void = () => {};

function setActionError(message: string): void {
  actionError.textContent = message;
}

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

function render(state: RetakeSessionState): void {
  codeLabel.textContent = state.code;
  const isHost = state.hostPlayerId === identity?.playerId;
  const me = state.players.find((p) => p.id === identity?.playerId) ?? null;

  lobbyCard.classList.toggle("hidden", state.status !== "waiting");
  teamsCard.classList.toggle("hidden", state.status !== "teams");
  mapVoteCard.classList.toggle("hidden", state.status !== "map_vote");
  draftCard.classList.toggle("hidden", state.status !== "drafting" && state.status !== "complete");
  mapBanner.classList.toggle("hidden", !state.mapVote?.chosenMap);

  if (state.status === "waiting") renderLobby(state);
  if (state.status === "teams") renderTeams(state, isHost);

  if (state.status === "map_vote") {
    renderMapVote(state);
  } else {
    // Not on the map-vote screen — make sure a countdown from a previous
    // phase (or a previous round, after a reroll) isn't left ticking.
    stopMapVoteCountdown();
    mapVoteTimer.textContent = "";
  }

  if (state.mapVote?.chosenMap) renderMapBanner(state.mapVote.chosenMap);

  if (state.status === "drafting" || state.status === "complete") {
    renderDraft(state, me);
  } else {
    stopDraftPickCountdown();
    draftPickTimer.textContent = "";
  }

  const myTeam: RetakeTeamPublic | null = me?.team === "A" ? state.teamA : me?.team === "B" ? state.teamB : null;
  const isMyTurn = state.status === "drafting" && myTeam?.currentTurnPlayerId === identity?.playerId;
  if (isMyTurn && !wasMyTurn) playTurnChime();
  wasMyTurn = isMyTurn;

  rerollButton.classList.toggle("hidden", state.status !== "complete" || !isHost);
  rerollButton.disabled = false;

  renderHistory(state.history);
}

function playerLabel(p: RetakePlayerPublic): string {
  let label = p.name;
  if (p.isHost) label += " (host)";
  if (p.id === identity?.playerId) label += " (you)";
  return label;
}

function renderLobby(state: RetakeSessionState): void {
  lobbyCount.textContent = String(state.players.length);
  lobbyList.innerHTML = "";
  for (const p of state.players) {
    const li = document.createElement("li");
    li.className = "player-row";
    const nameSpan = document.createElement("span");
    nameSpan.className = "player-name";
    nameSpan.textContent = playerLabel(p);
    li.appendChild(nameSpan);
    lobbyList.appendChild(li);
  }
}

function renderTeams(state: RetakeSessionState, isHost: boolean): void {
  teamAList.innerHTML = "";
  teamBList.innerHTML = "";
  teamUnassignedList.innerHTML = "";

  const countA = state.players.filter((p) => p.team === "A").length;
  const countB = state.players.filter((p) => p.team === "B").length;

  for (const p of state.players) {
    const li = buildTeamAssignRow(p, isHost, countA, countB);
    if (p.team === "A") teamAList.appendChild(li);
    else if (p.team === "B") teamBList.appendChild(li);
    else teamUnassignedList.appendChild(li);
  }

  teamsHostControls.classList.toggle("hidden", !isHost);
  confirmTeamsButton.disabled = !(countA === 3 && countB === 3);
  teamsStatusMessage.textContent = isHost
    ? `Team A: ${countA}/3 · Team B: ${countB}/3 — assign everyone, then confirm.`
    : `Waiting for the host to finalize teams (Team A: ${countA}/3 · Team B: ${countB}/3).`;
}

function buildTeamAssignRow(p: RetakePlayerPublic, isHost: boolean, countA: number, countB: number): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "player-row";

  const nameSpan = document.createElement("span");
  nameSpan.className = "player-name";
  nameSpan.textContent = playerLabel(p);
  li.appendChild(nameSpan);

  if (isHost) {
    const controls = document.createElement("span");
    controls.className = "team-assign-controls";

    const makeButton = (label: string, team: RetakeTeamId | null) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "team-assign-button";
      btn.textContent = label;
      const isCurrent = p.team === team;
      if (isCurrent) btn.classList.add("team-assign-button--active");
      const teamCount = team === "A" ? countA : team === "B" ? countB : 0;
      btn.disabled = isCurrent || (team !== null && teamCount >= 3);
      btn.addEventListener("click", () => assignTeam(p.id, team));
      return btn;
    };

    controls.appendChild(makeButton("A", "A"));
    controls.appendChild(makeButton("B", "B"));
    controls.appendChild(makeButton("Unassign", null));
    li.appendChild(controls);
  }

  return li;
}

function renderMapVote(state: RetakeSessionState): void {
  const vote = state.mapVote;
  if (!vote) return;

  mapVoteChoices.innerHTML = "";
  for (const map of vote.candidates) {
    mapVoteChoices.appendChild(buildMapCard(map, vote.myVote === map.id));
  }

  const votedNames = state.players.filter((p) => vote.votedPlayerIds.includes(p.id)).map((p) => p.name);
  const waitingNames = state.players.filter((p) => !vote.votedPlayerIds.includes(p.id)).map((p) => p.name);

  if (vote.myVote) {
    mapVoteStatus.textContent = waitingNames.length
      ? `Vote locked in. Waiting on: ${waitingNames.join(", ")}.`
      : "Everyone's voted — resolving…";
  } else {
    mapVoteStatus.textContent = `Pick your map. ${votedNames.length}/${state.players.length} have voted so far.`;
  }

  stopMapVoteCountdown();
  stopMapVoteCountdown = startCountdown(mapVoteTimer, vote.voteDeadline, (s) => `⏱ auto-resolves in ${s}s`);
}

function buildMapCard(map: MapInfo, selected: boolean): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "map-card" + (selected ? " map-card--selected" : "");
  button.appendChild(mapIconImg(map, "map-card-image"));
  const label = document.createElement("span");
  label.className = "map-card-name";
  label.textContent = map.name;
  button.appendChild(label);
  button.addEventListener("click", () => voteMap(map.id));
  return button;
}

function renderMapBanner(map: MapInfo): void {
  mapBannerIcon.src = map.icon;
  mapBannerIcon.alt = map.name;
  mapBannerName.textContent = map.name;
}

function renderDraft(state: RetakeSessionState, me: RetakePlayerPublic | null): void {
  renderTeamDraftColumn(draftListA, state.teamA);
  renderTeamDraftColumn(draftListB, state.teamB);

  const myTeam: RetakeTeamPublic | null = me?.team === "A" ? state.teamA : me?.team === "B" ? state.teamB : null;
  const isMyTurn = state.status === "drafting" && myTeam?.currentTurnPlayerId === identity?.playerId;

  draftChoices.innerHTML = "";
  draftChoices.classList.toggle("hidden", !isMyTurn || !myTeam?.currentChoices);

  if (state.status === "complete") {
    draftStatusMessage.textContent = "Both teams are set — here's the full reveal:";
  } else if (isMyTurn && myTeam?.currentChoices) {
    draftStatusMessage.textContent = "Your turn — pick your agent:";
    for (const agent of myTeam.currentChoices) {
      draftChoices.appendChild(renderRetakeChoiceCard(agent));
    }
  } else if (myTeam?.done) {
    draftStatusMessage.textContent = `Team ${myTeam.id} is set! Waiting on the other team to finish drafting…`;
  } else if (myTeam) {
    const turnPlayer = myTeam.players.find((p) => p.id === myTeam.currentTurnPlayerId);
    draftStatusMessage.textContent = turnPlayer
      ? `Waiting on ${turnPlayer.name} (Team ${myTeam.id}) to pick…`
      : "Drafting…";
  } else {
    draftStatusMessage.textContent = "Drafting…";
  }

  stopDraftPickCountdown();
  stopDraftPickCountdown = startCountdown(draftPickTimer, myTeam?.pickDeadline ?? null, (s) => `⏱ auto-picks in ${s}s`);
}

function renderTeamDraftColumn(container: HTMLUListElement, team: RetakeTeamPublic | null): void {
  container.innerHTML = "";
  if (!team) return;

  for (const p of team.players) {
    const li = document.createElement("li");
    li.className = "player-row";
    if (p.id === team.currentTurnPlayerId) li.classList.add("player-row--active");

    const nameSpan = document.createElement("span");
    nameSpan.className = "player-name";
    nameSpan.textContent = playerLabel(p);
    li.appendChild(nameSpan);

    const agentSpan = document.createElement("span");
    agentSpan.className = "player-agent";
    if (p.assignedAgent) {
      agentSpan.style.color = p.assignedAgent.color;
      agentSpan.appendChild(agentIconImg(p.assignedAgent, "agent-icon agent-icon--small"));
      const label = document.createElement("span");
      label.textContent = p.assignedAgent.name;
      agentSpan.appendChild(label);
    } else if (p.id === team.currentTurnPlayerId && team.currentChoices) {
      team.currentChoices.forEach((choice, index) => {
        if (index > 0) {
          const sep = document.createElement("span");
          sep.className = "choice-separator";
          sep.textContent = "or";
          agentSpan.appendChild(sep);
        }
        agentSpan.appendChild(agentIconImg(choice, "agent-icon agent-icon--small"));
        const label = document.createElement("span");
        label.textContent = choice.name;
        agentSpan.appendChild(label);
      });
    } else if (p.hasPicked) {
      agentSpan.textContent = "locked in";
    } else if (p.id === team.currentTurnPlayerId) {
      agentSpan.textContent = "picking…";
    } else {
      agentSpan.textContent = "waiting";
    }
    li.appendChild(agentSpan);

    container.appendChild(li);
  }
}

function renderHistory(history: RetakeDraftHistoryEntry[]): void {
  historySection.classList.toggle("hidden", history.length === 0);
  historyList.innerHTML = "";

  for (const entry of history.slice().reverse()) {
    const item = document.createElement("li");
    item.className = "history-entry";

    const heading = document.createElement("div");
    heading.className = "history-heading";
    const when = new Date(entry.completedAt).toLocaleString();
    heading.textContent = `Round #${entry.round} — ${entry.map.name} — ${when}`;
    item.appendChild(heading);

    const teamsWrap = document.createElement("div");
    teamsWrap.className = "history-retake-teams";

    for (const teamId of ["A", "B"] as RetakeTeamId[]) {
      const teamResults = entry.results.filter((r) => r.team === teamId);
      const teamBlock = document.createElement("div");
      const teamHeading = document.createElement("div");
      teamHeading.className = "history-retake-team-heading";
      teamHeading.textContent = `Team ${teamId}`;
      teamBlock.appendChild(teamHeading);

      const resultList = document.createElement("ul");
      resultList.className = "history-results";
      for (const result of teamResults) {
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
      teamBlock.appendChild(resultList);
      teamsWrap.appendChild(teamBlock);
    }

    item.appendChild(teamsWrap);
    historyList.appendChild(item);
  }
}

function renderRetakeChoiceCard(agent: AgentInfo): HTMLButtonElement {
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

async function assignTeam(targetPlayerId: string, team: RetakeTeamId | null): Promise<void> {
  if (!identity) return;
  setActionError("");
  const payload: AssignTeamRequest = { playerId: identity.playerId, token: identity.token, targetPlayerId, team };
  try {
    await apiPost(`/api/retake/sessions/${code}/teams/assign`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not update teams.");
  }
}

randomizeTeamsButton.addEventListener("click", async () => {
  if (!identity) return;
  setActionError("");
  const payload: RetakeAuthRequest = { playerId: identity.playerId, token: identity.token };
  try {
    await apiPost(`/api/retake/sessions/${code}/teams/randomize`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not randomize teams.");
  }
});

confirmTeamsButton.addEventListener("click", async () => {
  if (!identity) return;
  setActionError("");
  confirmTeamsButton.disabled = true;
  const payload: RetakeAuthRequest = { playerId: identity.playerId, token: identity.token };
  try {
    await apiPost(`/api/retake/sessions/${code}/teams/confirm`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not confirm teams.");
    confirmTeamsButton.disabled = false;
  }
});

async function voteMap(mapId: string): Promise<void> {
  if (!identity) return;
  primeAudio();
  setActionError("");
  const payload: VoteMapRequest = { playerId: identity.playerId, token: identity.token, mapId };
  try {
    await apiPost(`/api/retake/sessions/${code}/vote`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not cast your vote.");
  }
}

async function pick(agentId: string): Promise<void> {
  if (!identity) return;
  primeAudio();
  setActionError("");
  const payload: RetakePickAgentRequest = { playerId: identity.playerId, token: identity.token, agentId };
  try {
    await apiPost(`/api/retake/sessions/${code}/pick`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not lock in that pick.");
  }
}

rerollButton.addEventListener("click", async () => {
  if (!identity) return;
  setActionError("");
  rerollButton.disabled = true;
  const payload: RetakeAuthRequest = { playerId: identity.playerId, token: identity.token };
  try {
    await apiPost(`/api/retake/sessions/${code}/reroll`, payload);
  } catch (err) {
    setActionError(err instanceof Error ? err.message : "Could not reroll.");
    rerollButton.disabled = false;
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
  socket.on("connect", () => socket.emit("retake:subscribe", { code, playerId: identity?.playerId, token: identity?.token }));
  socket.on("retake:update", (state: RetakeSessionState) => render(state));
  socket.on("retake:error", (message: string) => {
    draftStatusMessage.textContent = message;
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
    const { playerId, token } = await apiPost<JoinRetakeSessionResponse>(`/api/retake/sessions/${code}/join`, {
      name: joinNameInput.value,
    });
    identity = { playerId, token };
    saveIdentity(code, identity, STORAGE_PREFIX);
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
