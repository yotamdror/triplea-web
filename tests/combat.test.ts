import { describe, expect, it } from "vitest";
import fs from "node:fs";
import type { GameDef } from "../src/model/game";
import { initialState, type GameState, type Unit } from "../src/engine/state";
import { applyMove, conquer, currentStep, RuleError, type Move } from "../src/engine/moves";
import { rulesFor } from "../src/engine/rules";
import { destinations } from "../src/engine/movement";
import { pendingBattles } from "../src/engine/battle";

const def: GameDef = JSON.parse(fs.readFileSync("public/maps/revised/game.json", "utf8"));
const rules = rulesFor(def);
const play = (s: GameState, ...moves: Move[]) => moves.reduce((st, m) => applyMove(def, st, m), s);
const end: Move = { kind: "endStep" };
const ids = (s: GameState, t: string, type: string, owner = "Russians", n = 99) =>
  (s.units[t] ?? []).filter((u) => u.type === type && u.owner === owner).slice(0, n).map((u) => u.id);
const at = (s: GameState, t: string, owner: string) => (s.units[t] ?? []).filter((u) => u.owner === owner).map((u) => u.type).sort();

function russianAttackPhase(seed = 7) {
  let s = initialState("revised", def, seed);
  s = play(s, end, { kind: "buy", items: {} });
  expect(currentStep(def, s).name).toBe("russianCombatMove");
  return s;
}

describe("movement", () => {
  it("lists attacks and moves for infantry next to the front", () => {
    const s = russianAttackPhase();
    const inf = (s.units["Karelia S.S.R."] ?? []).filter((u) => u.type === "infantry") as Unit[];
    const d = destinations(rules, s, "Russians", "Karelia S.S.R.", inf, true);
    const kind = Object.fromEntries(d.map((x) => [x.to, x.kind]));
    expect(kind["West Russia"]).toBe("attack");
    expect(kind["Archangel"]).toBe("move");
    expect(kind["Germany"]).toBeUndefined(); // two away; infantry move 1
  });

  it("armour can't pass through enemy-held territory with units", () => {
    const s = russianAttackPhase();
    const tank = (s.units["Archangel"] ?? []).filter((u) => u.type === "armour");
    const d = destinations(rules, s, "Russians", "Archangel", tank, true).map((x) => x.to);
    expect(d).toContain("West Russia");
    expect(d).toContain("Belorussia"); // via friendly Karelia
    expect(d).not.toContain("Ukraine S.S.R."); // only via West Russia, which has German units
  });

  it("an attack starts a battle; units committed there can't move on", () => {
    let s = russianAttackPhase();
    s = play(s, { kind: "move", from: "Karelia S.S.R.", unitIds: ids(s, "Karelia S.S.R.", "infantry"), to: "West Russia" });
    expect(at(s, "West Russia", "Russians")).toEqual(["infantry", "infantry", "infantry"]);
    expect(() => play(s, { kind: "move", from: "West Russia", unitIds: ids(s, "West Russia", "infantry"), to: "Belorussia" })).toThrow(RuleError);
    s = play(s, end);
    expect(pendingBattles(rules, s, "Russians")).toEqual(["West Russia"]);
    expect(() => play(s, end)).toThrow(/every battle/);
  });

  it("planes keep fuel to land", () => {
    const s = russianAttackPhase();
    const f = (s.units["Karelia S.S.R."] ?? []).filter((u) => u.type === "fighter");
    const d = destinations(rules, s, "Russians", "Karelia S.S.R.", f, true);
    for (const x of d) expect(x.route.length).toBeLessThanOrEqual(4);
    expect(d.map((x) => x.to)).toContain("West Russia");
    // Germany is 2 away: 2 there, 2 back to Karelia: allowed.
    expect(d.map((x) => x.to)).toContain("Germany");
  });

  it("non-combat can't enter enemy land", () => {
    let s = russianAttackPhase();
    s = play(s, end, end); // attack -> battles -> move
    expect(currentStep(def, s).name).toBe("russianNonCombatMove");
    const inf = (s.units["Karelia S.S.R."] ?? []).filter((u) => u.type === "infantry");
    const d = destinations(rules, s, "Russians", "Karelia S.S.R.", inf, false).map((x) => x.to);
    expect(d).toContain("Archangel");
    expect(d).not.toContain("West Russia");
  });
});

describe("battles", () => {
  it("fights rounds until one side is gone, then takes the territory", () => {
    let s = russianAttackPhase(11);
    for (const from of ["Karelia S.S.R.", "Archangel", "Russia", "Caucasus"]) {
      const movable = (s.units[from] ?? []).filter((u) => u.owner === "Russians" && ["infantry", "armour", "artillery"].includes(u.type));
      s = play(s, { kind: "move", from, unitIds: movable.map((u) => u.id), to: "West Russia" });
    }
    s = play(s, end);
    let guard = 0;
    while (pendingBattles(rules, s, "Russians").length && guard++ < 30) s = play(s, { kind: "fight", territory: "West Russia" });
    expect(guard).toBeLessThan(30);
    const russians = at(s, "West Russia", "Russians").length;
    const germans = at(s, "West Russia", "Germans").length;
    expect(russians === 0 || germans === 0).toBe(true);
    if (germans === 0 && russians > 0) expect(s.owners["West Russia"]).toBe("Russians");
    expect(s.lastBattle?.dice.length).toBeGreaterThan(0);
  });

  it("is deterministic for a given seed", () => {
    const run = () => {
      let s = russianAttackPhase(5);
      s = play(s, { kind: "move", from: "Karelia S.S.R.", unitIds: ids(s, "Karelia S.S.R.", "infantry"), to: "West Russia" }, end);
      return play(s, { kind: "fight", territory: "West Russia" }).lastBattle;
    };
    expect(run()).toEqual(run());
  });

  it("retreat sends attackers back where they came from", () => {
    let s = russianAttackPhase(3);
    s = play(s, { kind: "move", from: "Karelia S.S.R.", unitIds: ids(s, "Karelia S.S.R.", "infantry"), to: "West Russia" }, end);
    s = play(s, { kind: "fight", territory: "West Russia" });
    if (pendingBattles(rules, s, "Russians").length) {
      const left = at(s, "West Russia", "Russians").length;
      s = play(s, { kind: "retreat", territory: "West Russia" });
      expect(at(s, "West Russia", "Russians")).toEqual([]);
      expect(at(s, "Karelia S.S.R.", "Russians").filter((t) => t === "infantry").length).toBe(left);
    }
  });

  it("capturing a capital takes its PUs; allies' land is liberated", () => {
    const s = initialState("revised", def);
    s.turn.conquered = [];
    conquer(rules, s, "Germany", "Russians");
    expect(s.resources.Russians.PUs).toBe(24 + 40);
    expect(s.resources.Germans.PUs).toBe(0);
    expect(s.owners["Germany"]).toBe("Russians");
    expect(at(s, "Germany", "Russians")).toContain("factory");
    // A British original territory taken back by Russia goes home to Britain.
    const brit = Object.entries(s.owners).find(([t, o]) => o === "British" && !rules.territories.get(t)?.capitalOf)![0];
    s.owners[brit] = "Germans";
    conquer(rules, s, brit, "Russians");
    expect(s.owners[brit]).toBe("British");
  });
});

describe("mixed moves", () => {
  it("land units and a fighter attack together", () => {
    let s = russianAttackPhase();
    const units = (s.units["Russia"] ?? []).filter((u) => ["infantry", "fighter"].includes(u.type) && u.owner === "Russians");
    const d = destinations(rules, s, "Russians", "Russia", units, true);
    expect(d.map((x) => x.to)).toContain("West Russia");
    s = play(s, { kind: "move", from: "Russia", unitIds: units.map((u) => u.id), to: "West Russia" });
    expect(at(s, "West Russia", "Russians")).toContain("fighter");
  });
});

describe("landing planes", () => {
  it("a plane left in a territory taken this turn is lost; one flown home survives", () => {
    let s = russianAttackPhase(11);
    for (const from of ["Karelia S.S.R.", "Archangel", "Russia", "Caucasus"]) {
      const movable = (s.units[from] ?? []).filter((u) => u.owner === "Russians" && ["infantry", "armour", "artillery", "fighter"].includes(u.type));
      s = play(s, { kind: "move", from, unitIds: movable.map((u) => u.id), to: "West Russia" });
    }
    s = play(s, end);
    while (pendingBattles(rules, s, "Russians").length) s = play(s, { kind: "fight", territory: "West Russia" });
    expect(s.owners["West Russia"]).toBe("Russians");
    s = play(s, end); // -> non-combat move
    const planes = (s.units["West Russia"] ?? []).filter((u) => u.type === "fighter" && u.owner === "Russians");
    expect(planes.length).toBe(2);
    const dest = destinations(rules, s, "Russians", "West Russia", [planes[0]], false).map((d) => d.to);
    expect(dest).toContain("Russia");
    expect(dest).not.toContain("West Russia");
    s = play(s, { kind: "move", from: "West Russia", unitIds: [planes[0].id], to: "Russia" }, end);
    expect(at(s, "West Russia", "Russians")).not.toContain("fighter");
    expect(at(s, "Russia", "Russians")).toContain("fighter");
    expect(s.log.join(" ")).toMatch(/lost 1 plane/);
  });
});
