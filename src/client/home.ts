import { apiPost } from "./api.js";
import { saveIdentity } from "./storage.js";
import { renderHotBar } from "./hotbar.js";
import { renderYourSessions } from "./yourSessions.js";
import type { CreateSessionResponse } from "../shared/types";

renderHotBar("home");
const yourSessions = document.querySelector<HTMLElement>("#your-sessions");
if (yourSessions) void renderYourSessions(yourSessions);

const createForm = document.querySelector<HTMLFormElement>("#create-form")!;
const createNameInput = document.querySelector<HTMLInputElement>("#create-name")!;
const createError = document.querySelector<HTMLElement>("#create-error")!;
const createButton = document.querySelector<HTMLButtonElement>("#create-submit")!;

const joinForm = document.querySelector<HTMLFormElement>("#join-form")!;
const joinCodeInput = document.querySelector<HTMLInputElement>("#join-code")!;
const joinError = document.querySelector<HTMLElement>("#join-error")!;

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  createError.textContent = "";
  createButton.disabled = true;
  try {
    const { code, playerId, token } = await apiPost<CreateSessionResponse>("/api/sessions", {
      name: createNameInput.value,
    });
    saveIdentity(code, { playerId, token });
    window.location.href = `/s/${code}`;
  } catch (err) {
    createError.textContent = err instanceof Error ? err.message : "Could not create session.";
    createButton.disabled = false;
  }
});

joinForm.addEventListener("submit", (event) => {
  event.preventDefault();
  joinError.textContent = "";
  const code = joinCodeInput.value.trim().toUpperCase();
  if (!code) {
    joinError.textContent = "Enter a session code.";
    return;
  }
  window.location.href = `/s/${code}`;
});
