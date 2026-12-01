// Battles (TripleA MustFightBattle, WW2V2 / Revised rules).
// Order per round: subs' surprise strike (unless the other side has a destroyer),
// then everyone else fires; casualties are removed together. AA guns fire once at
// attacking planes before round 1. Infantry +1 with artillery (1:1). Battleships
// take two hits. Planes can't hit subs without a friendly destroyer; subs can't hit planes.
// Casualties are chosen automatically: damage a two-hit unit first, then cheapest first
// (the design doc's `auto-defend` rule; the attacker uses the same order for now).

import type { GameState, Unit } from "./state";
import type { Rules } from "./rules";

export interface DiceRoll {
  side: "attacker" | "defender";
  label: string; // e.g. "Surprise strike", "AA fire", "Attack"
  rolls: { unit: string; value: number; target: number; hit: boolean }[];
}

export interface RoundReport {
  territory: string;
  defender?: string; // who defended (the territory may have changed hands since)
  round: number;
  dice: DiceRoll[];
  attackerLost: string[]; // unit types
  defenderLost: string[];
  damaged: string[];
  result?: "attackerWon" | "defenderWon" | "draw" | "retreated";
}

// ---------- dice: mulberry32 kept in state.seed ----------
export function rollDie(s: GameState): number {
  let t = (s.seed = (s.seed + 0x6d2b79f5) | 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (((t ^ (t >>> 14)) >>> 0) % 6) + 1;
}

const opt = (r: Rules, type: string) => r.units.get(type)?.options ?? {};
const isSub = (r: Rules, t: string) => opt(r, t).isSub === "true";
const isDestroyer = (r: Rules, t: string) => opt(r, t).isDestroyer === "true";
const isAA = (r: Rules, t: string) => opt(r, t).isAA === "true";
const hitPoints = (r: Rules, t: string) => Number(opt(r, t).hitPoints ?? 1);
const fights = (r: Rules, t: string) => !r.isConstruction(t) && !isAA(r, t);

export function combatants(rules: Rules, s: GameState, territory: string, attacker: string) {
  const all = (s.units[territory] ?? []).filter((u) => u.transportedBy === undefined); // cargo doesn't fight
  return {
    attackers: all.filter((u) => rules.allied(u.owner, attacker) && u.owner === attacker && fights(rules, u.type)),
    defenders: all.filter((u) => !rules.allied(u.owner, attacker) && fights(rules, u.type)),
    defendingAA: all.filter((u) => !rules.allied(u.owner, attacker) && isAA(rules, u.type)),
  };
}

/** Territories where the current attacker has a battle to fight. */
export function pendingBattles(rules: Rules, s: GameState, attacker: string): string[] {
  return Object.keys(s.units).filter((t) => {
    const { attackers, defenders } = combatants(rules, s, t, attacker);
    return attackers.length > 0 && defenders.length > 0;
  });
}

/** Fights one round in `territory`. Mutates `s` (callers pass a clone). */
export function fightRound(rules: Rules, s: GameState, territory: string, attacker: string): RoundReport {
  const round = (s.battleRounds[territory] ?? 0) + 1;
  s.battleRounds[territory] = round;
  const report: RoundReport = { territory, round, dice: [], attackerLost: [], defenderLost: [], damaged: [] };
  const { attackers, defenders, defendingAA } = combatants(rules, s, territory, attacker);
  report.defender = defenders[0]?.owner ?? defendingAA[0]?.owner;
  for (const u of [...attackers, ...defenders]) u.inCombat = true;

  // AA fire before the first round: one die per attacking plane, hits on 1.
  if (round === 1 && defendingAA.length) {
    const planes = attackers.filter((u) => rules.isAir(u.type));
    if (planes.length) {
      const roll: DiceRoll = { side: "defender", label: "AA fire", rolls: [] };
      const downed: Unit[] = [];
      for (const p of planes) {
        const v = rollDie(s);
        roll.rolls.push({ unit: "aaGun", value: v, target: 1, hit: v <= 1 });
        if (v <= 1) downed.push(p);
      }
      report.dice.push(roll);
      remove(rules, s, territory, downed, report.attackerLost);
    }
  }

  const live = () => combatants(rules, s, territory, attacker);
  const hasDestroyer = (us: Unit[]) => us.some((u) => isDestroyer(rules, u.type));

  // Surprise strike: subs fire first when the other side has no destroyer; their victims don't fire back.
  {
    const { attackers: a, defenders: d } = live();
    const aSubs = hasDestroyer(d) ? [] : a.filter((u) => isSub(rules, u.type));
    const dSubs = hasDestroyer(a) ? [] : d.filter((u) => isSub(rules, u.type));
    const aHits = aSubs.length ? fire(rules, s, aSubs, a, "attacker", "Surprise strike", report) : 0;
    const dHits = dSubs.length ? fire(rules, s, dSubs, d, "defender", "Surprise strike", report) : 0;
    takeHits(rules, s, territory, d, aHits, { subHits: true, enemyHasDestroyer: hasDestroyer(a) }, report.defenderLost, report.damaged);
    takeHits(rules, s, territory, a, dHits, { subHits: true, enemyHasDestroyer: hasDestroyer(d) }, report.attackerLost, report.damaged);
  }

  // Shore bombardment (round 1 of a landing): battleships in the sea zones the troops
  // came from, that haven't fought at sea this turn, fire once; their hits land with the general fire.
  let bombardHits = 0;
  if (round === 1 && (s.turn.landings?.[territory]?.length ?? 0) > 0 && attackers.some((u) => u.amphibious)) {
    const ships = (s.turn.landings![territory] ?? []).flatMap((z) =>
      (s.units[z] ?? []).filter((u) => u.owner === attacker && opt(rules, u.type).canBombard === "true" && !u.inCombat)
    );
    bombardHits = fire(rules, s, ships, ships, "attacker", "Bombardment", report);
    for (const sh of ships) sh.inCombat = true;
  }

  // General fire: everyone left who hasn't fired yet, both sides at once.
  {
    const { attackers: a, defenders: d } = live();
    const aFirers = a.filter((u) => !(isSub(rules, u.type) && !hasDestroyer(d)));
    const dFirers = d.filter((u) => !(isSub(rules, u.type) && !hasDestroyer(a)));
    const aDest = hasDestroyer(a), dDest = hasDestroyer(d);
    const air = (u: Unit) => rules.isAir(u.type);
    const sub = (u: Unit) => isSub(rules, u.type);
    const other = (u: Unit) => !air(u) && !sub(u);
    const aAir = fire(rules, s, aFirers.filter(air), a, "attacker", "Planes", report);
    const aSub = fire(rules, s, aFirers.filter(sub), a, "attacker", "Subs", report);
    const aRest = fire(rules, s, aFirers.filter(other), a, "attacker", "Attack", report);
    const dAir = fire(rules, s, dFirers.filter(air), d, "defender", "Planes", report);
    const dSub = fire(rules, s, dFirers.filter(sub), d, "defender", "Subs", report);
    const dRest = fire(rules, s, dFirers.filter(other), d, "defender", "Defence", report);
    // Casualties come off together: apply after all dice are rolled.
    takeHits(rules, s, territory, d, aAir, { airHits: true, enemyHasDestroyer: aDest }, report.defenderLost, report.damaged);
    takeHits(rules, s, territory, d, aSub, { subHits: true, enemyHasDestroyer: aDest }, report.defenderLost, report.damaged);
    takeHits(rules, s, territory, d, aRest + bombardHits, { enemyHasDestroyer: aDest }, report.defenderLost, report.damaged);
    takeHits(rules, s, territory, a, dAir, { airHits: true, enemyHasDestroyer: dDest }, report.attackerLost, report.damaged);
    takeHits(rules, s, territory, a, dSub, { subHits: true, enemyHasDestroyer: dDest }, report.attackerLost, report.damaged);
    takeHits(rules, s, territory, a, dRest, { enemyHasDestroyer: dDest }, report.attackerLost, report.damaged);
  }

  const { attackers: a, defenders: d } = live();
  if (!d.length || !a.length) {
    report.result = !d.length && a.length ? "attackerWon" : !a.length && d.length ? "defenderWon" : "draw";
    delete s.battleRounds[territory];
  }
  return report;
}

/** Rolls for `firers`; returns hits. Infantry get +1 attacking alongside artillery (one per artillery). */
function fire(rules: Rules, s: GameState, firers: Unit[], side: Unit[], who: "attacker" | "defender", label: string, report: RoundReport): number {
  if (!firers.length) return 0;
  let support = who === "attacker" ? side.filter((u) => opt(rules, u.type).artillery === "true").length : 0;
  const roll: DiceRoll = { side: who, label, rolls: [] };
  let hits = 0;
  for (const u of firers) {
    const st = rules.units.get(u.type)!;
    const techs = s.techs?.[u.owner] ?? [];
    let target = who === "attacker" ? st.attack + rules.attackBonus(u.type, techs) : st.defense + rules.defenseBonus(u.type, techs);
    if (who === "attacker" && support > 0 && opt(rules, u.type).artillerySupportable === "true") {
      target += 1;
      support--;
    }
    if (target <= 0) continue;
    // Heavy bombers roll more than one die; each can hit (no LHTR).
    const n = who === "attacker" ? rules.diceRolls(u.type, techs) : 1;
    for (let i = 0; i < n; i++) {
      const v = rollDie(s);
      const hit = v <= target;
      roll.rolls.push({ unit: u.type, value: v, target, hit });
      if (hit) hits++;
    }
  }
  if (roll.rolls.length) report.dice.push(roll);
  return hits;
}

/**
 * Applies `hits` to `side`. Subs' hits can't take planes; planes' hits can't take subs
 * unless the firing side has a destroyer. Two-hit units absorb a hit first.
 */
function takeHits(
  rules: Rules,
  s: GameState,
  territory: string,
  side: Unit[],
  hits: number,
  how: { subHits?: boolean; airHits?: boolean; enemyHasDestroyer: boolean },
  lost: string[],
  damaged: string[]
) {
  if (hits <= 0) return;
  const alive = side.filter((u) => (s.units[territory] ?? []).includes(u));
  const eligible = alive.filter((u) => {
    if (how.subHits && rules.isAir(u.type)) return false;
    if (how.airHits && isSub(rules, u.type) && !how.enemyHasDestroyer) return false;
    return true;
  });
  const dead: Unit[] = [];
  // 1) absorb with undamaged multi-hit units
  for (const u of eligible) {
    if (hits <= 0) break;
    if (hitPoints(rules, u.type) > 1 && (u.hits ?? 0) < hitPoints(rules, u.type) - 1) {
      u.hits = (u.hits ?? 0) + 1;
      damaged.push(u.type);
      hits--;
    }
  }
  // 2) cheapest first
  const order = eligible
    .filter((u) => !dead.includes(u))
    .sort((a, b) => (rules.units.get(a.type)?.cost ?? 99) - (rules.units.get(b.type)?.cost ?? 99) || (rules.unitOrder.get(a.type) ?? 0) - (rules.unitOrder.get(b.type) ?? 0));
  for (const u of order) {
    if (hits <= 0) break;
    dead.push(u);
    hits--;
  }
  remove(rules, s, territory, dead, lost);
}

function remove(rules: Rules, s: GameState, territory: string, dead: Unit[], lost: string[]) {
  if (!dead.length) return;
  const ids = new Set(dead.map((u) => u.id));
  // Cargo goes down with its transport.
  for (const u of s.units[territory] ?? []) if (u.transportedBy !== undefined && ids.has(u.transportedBy)) { ids.add(u.id); lost.push(u.type); }
  s.units[territory] = (s.units[territory] ?? []).filter((u) => !ids.has(u.id));
  for (const u of dead) lost.push(u.type);
  void rules;
}
