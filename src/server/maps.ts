import type { MapInfo } from "../shared/types";

// The map pool eligible for Riot's 3v3 Retake mode — NOT the full 13-map
// standard roster and NOT the ranked rotation, both of which are broader.
// Retake enables specific maps explicitly and the pool grows over patches;
// current as of patch 13.02 (Jul 28 2026): launch set (Ascent, Bind, Haven,
// Summit, Sunset) + that patch's additions (Split, Corrode, Lotus).
// Update this list as Riot expands Retake's map pool further.
const MAP_SEEDS: { id: string; name: string }[] = [
  { id: "ascent", name: "Ascent" },
  { id: "bind", name: "Bind" },
  { id: "haven", name: "Haven" },
  { id: "summit", name: "Summit" },
  { id: "sunset", name: "Sunset" },
  { id: "split", name: "Split" },
  { id: "corrode", name: "Corrode" },
  { id: "lotus", name: "Lotus" },
];

// Icons live at public/img/maps/<id>.png (downloaded once from a public
// Valorant data API and resized down to card-thumbnail size).
export const MAPS: readonly MapInfo[] = MAP_SEEDS.map((seed) => ({
  id: seed.id,
  name: seed.name,
  icon: `/img/maps/${seed.id}.png`,
}));

const MAPS_BY_ID = new Map(MAPS.map((map) => [map.id, map]));

export function getMap(id: string): MapInfo | undefined {
  return MAPS_BY_ID.get(id);
}

export function allMapIds(): string[] {
  return MAPS.map((map) => map.id);
}
