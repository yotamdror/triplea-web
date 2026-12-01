// Game state: plain data, JSON-serialisable. The engine only ever produces a
// new state from an old one plus a move (see moves.ts).

import type { GameDef } from "../model/game";

export interface Unit {
  id: number;
  type: string;
  owner: string;
  hits?: number; // damage taken (two-hit battleships)
  moved?: number; // movement used this turn
  inCombat?: boolean; // fought a battle this turn (land and sea units can't move again)
  cameFrom?: string; // where it attacked from this turn (for retreats)
  transportedBy?: number; // id of the transport carrying this land unit
  unloaded?: boolean; // came off a transport this turn (can't move again)
  amphibious?: boolean; // landed from the sea into a battle (can't retreat)
  unloadedTo?: string; // transports: where this transport unloaded this turn
  unloadedInStep?: string; // transports: the step it unloaded in
}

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
  units: Record<string, Unit[]>; // territory -> units
  resources: Record<string, Record<string, number>>; // player -> resource -> amount
  nextUnitId: number;
  /** Bought this turn, waiting to be placed (player -> unit type -> count). */
  toPlace: Record<string, Record<string, number>>;
  /** Per-turn bookkeeping, cleared at the end of each nation's turn. */
  turn: {
    conquered: string[]; // territories taken this turn (can't produce until next turn)
    produced: Record<string, number>; // producer territory -> units placed from it (non-construction)
    placedFactories: string[]; // territories that got a new factory this turn
    blitzed: string[]; // conquered by blitzing through (can be moved through again)
    landings?: Record<string, string[]>; // territory -> sea zones troops landed from (for bombardment)
  };
  /** Technologies each player has (TripleA techAttachment names, e.g. "jetPower"). */
  techs: Record<string, string[]>;
  /** The most recent research roll, for the research screen. */
  lastResearch?: { player: string; tech: string; rolls: number[]; success: boolean; cost: number };
  /** Rounds fought so far in battles still going (territory -> round). */
  battleRounds: Record<string, number>;
  /** The most recent battle round, for the battle screen. */
  lastBattle?: import("./battle").RoundReport;
  seed: number; // RNG state for dice (battles, research)
  log: string[]; // short human-readable history, newest last
}

export function initialState(mapId: string, game: GameDef, seed = 1): GameState {
  const order = new Map(game.unitTypes.map((u, i) => [u, i]));
  const units: Record<string, Unit[]> = {};
  let nextUnitId = 1;
  for (const p of game.initial.units) {
    const list = (units[p.territory] ??= []);
    for (let i = 0; i < p.quantity; i++) list.push({ id: nextUnitId++, type: p.unitType, owner: p.owner });
  }
  for (const list of Object.values(units)) list.sort((a, b) => (order.get(a.type) ?? 0) - (order.get(b.type) ?? 0));

  const resources: GameState["resources"] = {};
  for (const p of game.players) resources[p.name] = { PUs: 0 };
  for (const r of game.initial.resources) resources[r.player][r.resource] = r.quantity;

  // First step that belongs to a player, skipping one-off steps (bids, init).
  const stepIndex = Math.max(0, game.steps.findIndex((s) => s.player && s.maxRunCount !== 1));

  return {
    mapId,
    round: 1,
    stepIndex,
    owners: { ...game.initial.owners },
    units,
    resources,
    nextUnitId,
    toPlace: {},
    turn: { conquered: [], produced: {}, placedFactories: [], blitzed: [] },
    battleRounds: {},
    techs: Object.fromEntries(
      game.players.map((p) => [
        p.name,
        Object.entries(game.attachments.find((a) => a.name === "techAttachment" && a.attachTo === p.name)?.options ?? {})
          .filter(([, v]) => v === "true")
          .map(([k]) => k),
      ])
    ),
    seed,
    log: [],
  };
}

/** Units grouped by owner and type, in unit-list order (what the map and card show). */
export function stacksOf(units: Unit[] | undefined, order?: Map<string, number>): UnitStack[] {
  const out: UnitStack[] = [];
  for (const u of units ?? []) {
    const s = out.find((x) => x.type === u.type && x.owner === u.owner);
    if (s) s.count++;
    else out.push({ type: u.type, owner: u.owner, count: 1 });
  }
  if (order) out.sort((a, b) => (order.get(a.type) ?? 0) - (order.get(b.type) ?? 0));
  return out;
}

/** Sum of production for territories a player owns (TripleA's income before any bonuses). */
export function income(state: GameState, player: string, production: (t: string) => number): number {
  let total = 0;
  for (const [t, owner] of Object.entries(state.owners)) if (owner === player) total += production(t);
  return total;
}
