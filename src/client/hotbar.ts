// Shared top nav bar, rendered into a <header id="hotbar"> placeholder that
// every page already has — a small function instead of duplicating markup
// across four HTML files, since there's no templating/bundler here.

export type HotBarPage = "home" | "retake" | "session" | "retake-session";

export function renderHotBar(active: HotBarPage): void {
  const container = document.querySelector<HTMLElement>("#hotbar");
  if (!container) return;

  const onFfaSide = active === "home" || active === "session";
  const onRetakeSide = active === "retake" || active === "retake-session";

  container.innerHTML = "";

  const inner = document.createElement("div");
  inner.className = "hotbar-inner";

  const brand = document.createElement("a");
  brand.className = "hotbar-brand";
  brand.href = "/";
  brand.textContent = "Valorant Roulette";
  inner.appendChild(brand);

  const nav = document.createElement("nav");
  nav.className = "hotbar-nav";

  const ffaLink = document.createElement("a");
  ffaLink.className = onFfaSide ? "hotbar-link hotbar-link--active" : "hotbar-link";
  ffaLink.href = "/";
  ffaLink.textContent = "5-Player Draft";
  nav.appendChild(ffaLink);

  const retakeLink = document.createElement("a");
  retakeLink.className = onRetakeSide ? "hotbar-link hotbar-link--active" : "hotbar-link";
  retakeLink.href = "/retake";
  retakeLink.textContent = "3v3 Retake";
  nav.appendChild(retakeLink);

  inner.appendChild(nav);
  container.appendChild(inner);
}
