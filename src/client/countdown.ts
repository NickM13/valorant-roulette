// Renders a live "Xs" countdown into an element based on a server-provided
// deadline (epoch ms), ticking every 250ms. Purely cosmetic — the real
// auto-pick/auto-resolve enforcement happens server-side; this just keeps
// players informed while it counts down. Returns a stop function that MUST
// be called before starting a new countdown on the same element, or before
// discarding it, to avoid leaking intervals across re-renders.
export function startCountdown(
  el: HTMLElement,
  deadline: number | null,
  format: (secondsRemaining: number) => string
): () => void {
  if (deadline === null) {
    el.textContent = "";
    return () => {};
  }

  const tick = () => {
    const remaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    el.textContent = format(remaining);
  };

  tick();
  const id = window.setInterval(tick, 250);
  return () => window.clearInterval(id);
}
