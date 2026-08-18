import type { AgentInfo, MapInfo } from "../shared/types";

// Shared by session.ts (FFA draft) and retake-session.ts (3v3 mode).
export function agentIconImg(agent: AgentInfo, className: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = agent.icon;
  img.alt = agent.name;
  img.className = className;
  img.loading = "lazy";
  return img;
}

export function mapIconImg(map: MapInfo, className: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = map.icon;
  img.alt = map.name;
  img.className = className;
  img.loading = "lazy";
  return img;
}
