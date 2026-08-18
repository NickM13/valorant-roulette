// A tiny synthesized "your turn" chime via the Web Audio API — no audio file
// needed, keeping the app self-contained the same way icons are served
// locally instead of hotlinked. Two quick ascending sine-wave notes.

const MUTE_KEY = "vr:sound-muted";

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext {
  if (!audioCtx) {
    audioCtx = new AudioContext();
  }
  if (audioCtx.state === "suspended") {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

// Browsers only allow audio to start following a real user gesture. Call
// this from any click/submit handler (e.g. joining, starting a draft) so
// the AudioContext is already running by the time a server push later
// needs to play a chime with no gesture directly behind it.
export function primeAudio(): void {
  if (isSoundEnabled()) getAudioContext();
}

export function isSoundEnabled(): boolean {
  return localStorage.getItem(MUTE_KEY) !== "1";
}

export function setSoundEnabled(enabled: boolean): void {
  if (enabled) localStorage.removeItem(MUTE_KEY);
  else localStorage.setItem(MUTE_KEY, "1");
}

function playTone(ctx: AudioContext, startTime: number, frequency: number, duration: number): void {
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = frequency;
  gain.gain.setValueAtTime(0, startTime);
  gain.gain.linearRampToValueAtTime(0.22, startTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + duration + 0.02);
}

export function playTurnChime(): void {
  if (!isSoundEnabled()) return;
  try {
    const ctx = getAudioContext();
    const now = ctx.currentTime;
    playTone(ctx, now, 660, 0.15);
    playTone(ctx, now + 0.12, 880, 0.2);
  } catch {
    // Audio unavailable/blocked — this is a nice-to-have, fail silently.
  }
}
