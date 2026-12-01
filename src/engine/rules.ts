// Lookups derived once from a GameDef: adjacency, territory and unit facts,
// alliances, the production frontier. Pure data; shared by engine, AI and UI.

import { territoryInfo, unitStats, type GameDef, type TerritoryInfo, type UnitStats } from "../model/game";

export interface BuyOption {
  rule: string;
  unit: string;
  quantity: number;
  cost: number; // PUs
}

export interface Rules {
  def: GameDef;
  territories: Map<string, TerritoryInfo>;
  units: Map<string, UnitStats>;
  neighbours: Map<string, string[]>;
  capitals: Map<string, string[]>; // player -> capital territories
  unitOrder: Map<string, number>;
  canals: { name: string; seaZones: string[]; landTerritories: string[] }[];
  allied(a: string | undefined, b: string | undefined): boolean;
  buyOptions(player: string): BuyOption[];
  isFactory(unit: string): boolean;
  isConstruction(unit: string): boolean;
  isSea(unit: string): boolean;
  isAir(unit: string): boolean;
  isLand(unit: string): boolean;
  carrierCapacity(unit: string): number;
  carrierCost(unit: string): number;
}

const cache = new WeakMap<GameDef, Rules>();

export function rulesFor(def: GameDef): Rules {
  const hit = cache.get(def);
  if (hit) return hit;

  const territories = territoryInfo(def);
  const units = unitStats(def);
  const neighbours = new Map<string, string[]>();
  for (const t of def.territories) neighbours.set(t.name, []);
  for (const [a, b] of def.connections) {
    neighbours.get(a)!.push(b);
    neighbours.get(b)!.push(a);
  }
  const capitals = new Map<string, string[]>();
  for (const t of territories.values()) {
    if (t.capitalOf) capitals.set(t.capitalOf, [...(capitals.get(t.capitalOf) ?? []), t.name]);
  }
  const opt = (u: string) => units.get(u)?.options ?? {};
  const canalMap = new Map<string, { name: string; seaZones: string[]; landTerritories: string[] }>();
  for (const a of def.attachments) {
    if (!a.name.startsWith("canalAttachment")) continue;
    const c = canalMap.get(a.options.canalName) ?? { name: a.options.canalName, seaZones: [], landTerritories: a.options.landTerritories.split(":") };
    c.seaZones.push(a.attachTo);
    canalMap.set(c.name, c);
  }

  const rules: Rules = {
    def,
    territories,
    units,
    neighbours,
    capitals,
    unitOrder: new Map(def.unitTypes.map((u, i) => [u, i])),
    canals: [...canalMap.values()],
    allied: (a, b) => !!a && !!b && (a === b || (def.alliances[a] !== undefined && def.alliances[a] === def.alliances[b])),
    buyOptions(player) {
      const frontier = def.productionFrontiers[def.playerProduction[player] ?? ""] ?? [];
      return frontier.flatMap((rule) => {
        const r = def.productionRules[rule];
        const unitsOut = Object.entries(r?.result ?? {});
        if (!r || unitsOut.length !== 1) return [];
        const [unit, quantity] = unitsOut[0];
        return [{ rule, unit, quantity, cost: r.cost.PUs ?? 0 }];
      });
    },
    isFactory: (u) => opt(u).isFactory === "true" || opt(u).canProduceUnits === "true",
    isConstruction: (u) => opt(u).isFactory === "true" || opt(u).isConstruction === "true",
    isSea: (u) => opt(u).isSea === "true",
    isAir: (u) => opt(u).isAir === "true",
    isLand: (u) => opt(u).isSea !== "true" && opt(u).isAir !== "true",
    carrierCapacity: (u) => Number(opt(u).carrierCapacity ?? 0),
    carrierCost: (u) => Number(opt(u).carrierCost ?? 0),
  };
  cache.set(def, rules);
  return rules;
}
