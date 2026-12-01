// Movement rules (TripleA MoveValidator / AirMovementValidator, WW2V2 subset).
// Covered: land, air and sea moves; blitz; capture of empty enemy land;
// canals; air fuel to land; non-combat landing; transports (load, carry, unload).

import type { GameState, Unit } from "./state";
import type { Rules } from "./rules";

export type MoveKind = "move" | "attack" | "capture" | "load";

export interface Destination {
  to: string;
  kind: MoveKind; // attack = a battle will be fought there; capture = empty enemy land taken now
  route: string[]; // territories after the start, ending at `to`
  airRoute?: string[]; // planes' own path when they fly alongside land units
}

type Domain = "land" | "air" | "sea";

export function domainOf(rules: Rules, unit: string): Domain {
  return rules.isAir(unit) ? "air" : rules.isSea(unit) ? "sea" : "land";
}

const transportCost = (rules: Rules, type: string) => Number(rules.units.get(type)?.options.transportCost ?? 0);
const transportCapacity = (rules: Rules, type: string) => Number(rules.units.get(type)?.options.transportCapacity ?? 0);

/** Free space on a transport (TripleA transportCapacity minus the cargo's transportCost). */
export function freeSpace(rules: Rules, s: GameState, zone: string, t: Unit): number {
  const cargo = (s.units[zone] ?? []).filter((u) => u.transportedBy === t.id);
  return transportCapacity(rules, t.type) - cargo.reduce((a, u) => a + transportCost(rules, u.type), 0);
}

/** Assigns `units` to `player`'s transports in `zone` (biggest first), or undefined if they don't fit. */
export function assignTransports(rules: Rules, s: GameState, player: string, zone: string, units: Unit[]): Map<number, number> | undefined {
  const transports = (s.units[zone] ?? []).filter((u) => u.owner === player && transportCapacity(rules, u.type) > 0 && !u.unloadedTo);
  const space = new Map(transports.map((t) => [t.id, freeSpace(rules, s, zone, t)]));
  const out = new Map<number, number>();
  for (const u of [...units].sort((a, b) => transportCost(rules, b.type) - transportCost(rules, a.type))) {
    const cost = transportCost(rules, u.type);
    if (!cost) return undefined;
    const t = transports.find((x) => (space.get(x.id) ?? 0) >= cost);
    if (!t) return undefined;
    space.set(t.id, space.get(t.id)! - cost);
    out.set(u.id, t.id);
  }
  return out;
}

/** Movement left this turn; pass the state so tech bonuses (long-range aircraft) count. */
export function movementLeft(rules: Rules, u: Unit, s?: GameState): number {
  const bonus = s ? rules.movementBonus(u.type, s.techs?.[u.owner] ?? []) : 0;
  return Math.max(0, (rules.units.get(u.type)?.movement ?? 0) + bonus - (u.moved ?? 0));
}

const isInfrastructure = (rules: Rules, type: string) => rules.isConstruction(type) || rules.units.get(type)?.options.isAA === "true";

export function enemyUnitsIn(rules: Rules, s: GameState, t: string, player: string, includeInfrastructure = true): Unit[] {
  return (s.units[t] ?? []).filter(
    (u) => !rules.allied(u.owner, player) && (includeInfrastructure || !isInfrastructure(rules, u.type))
  );
}

function isWater(rules: Rules, t: string) {
  return rules.territories.get(t)?.water ?? false;
}

function isFriendlyLand(rules: Rules, s: GameState, t: string, player: string) {
  return !isWater(rules, t) && rules.allied(s.owners[t], player);
}

function isEnemyLand(rules: Rules, s: GameState, t: string, player: string) {
  const owner = s.owners[t];
  return !isWater(rules, t) && !!owner && !rules.allied(owner, player);
}

/** WW2V2: blitz only through enemy land with no enemy units at all (factories and AA guns block). */
function isBlitzable(rules: Rules, s: GameState, t: string, player: string) {
  if (!isEnemyLand(rules, s, t, player)) return false;
  if (s.turn.conquered.includes(t) && !s.turn.blitzed.includes(t)) return false;
  return enemyUnitsIn(rules, s, t, player).length === 0;
}

function canalOpen(rules: Rules, s: GameState, a: string, b: string, player: string): boolean {
  for (const c of rules.canals) {
    if (c.seaZones.includes(a) && c.seaZones.includes(b)) {
      if (!c.landTerritories.every((t) => rules.allied(s.owners[t], player))) return false;
    }
  }
  return true;
}

/** Distance (in moves) from `from` to the nearest place a plane of `player` can land, or Infinity. */
export function distanceToLanding(rules: Rules, s: GameState, from: string, player: string, maxRange: number): number {
  const ok = (t: string) => canLandAt(rules, s, t, player, 1);
  return bfsDistance(rules, from, maxRange, (t) => !isImpassable(rules, t), ok);
}

/** Can `extraCost` worth of carrier planes of `player` end their move in `t`? */
export function canLandAt(rules: Rules, s: GameState, t: string, player: string, extraCost: number): boolean {
  if (!isWater(rules, t)) return isFriendlyLand(rules, s, t, player) && !s.turn.conquered.includes(t);
  const here = (s.units[t] ?? []).filter((u) => rules.allied(u.owner, player));
  const cap = here.reduce((a, u) => a + rules.carrierCapacity(u.type), 0);
  const used = here.reduce((a, u) => a + rules.carrierCost(u.type), 0);
  return cap - used >= extraCost;
}

function isImpassable(rules: Rules, t: string) {
  return rules.territories.get(t)?.impassable ?? false;
}

function bfsDistance(rules: Rules, from: string, max: number, pass: (t: string) => boolean, goal: (t: string) => boolean): number {
  if (goal(from)) return 0;
  const seen = new Set([from]);
  let frontier = [from];
  for (let d = 1; d <= max; d++) {
    const next: string[] = [];
    for (const t of frontier)
      for (const n of rules.neighbours.get(t) ?? []) {
        if (seen.has(n) || !pass(n)) continue;
        if (goal(n)) return d;
        seen.add(n);
        next.push(n);
      }
    frontier = next;
  }
  return Infinity;
}

/**
 * All destinations the given units can move to together this step, with the route used.
 * `combat` is true in the Attack phase, false in the (non-combat) Move phase.
 */
export function destinations(rules: Rules, s: GameState, player: string, from: string, units: Unit[], combat: boolean): Destination[] {
  if (!units.length) return [];
  if (units.some((u) => u.unloaded)) return [];

  // Cargo on a transport: unload into one adjacent land territory (TripleA MoveValidator).
  if (units.every((u) => u.transportedBy !== undefined)) {
    if (!isWater(rules, from)) return [];
    if (enemyUnitsIn(rules, s, from, player).length) return []; // clear the sea zone first
    const here = s.units[from] ?? [];
    const carriers = new Set(units.map((u) => u.transportedBy!));
    const transports = here.filter((u) => carriers.has(u.id));
    const phase = combat ? "combat" : "noncombat";
    if (transports.some((t) => t.unloadedInStep && t.unloadedInStep !== phase)) return []; // unloaded in an earlier phase
    const fixed = new Set(transports.map((t) => t.unloadedTo).filter(Boolean));
    if (fixed.size > 1) return [];
    const out: Destination[] = [];
    for (const n of rules.neighbours.get(from) ?? []) {
      if (isWater(rules, n) || isImpassable(rules, n)) continue;
      if (fixed.size && !fixed.has(n)) continue; // each transport unloads into one territory a turn
      if (isFriendlyLand(rules, s, n, player)) {
        const enemies = enemyUnitsIn(rules, s, n, player, false);
        if (!enemies.length) out.push({ to: n, kind: "move", route: [n] });
        else if (combat) out.push({ to: n, kind: "attack", route: [n] });
      } else if (combat && isEnemyLand(rules, s, n, player)) {
        out.push({ to: n, kind: enemyUnitsIn(rules, s, n, player, false).length ? "attack" : "capture", route: [n] });
      }
    }
    return out;
  }
  if (units.some((u) => u.transportedBy !== undefined)) return []; // don't mix cargo with other units

  const domains = new Set(units.map((u) => domainOf(rules, u.type)));
  // Land units and planes can move together: both must be able to reach the same place.
  if (domains.size === 2 && domains.has("land") && domains.has("air")) {
    const land = destinations(rules, s, player, from, units.filter((u) => domainOf(rules, u.type) === "land"), combat);
    const air = new Map(destinations(rules, s, player, from, units.filter((u) => domainOf(rules, u.type) === "air"), combat).map((d) => [d.to, d]));
    return land
      .filter((d) => air.has(d.to) || (d.kind === "capture" && combat))
      .filter((d) => air.has(d.to))
      .map((d) => ({ ...d, airRoute: air.get(d.to)!.route }));
  }
  if (domains.size > 1) return []; // ships move on their own (no transports yet)
  const domain = [...domains][0];
  const range = Math.min(...units.map((u) => movementLeft(rules, u, s)));
  if (range <= 0) return [];
  if (combat && domain !== "air" && enemyUnitsIn(rules, s, from, player, false).length) return []; // committed to a battle
  if (!combat && units.some((u) => u.inCombat && domain !== "air")) return [];
  const allBlitz = units.every((u) => rules.units.get(u.type)?.options.canBlitz === "true");

  // Breadth-first over territories; `pass` decides if a unit may continue through a territory.
  const out = new Map<string, Destination>();
  const prev = new Map<string, string>();
  const seen = new Set([from]);
  let frontier = [from];
  for (let d = 1; d <= range; d++) {
    const next: string[] = [];
    for (const t of frontier) {
      for (const n of rules.neighbours.get(t) ?? []) {
        if (seen.has(n)) continue;
        if (domain === "sea" && (!isWater(rules, n) || !canalOpen(rules, s, t, n, player))) continue;
        if (domain === "land" && (isWater(rules, n) || isImpassable(rules, n))) continue;
        if (domain === "air" && isImpassable(rules, n)) continue;
        seen.add(n);
        prev.set(n, t);
        const route = routeTo(prev, from, n);
        const kind = classify(rules, s, player, n, domain, combat, units);
        if (kind) out.set(n, { to: n, kind, route });
        if (d < range && canPassThrough(rules, s, player, n, domain, allBlitz && combat)) next.push(n);
      }
    }
    frontier = next;
  }
  // Land units next to the sea can board their own transports there.
  if (domain === "land" && !isWater(rules, from)) {
    for (const n of rules.neighbours.get(from) ?? []) {
      if (!isWater(rules, n) || enemyUnitsIn(rules, s, n, player).length) continue;
      if (assignTransports(rules, s, player, n, units)) out.set(n, { to: n, kind: "load", route: [n] });
    }
  }

  // Planes must keep enough fuel to land (TripleA AirMovementValidator).
  if (domain === "air") {
    for (const [to, dest] of out) {
      const fuel = Math.min(...units.map((u) => movementLeft(rules, u, s))) - dest.route.length;
      const need = combat ? distanceToLanding(rules, s, to, player, fuel) : canLandAt(rules, s, to, player, carrierNeed(rules, units)) ? 0 : Infinity;
      if (need > fuel) out.delete(to);
    }
  }
  return [...out.values()];
}

function carrierNeed(rules: Rules, units: Unit[]) {
  return units.reduce((a, u) => a + (rules.carrierCost(u.type) || 99), 0); // non-carrier planes can't land at sea
}

function routeTo(prev: Map<string, string>, from: string, to: string): string[] {
  const r = [to];
  let t = to;
  while (prev.get(t) !== undefined && prev.get(t) !== from) {
    t = prev.get(t)!;
    r.unshift(t);
  }
  return r;
}

function canPassThrough(rules: Rules, s: GameState, player: string, t: string, domain: Domain, blitz: boolean): boolean {
  if (domain === "air") return true; // planes fly over anything except impassable neutrals
  if (domain === "sea") return enemyUnitsIn(rules, s, t, player).length === 0;
  // land
  if (s.turn.conquered.includes(t) && !s.turn.blitzed.includes(t)) return false;
  if (isFriendlyLand(rules, s, t, player)) return enemyUnitsIn(rules, s, t, player).length === 0;
  return blitz && isBlitzable(rules, s, t, player);
}

function classify(rules: Rules, s: GameState, player: string, t: string, domain: Domain, combat: boolean, units: Unit[]): MoveKind | undefined {
  const enemies = enemyUnitsIn(rules, s, t, player);
  if (domain === "sea") {
    if (enemies.length) return combat ? "attack" : undefined;
    return "move";
  }
  if (domain === "air") {
    if (combat) return enemies.length ? "attack" : isFriendlyLand(rules, s, t, player) || isWater(rules, t) ? "move" : undefined;
    return enemies.length || isEnemyLand(rules, s, t, player) ? undefined : "move";
  }
  // land
  if (isFriendlyLand(rules, s, t, player)) return enemies.length ? (combat ? "attack" : undefined) : "move";
  if (!isEnemyLand(rules, s, t, player) || !combat) return undefined;
  const fighters = enemyUnitsIn(rules, s, t, player, false);
  void units;
  return fighters.length ? "attack" : "capture";
}
