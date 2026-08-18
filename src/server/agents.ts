import type { AgentInfo } from "../shared/types";

// One color per role keeps the UI readable without needing agent art.
// Edit this list whenever Riot adds/removes agents from the roster.
const ROLE_COLORS: Record<string, string> = {
  Duelist: "#ff4655",
  Initiator: "#f0a83c",
  Controller: "#8b5cf6",
  Sentinel: "#2fb8c6",
};

interface AgentSeed {
  id: string;
  name: string;
  role: keyof typeof ROLE_COLORS;
}

const AGENT_SEEDS: AgentSeed[] = [
  { id: "brimstone", name: "Brimstone", role: "Controller" },
  { id: "viper", name: "Viper", role: "Controller" },
  { id: "omen", name: "Omen", role: "Controller" },
  { id: "astra", name: "Astra", role: "Controller" },
  { id: "harbor", name: "Harbor", role: "Controller" },
  { id: "clove", name: "Clove", role: "Controller" },
  { id: "miks", name: "Miks", role: "Controller" },
  { id: "sova", name: "Sova", role: "Initiator" },
  { id: "breach", name: "Breach", role: "Initiator" },
  { id: "skye", name: "Skye", role: "Initiator" },
  { id: "kayo", name: "KAY/O", role: "Initiator" },
  { id: "fade", name: "Fade", role: "Initiator" },
  { id: "gekko", name: "Gekko", role: "Initiator" },
  { id: "tejo", name: "Tejo", role: "Initiator" },
  { id: "phoenix", name: "Phoenix", role: "Duelist" },
  { id: "jett", name: "Jett", role: "Duelist" },
  { id: "reyna", name: "Reyna", role: "Duelist" },
  { id: "raze", name: "Raze", role: "Duelist" },
  { id: "yoru", name: "Yoru", role: "Duelist" },
  { id: "neon", name: "Neon", role: "Duelist" },
  { id: "iso", name: "Iso", role: "Duelist" },
  { id: "waylay", name: "Waylay", role: "Duelist" },
  { id: "sage", name: "Sage", role: "Sentinel" },
  { id: "cypher", name: "Cypher", role: "Sentinel" },
  { id: "killjoy", name: "Killjoy", role: "Sentinel" },
  { id: "chamber", name: "Chamber", role: "Sentinel" },
  { id: "deadlock", name: "Deadlock", role: "Sentinel" },
  { id: "vyse", name: "Vyse", role: "Sentinel" },
  { id: "veto", name: "Veto", role: "Sentinel" },
];

// Icons live at public/img/agents/<id>.png (downloaded once from a public
// Valorant data API and resized down to icon size — see README).
export const AGENTS: readonly AgentInfo[] = AGENT_SEEDS.map((seed) => ({
  id: seed.id,
  name: seed.name,
  role: seed.role,
  color: ROLE_COLORS[seed.role],
  icon: `/img/agents/${seed.id}.png`,
}));

const AGENTS_BY_ID = new Map(AGENTS.map((agent) => [agent.id, agent]));

export function getAgent(id: string): AgentInfo | undefined {
  return AGENTS_BY_ID.get(id);
}

export function allAgentIds(): string[] {
  return AGENTS.map((agent) => agent.id);
}
