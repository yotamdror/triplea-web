// Types for a converted TripleA map pack (see scripts/convert-map.mjs).

export interface Attachment {
  name: string; // e.g. "unitAttachment", "territoryAttachment"
  attachTo: string; // unit type, territory or player name
  type: string; // "unitType" | "territory" | "player" | ...
  javaClass: string;
  options: Record<string, string>;
}

export interface Step {
  name: string;
  delegate: string;
  player?: string;
  display?: string;
  maxRunCount?: number;
}

export interface GameDef {
  name: string;
  version: string;
  territories: { name: string; water: boolean }[];
  connections: [string, string][];
  resources: string[];
  players: { name: string; optional: boolean }[];
  alliances: Record<string, string>;
  unitTypes: string[];
  delegates: Record<string, { javaClass: string; display?: string }>;
  steps: Step[];
  productionRules: Record<string, { cost: Record<string, number>; result: Record<string, number> }>;
  productionFrontiers: Record<string, string[]>;
  playerProduction: Record<string, string>;
  technologies: string[];
  attachments: Attachment[];
  initial: {
    owners: Record<string, string>;
    units: { unitType: string; territory: string; quantity: number; owner: string }[];
    resources: { player: string; resource: string; quantity: number }[];
  };
  properties: Record<string, string | number | boolean>;
}

export type Point = [number, number];

export interface Geo {
  width: number;
  height: number;
  wrapX: boolean;
  wrapY: boolean;
  hasRelief: boolean;
  /** TripleA's relief blend (map.mapBlends); null means draw relief normally. */
  blend: { mode: string; alpha: number } | null;
  colors: Record<string, string>;
  polygons: Record<string, number[][]>; // flat [x0,y0,x1,y1,...] rings
  centers: Record<string, Point>;
  place: Record<string, Point[]>;
  capitals: Record<string, Point>;
  victoryCities: Record<string, Point>;
  puPlace: Record<string, Point>;
}

export interface MapPack {
  id: string;
  base: string; // URL prefix ending in "/"
  game: GameDef;
  geo: Geo;
}

export async function loadMapPack(id: string, root = "maps/"): Promise<MapPack> {
  const base = `${root}${id}/`;
  const [game, geo] = await Promise.all([
    fetch(base + "game.json").then((r) => r.json() as Promise<GameDef>),
    fetch(base + "geo.json").then((r) => r.json() as Promise<Geo>),
  ]);
  return { id, base, game, geo };
}

/** Looks up one attachment's options, e.g. attachmentOptions(game, "territoryAttachment", "Germany"). */
export function attachmentOptions(game: GameDef, name: string, attachTo: string): Record<string, string> | undefined {
  return game.attachments.find((a) => a.name === name && a.attachTo === attachTo)?.options;
}

export interface TerritoryInfo {
  name: string;
  water: boolean;
  production: number;
  capitalOf?: string;
  victoryCity: boolean;
  impassable: boolean;
  originalOwner?: string;
}

export function territoryInfo(game: GameDef): Map<string, TerritoryInfo> {
  const out = new Map<string, TerritoryInfo>();
  for (const t of game.territories) {
    const o = attachmentOptions(game, "territoryAttachment", t.name) ?? {};
    out.set(t.name, {
      name: t.name,
      water: t.water,
      production: Number(o.production ?? 0),
      capitalOf: o.capital,
      victoryCity: Number(o.victoryCity ?? 0) > 0 || o.victoryCity === "true",
      impassable: o.isImpassable === "true",
      originalOwner: o.originalOwner ?? game.initial.owners[t.name],
    });
  }
  return out;
}

export interface UnitStats {
  name: string;
  attack: number;
  defense: number;
  movement: number;
  cost?: number;
  isAir: boolean;
  isSea: boolean;
  options: Record<string, string>;
}

/** Unit stats; costs come from the given player's production frontier (default: the first player's). */
export function unitStats(game: GameDef, player = game.players[0]?.name): Map<string, UnitStats> {
  const costs = new Map<string, number>();
  const frontier = game.productionFrontiers[game.playerProduction[player] ?? ""] ?? Object.keys(game.productionRules);
  for (const rule of frontier.map((r) => game.productionRules[r]).filter(Boolean)) {
    const units = Object.keys(rule.result);
    if (units.length === 1 && rule.cost.PUs !== undefined) costs.set(units[0], rule.cost.PUs / rule.result[units[0]]);
  }
  const out = new Map<string, UnitStats>();
  for (const u of game.unitTypes) {
    const o = attachmentOptions(game, "unitAttachment", u) ?? {};
    out.set(u, {
      name: u,
      attack: Number(o.attack ?? 0),
      defense: Number(o.defense ?? 0),
      movement: Number(o.movement ?? 0),
      cost: costs.get(u),
      isAir: o.isAir === "true",
      isSea: o.isSea === "true",
      options: o,
    });
  }
  return out;
}
