// Game state: plain data, JSON-serialisable. The rules engine (later steps)
// only ever produces a new state from an old one plus a move.

import type { GameDef } from "../model/game";

export interface UnitStack {
  type: string;
  owner: string;
  count: number;
}

export interface GameState {
  mapId: string;
  round: number;
  stepIndex: number; // index into GameDef.steps
  owners: Record<string, string | undefined>; // territory -> player
  units: Record<string, UnitStack[]>; // territory -> stacks
  resources: Record<string, Record<string, number>>; // player -> resource -> amount
}

export function initialState(mapId: string, game: GameDef): GameState {
  const units: Record<string, UnitStack[]> = {};
  for (const p of game.initial.units) {
    const list = (units[p.territory] ??= []);
    const stack = list.find((s) => s.type === p.unitType && s.owner === p.owner);
    if (stack) stack.count += p.quantity;
    else list.push({ type: p.unitType, owner: p.owner, count: p.quantity });
  }
  const order = new Map(game.unitTypes.map((u, i) => [u, i]));
  for (const list of Object.values(units)) list.sort((a, b) => (order.get(a.type) ?? 0) - (order.get(b.type) ?? 0));

  const resources: GameState["resources"] = {};
  for (const p of game.players) resources[p.name] = {};
  for (const r of game.initial.resources) resources[r.player][r.resource] = r.quantity;

  // First step that belongs to a player and isn't a bid step.
  const stepIndex = Math.max(
    0,
    game.steps.findIndex((s) => s.player && !/bid/i.test(s.delegate))
  );

  return { mapId, round: 1, stepIndex, owners: { ...game.initial.owners }, units, resources };
}

/** Sum of production for territories a player owns (TripleA's income before bonuses). */
export function income(state: GameState, player: string, production: (t: string) => number): number {
  let total = 0;
  for (const [t, owner] of Object.entries(state.owners)) if (owner === player) total += production(t);
  return total;
}
