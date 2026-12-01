// The rules engine: applyMove(def, state, move) -> new state, or a RuleError.
// Pure and deterministic. Rules follow upstream TripleA (WW2V2 / Revised):
// see AbstractPlaceDelegate, PurchaseDelegate and AbstractEndTurnDelegate.

import type { GameDef, Step } from "../model/game";
import type { GameState, Unit } from "./state";
import { rulesFor, type Rules } from "./rules";

export type Move =
  | { kind: "buy"; items: Record<string, number> } // production rule -> count
  | { kind: "place"; territory: string; unit: string; count?: number }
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
      const options = new Map(rules.buyOptions(player).map((o) => [o.rule, o]));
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

    case "endStep": {
      if (!INTERACTIVE.has(step.delegate)) throw new RuleError("Nothing to end.");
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
  s.turn = { conquered: [], produced: {}, placedFactories: [] };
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
