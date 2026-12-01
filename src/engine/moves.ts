// The rules engine: applyMove(def, state, move) -> new state, or a RuleError.
// Pure and deterministic. Rules follow upstream TripleA (WW2V2 / Revised):
// see AbstractPlaceDelegate, PurchaseDelegate and AbstractEndTurnDelegate.

import type { GameDef, Step } from "../model/game";
import type { GameState, Unit } from "./state";
import { rulesFor, type Rules } from "./rules";
import { assignTransports, canLandAt, destinations, domainOf } from "./movement";
import { combatants, fightRound, pendingBattles, rollDie } from "./battle";

export type Move =
  | { kind: "buy"; items: Record<string, number> } // production rule -> count
  | { kind: "place"; territory: string; unit: string; count?: number }
  | { kind: "move"; from: string; unitIds: number[]; to: string }
  | { kind: "fight"; territory: string } // one round
  | { kind: "retreat"; territory: string }
  | { kind: "research"; tech: string; dice: number }
  | { kind: "endStep" };

export class RuleError extends Error {}

/** Steps that wait for the player. Everything else runs automatically. */
const INTERACTIVE = new Set(["tech", "purchase", "move", "battle", "place"]);

export function currentStep(def: GameDef, state: GameState): Step {
  return def.steps[state.stepIndex];
}

export function currentPlayer(def: GameDef, state: GameState): string | undefined {
  return currentStep(def, state)?.player;
}

export function applyMove(def: GameDef, state: GameState, move: Move): GameState {
  const rules = rulesFor(def);
  const s: GameState = structuredClone(state);
  const step = currentStep(def, s);
  const player = step.player;
  if (!player) throw new RuleError("No player is acting right now.");

  switch (move.kind) {
    case "buy": {
      if (step.delegate !== "purchase") throw new RuleError("You can only buy in the Buy phase.");
      const options = new Map(rules.buyOptions(player, s.techs?.[player]).map((o) => [o.rule, o]));
      let cost = 0;
      const bought: Record<string, number> = {};
      for (const [rule, n] of Object.entries(move.items)) {
        if (!Number.isInteger(n) || n < 0) throw new RuleError("Bad quantity.");
        if (n === 0) continue;
        const o = options.get(rule);
        if (!o) throw new RuleError(`${player} can't buy ${rule}.`);
        cost += o.cost * n;
        bought[o.unit] = (bought[o.unit] ?? 0) + o.quantity * n;
      }
      const pus = s.resources[player].PUs ?? 0;
      if (cost > pus) throw new RuleError(`That costs ${cost} PUs; you have ${pus}.`);
      s.resources[player].PUs = pus - cost;
      const pool = (s.toPlace[player] ??= {});
      for (const [u, n] of Object.entries(bought)) pool[u] = (pool[u] ?? 0) + n;
      const total = Object.values(bought).reduce((a, b) => a + b, 0);
      if (total) s.log.push(`${player} bought ${describe(bought)} for ${cost} PUs.`);
      return advance(def, rules, s);
    }

    case "place": {
      if (step.delegate !== "place") throw new RuleError("You can only place units in the Place phase.");
      const count = move.count ?? 1;
      if (!Number.isInteger(count) || count < 1) throw new RuleError("Bad quantity.");
      const have = s.toPlace[player]?.[move.unit] ?? 0;
      if (have < count) throw new RuleError(`You have ${have} ${move.unit} to place.`);
      const plan = placementPlan(rules, s, player, move.territory, move.unit, count);
      if (typeof plan === "string") throw new RuleError(plan);
      const list = (s.units[move.territory] ??= []);
      for (let i = 0; i < count; i++) list.push({ id: s.nextUnitId++, type: move.unit, owner: player });
      list.sort((a, b) => (rules.unitOrder.get(a.type) ?? 0) - (rules.unitOrder.get(b.type) ?? 0));
      s.toPlace[player][move.unit] = have - count;
      for (const [producer, n] of Object.entries(plan)) s.turn.produced[producer] = (s.turn.produced[producer] ?? 0) + n;
      if (rules.isFactory(move.unit)) s.turn.placedFactories.push(move.territory);
      return s;
    }

    case "research": {
      // Revised model (TripleA TechnologyDelegate, WW2V2): pick one tech, buy dice; any 6 gets it.
      if (step.delegate !== "tech") throw new RuleError("Research happens in the Research phase.");
      const t = rules.techList.find((x) => x.id === move.tech);
      if (!t || !t.available) throw new RuleError("That technology isn't available.");
      if ((s.techs[player] ??= []).includes(t.id)) throw new RuleError(`You already have ${t.name.toLowerCase()}.`);
      if (!Number.isInteger(move.dice) || move.dice < 1) throw new RuleError("Buy at least one die.");
      const cost = move.dice * rules.techCost(player);
      if (cost > (s.resources[player].PUs ?? 0)) throw new RuleError(`That costs ${cost} PUs.`);
      s.resources[player].PUs -= cost;
      const rolls = Array.from({ length: move.dice }, () => rollDie(s));
      const success = rolls.includes(6);
      if (success) s.techs[player].push(t.id);
      s.lastResearch = { player, tech: t.id, rolls, success, cost };
      s.log.push(success ? `${player} developed ${t.name.toLowerCase()}.` : `${player} spent ${cost} PUs on research without a breakthrough.`);
      return advance(def, rules, s);
    }

    case "move": {
      if (step.delegate !== "move") throw new RuleError("You can only move units in the Attack or Move phase.");
      const combat = !/noncombat/i.test(step.name);
      const here = s.units[move.from] ?? [];
      const ids = new Set(move.unitIds);
      const units = here.filter((u) => ids.has(u.id));
      if (units.length !== ids.size || !units.length) throw new RuleError("Those units aren't there.");
      if (units.some((u) => u.owner !== player)) throw new RuleError("You can only move your own units.");
      const dest = destinations(rules, s, player, move.from, units, combat).find((d) => d.to === move.to);
      if (!dest) throw new RuleError(`Those units can't reach ${move.to}${combat ? "" : " outside combat"}.`);
      // Ships carry their cargo; carriers carry planes that haven't moved this turn.
      const passengers: Unit[] = [];
      if (units.every((u) => rules.isSea(u.type))) {
        const shipIds = new Set(units.map((u) => u.id));
        passengers.push(...here.filter((u) => u.transportedBy !== undefined && shipIds.has(u.transportedBy)));
        let deck = units.reduce((a, u) => a + rules.carrierCapacity(u.type), 0);
        for (const p of here.filter((u) => u.owner === player && rules.isAir(u.type) && !u.moved && rules.carrierCost(u.type))) {
          if (deck < rules.carrierCost(p.type)) break;
          deck -= rules.carrierCost(p.type);
          passengers.push(p);
        }
      }
      const moving = new Set([...units, ...passengers].map((u) => u.id));
      s.units[move.from] = here.filter((u) => !moving.has(u.id));
      // Blitzing through empty enemy land takes it on the way.
      for (const t of dest.route.slice(0, -1)) {
        if (!rules.territories.get(t)?.water && s.owners[t] && !rules.allied(s.owners[t], player)) {
          conquer(rules, s, t, player);
          s.turn.blitzed.push(t);
        }
      }
      const unloading = units.every((u) => u.transportedBy !== undefined);
      if (dest.kind === "load") {
        const plan = assignTransports(rules, s, player, move.to, units)!;
        for (const u of units) {
          u.transportedBy = plan.get(u.id);
          u.moved = rules.units.get(u.type)?.movement ?? 1; // boarding ends a land unit's own move
        }
      } else if (unloading) {
        const phase = combat ? "combat" : "noncombat";
        for (const t of here.filter((x) => units.some((u) => u.transportedBy === x.id))) {
          t.unloadedTo = move.to;
          t.unloadedInStep = phase;
          t.moved = rules.units.get(t.type)?.movement ?? t.moved; // a transport stops once it unloads
        }
        for (const u of units) {
          delete u.transportedBy;
          u.unloaded = true;
          u.moved = rules.units.get(u.type)?.movement ?? 1;
          if (dest.kind !== "move") {
            u.amphibious = true;
            u.cameFrom = move.from;
          }
        }
        if (dest.kind !== "move") {
          const l = ((s.turn.landings ??= {})[move.to] ??= []);
          if (!l.includes(move.from)) l.push(move.from);
        }
      } else {
        for (const u of units) {
          u.moved = (u.moved ?? 0) + (dest.airRoute && rules.isAir(u.type) ? dest.airRoute.length : dest.route.length);
          if (combat && dest.kind === "attack") u.cameFrom = dest.route.length > 1 ? dest.route[dest.route.length - 2] : move.from;
        }
      }
      const list = (s.units[move.to] ??= []);
      list.push(...units, ...passengers);
      list.sort((a, b) => (rules.unitOrder.get(a.type) ?? 0) - (rules.unitOrder.get(b.type) ?? 0));
      if (dest.kind === "capture") conquer(rules, s, move.to, player);
      return s;
    }

    case "fight": {
      if (step.delegate !== "battle") throw new RuleError("Battles are fought in the Battles phase.");
      if (!pendingBattles(rules, s, player).includes(move.territory)) throw new RuleError(`No battle in ${move.territory}.`);
      const report = fightRound(rules, s, move.territory, player);
      s.lastBattle = report;
      if (report.result === "attackerWon") {
        const { attackers } = combatants(rules, s, move.territory, player);
        const ti = rules.territories.get(move.territory)!;
        // Only land units take territory; planes alone can't.
        if (!ti.water && attackers.some((u) => domainOf(rules, u.type) === "land")) conquer(rules, s, move.territory, player);
        s.log.push(`${player} won the battle in ${move.territory}.`);
      } else if (report.result === "defenderWon") {
        s.log.push(`${player} lost the battle in ${move.territory}.`);
      }
      return s;
    }

    case "retreat": {
      if (step.delegate !== "battle") throw new RuleError("You can only retreat during a battle.");
      if (!s.battleRounds[move.territory]) throw new RuleError("Retreat after fighting at least one round.");
      const { attackers: all } = combatants(rules, s, move.territory, player);
      const attackers = all.filter((u) => !u.amphibious); // troops landed from the sea can't retreat
      if (!attackers.length) throw new RuleError("Troops that landed from the sea can't retreat.");
      const back = mostCommon(attackers.filter((u) => !rules.isAir(u.type)).map((u) => u.cameFrom).filter(Boolean) as string[]);
      const ids = new Set(attackers.map((u) => u.id));
      s.units[move.territory] = (s.units[move.territory] ?? []).filter((u) => !ids.has(u.id));
      for (const u of attackers) {
        const to = rules.isAir(u.type) ? u.cameFrom ?? back : back ?? u.cameFrom;
        if (!to) continue;
        (s.units[to] ??= []).push(u);
      }
      if (attackers.length === all.length) delete s.battleRounds[move.territory];
      s.lastBattle = { territory: move.territory, round: 0, dice: [], attackerLost: [], defenderLost: [], damaged: [], result: "retreated" };
      s.log.push(`${player} retreated from ${move.territory}.`);
      return s;
    }

    case "endStep": {
      if (!INTERACTIVE.has(step.delegate)) throw new RuleError("Nothing to end.");
      if (step.delegate === "battle" && pendingBattles(rules, s, player).length)
        throw new RuleError("Fight or retreat from every battle first.");
      if (step.delegate === "move" && /noncombat/i.test(step.name)) removeStrandedAir(rules, s, player);
      if (step.delegate === "place") {
        // TripleA: units bought but not placed are lost.
        const left = Object.entries(s.toPlace[player] ?? {}).filter(([, n]) => n > 0);
        if (left.length) s.log.push(`${player} lost ${describe(Object.fromEntries(left))} that weren't placed.`);
        s.toPlace[player] = {};
      }
      return advance(def, rules, s);
    }
  }
}

/** Moves to the next interactive step, running automatic steps (income, end of round) on the way. */
function advance(def: GameDef, rules: Rules, s: GameState): GameState {
  for (let guard = 0; guard < def.steps.length * 2; guard++) {
    s.stepIndex = (s.stepIndex + 1) % def.steps.length;
    const step = def.steps[s.stepIndex];
    if (step.maxRunCount === 1) continue; // init and bids: only before round 1
    if (step.delegate === "endTurn" && step.player) collectIncome(rules, s, step.player);
    if (step.delegate === "endRound") s.round++;
    if (step.player && INTERACTIVE.has(step.delegate)) return s;
  }
  throw new Error("No interactive step found in the game sequence.");
}

function collectIncome(rules: Rules, s: GameState, player: string) {
  // TripleA: can't collect unless you hold your own capital.
  const caps = rules.capitals.get(player) ?? [];
  const holdsCapital = caps.length === 0 || caps.some((c) => s.owners[c] === player);
  if (!holdsCapital) {
    s.log.push(`${player} collect nothing: their capital is held by the enemy.`);
  } else {
    let add = 0;
    for (const [t, owner] of Object.entries(s.owners)) if (owner === player) add += rules.territories.get(t)?.production ?? 0;
    s.resources[player].PUs = (s.resources[player].PUs ?? 0) + add;
    s.log.push(`${player} collect ${add} PUs; they have ${s.resources[player].PUs}.`);
  }
  s.turn = { conquered: [], produced: {}, placedFactories: [], blitzed: [], landings: {} };
  for (const list of Object.values(s.units))
    for (const u of list) {
      delete u.moved;
      delete u.inCombat;
      delete u.cameFrom;
      delete u.unloaded;
      delete u.amphibious;
      delete u.unloadedTo;
      delete u.unloadedInStep;
    }
  delete s.lastBattle;
}

/**
 * Takes a territory (TripleA BattleTracker.takeOver): an ally's original territory
 * goes back to them if they hold their capital; capturing a capital takes the
 * owner's PUs; factories and AA guns change hands.
 */
export function conquer(rules: Rules, s: GameState, t: string, player: string) {
  const prev = s.owners[t];
  const orig = rules.territories.get(t)?.originalOwner;
  let newOwner = player;
  if (orig && orig !== player && rules.allied(orig, player)) {
    const caps = rules.capitals.get(orig) ?? [];
    if (caps.some((c) => s.owners[c] === orig)) newOwner = orig;
  }
  if (prev && !rules.allied(prev, player) && (rules.capitals.get(prev) ?? []).includes(t)) {
    const loot = s.resources[prev]?.PUs ?? 0;
    s.resources[prev].PUs = 0;
    s.resources[player].PUs = (s.resources[player].PUs ?? 0) + loot;
    s.log.push(`${player} captured ${prev}' capital and took ${loot} PUs.`);
  }
  s.owners[t] = newOwner;
  for (const u of s.units[t] ?? []) if (!rules.allied(u.owner, player)) u.owner = newOwner; // infrastructure
  if (!s.turn.conquered.includes(t)) s.turn.conquered.push(t);
  s.log.push(newOwner === player ? `${player} took ${t}.` : `${player} liberated ${t} for ${newOwner}.`);
}

/** End of non-combat move: planes with nowhere to land are lost (TripleA removeAirThatCantLand). */
function removeStrandedAir(rules: Rules, s: GameState, player: string) {
  for (const [t, list] of Object.entries(s.units)) {
    const planes = list.filter((u) => u.owner === player && rules.isAir(u.type));
    if (!planes.length) continue;
    const water = rules.territories.get(t)?.water;
    let lost: typeof planes = [];
    if (!water) {
      if (!canLandAt(rules, s, t, player, 0)) lost = planes;
    } else {
      // Carriers in this sea zone hold planes up to their capacity; the rest are lost.
      const others = list.filter((u) => !(u.owner === player && rules.isAir(u.type)));
      let room = others.filter((u) => rules.allied(u.owner, player)).reduce((a, u) => a + rules.carrierCapacity(u.type), 0)
        - others.filter((u) => rules.allied(u.owner, player)).reduce((a, u) => a + rules.carrierCost(u.type), 0);
      for (const p of planes) {
        const c = rules.carrierCost(p.type);
        if (c && room >= c) room -= c;
        else lost.push(p);
      }
    }
    if (lost.length) {
      const ids = new Set(lost.map((u) => u.id));
      s.units[t] = list.filter((u) => !ids.has(u.id));
      s.log.push(`${player} lost ${lost.length} plane${lost.length > 1 ? "s" : ""} with nowhere to land near ${t}.`);
    }
  }
}

function mostCommon(xs: string[]): string | undefined {
  const c = new Map<string, number>();
  for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
  return [...c.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// ---------- placement (TripleA AbstractPlaceDelegate, WW2V2) ----------

/** A factory that may produce this step: owned, held since the turn began, present at the start of the step. */
function canProduceFrom(rules: Rules, s: GameState, player: string, t: string): boolean {
  if (rules.territories.get(t)?.water) return false;
  if (s.owners[t] !== player || s.turn.conquered.includes(t)) return false;
  if (s.turn.placedFactories.includes(t)) return false; // new factories produce from next turn
  return (s.units[t] ?? []).some((u) => u.owner === player && rules.isFactory(u.type));
}

/** Units this producer can still place this turn (its territory's production value). */
export function capacityLeft(rules: Rules, s: GameState, producer: string): number {
  return Math.max(0, (rules.territories.get(producer)?.production ?? 0) - (s.turn.produced[producer] ?? 0));
}

/**
 * Where `count` of `unit` placed in `to` would be produced from, as producer -> count.
 * Constructions (factories) don't use capacity: they map to {}. Returns an error string if not allowed.
 */
export function placementPlan(
  rules: Rules,
  s: GameState,
  player: string,
  to: string,
  unit: string,
  count: number
): Record<string, number> | string {
  const ti = rules.territories.get(to);
  if (!ti) return "Unknown territory.";

  if (rules.isConstruction(unit)) {
    if (ti.water) return "Factories go on land.";
    if (s.owners[to] !== player) return `You don't own ${to}.`;
    if (s.turn.conquered.includes(to)) return `${to} was taken this turn; build there next turn.`;
    if ((s.units[to] ?? []).some((u) => rules.isFactory(u.type))) return `${to} already has a factory.`;
    if (count > 1) return "Only one factory per territory.";
    return {};
  }

  if (!ti.water) {
    if (rules.isSea(unit)) return "Ships go in a sea zone next to a factory.";
    if (!canProduceFrom(rules, s, player, to)) {
      if (s.owners[to] !== player) return `You don't own ${to}.`;
      if (s.turn.conquered.includes(to)) return `${to} was taken this turn and can't produce until next turn.`;
      if (s.turn.placedFactories.includes(to)) return `The new factory in ${to} produces from next turn.`;
      return `No factory in ${to}.`;
    }
    const left = capacityLeft(rules, s, to);
    if (left < count) return left ? `${to} can produce ${left} more this turn.` : `${to} has produced all it can this turn.`;
    return { [to]: count };
  }

  // Sea zone: ships, or carrier planes onto carriers, from adjacent factories.
  if (rules.isLand(unit)) return "Land units can't be placed at sea.";
  if (rules.isAir(unit)) {
    const cost = rules.carrierCost(unit);
    if (!cost) return "Planes go on land, or fighters onto carriers.";
    const here = s.units[to] ?? [];
    const capacity = here.filter((u) => rules.allied(u.owner, player)).reduce((a, u) => a + rules.carrierCapacity(u.type), 0);
    const used = here.filter((u) => rules.allied(u.owner, player)).reduce((a, u) => a + rules.carrierCost(u.type), 0);
    if (capacity - used < cost * count) return "Not enough carrier space here.";
  }
  const producers = (rules.neighbours.get(to) ?? [])
    .filter((t) => canProduceFrom(rules, s, player, t))
    .sort((a, b) => capacityLeft(rules, s, b) - capacityLeft(rules, s, a));
  if (!producers.length) return `No factory next to ${to}.`;
  const plan: Record<string, number> = {};
  let need = count;
  for (const p of producers) {
    const take = Math.min(need, capacityLeft(rules, s, p));
    if (take > 0) plan[p] = take;
    need -= take;
    if (!need) break;
  }
  if (need > 0) return "The factories next to this sea zone have produced all they can this turn.";
  return plan;
}

/** Every territory where at least one of `unit` can be placed right now. */
export function placeableTerritories(def: GameDef, s: GameState, unit: string): string[] {
  const rules = rulesFor(def);
  const player = currentPlayer(def, s);
  if (!player || currentStep(def, s).delegate !== "place") return [];
  return def.territories.map((t) => t.name).filter((t) => typeof placementPlan(rules, s, player, t, unit, 1) !== "string");
}

function describe(units: Record<string, number>): string {
  return Object.entries(units)
    .filter(([, n]) => n > 0)
    .map(([u, n]) => `${n} ${u}`)
    .join(", ");
}

export type { Unit };
