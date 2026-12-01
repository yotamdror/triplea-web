import { describe, expect, it } from "vitest";
import fs from "node:fs";
import type { GameDef } from "../src/model/game";
import { initialState, type GameState } from "../src/engine/state";
import { applyMove, currentPlayer, currentStep, placeableTerritories, RuleError, type Move } from "../src/engine/moves";

const def: GameDef = JSON.parse(fs.readFileSync("public/maps/revised/game.json", "utf8"));
const play = (s: GameState, ...moves: Move[]) => moves.reduce((st, m) => applyMove(def, st, m), s);
const end: Move = { kind: "endStep" };
const delegate = (s: GameState) => currentStep(def, s).delegate;
const count = (s: GameState, t: string, type: string, owner: string) =>
  (s.units[t] ?? []).filter((u) => u.type === type && u.owner === owner).length;

/** From the start of Russia's turn to its Place phase, having bought `items`. */
function russiaToPlace(items: Record<string, number>) {
  let s = initialState("revised", def);
  s = play(s, end); // research -> buy
  expect(delegate(s)).toBe("purchase");
  s = play(s, { kind: "buy", items }); // -> attack
  s = play(s, end, end, end); // attack, battles, move -> place
  expect(delegate(s)).toBe("place");
  return s;
}

describe("turn sequence", () => {
  it("walks Russia's phases in order", () => {
    let s = initialState("revised", def);
    const seen = [delegate(s)];
    s = play(s, end);
    seen.push(delegate(s));
    s = play(s, { kind: "buy", items: {} });
    for (let i = 0; i < 3; i++) {
      seen.push(delegate(s));
      s = play(s, end);
    }
    seen.push(delegate(s));
    expect(seen).toEqual(["tech", "purchase", "move", "battle", "move", "place"]);
  });

  it("collects income at the end of the turn and passes to Germany", () => {
    let s = russiaToPlace({});
    s = play(s, end);
    expect(currentPlayer(def, s)).toBe("Germans");
    expect(s.resources.Russians.PUs).toBe(48); // 24 kept + 24 income
  });

  it("goes round all five nations into round 2", () => {
    let s = initialState("revised", def);
    for (let n = 0; n < 5; n++) s = play(s, end, { kind: "buy", items: {} }, end, end, end, end);
    expect(s.round).toBe(2);
    expect(currentPlayer(def, s)).toBe("Russians");
  });
});

describe("buying", () => {
  it("spends PUs and fills the placement pool", () => {
    const s = russiaToPlace({ buyInfantry: 5, buyArmour: 1 });
    expect(s.resources.Russians.PUs).toBe(24 - 15 - 5);
    expect(s.toPlace.Russians).toEqual({ infantry: 5, armour: 1 });
  });

  it("refuses to overspend", () => {
    let s = play(initialState("revised", def), end);
    expect(() => play(s, { kind: "buy", items: { buyInfantry: 9 } })).toThrow(RuleError);
    s = play(s, { kind: "buy", items: { buyInfantry: 8 } });
    expect(s.resources.Russians.PUs).toBe(0);
  });
});

describe("placing (WW2V2)", () => {
  it("limits a factory to its territory's value", () => {
    let s = russiaToPlace({ buyInfantry: 8 });
    // Caucasus is worth 4.
    s = play(s, { kind: "place", territory: "Caucasus", unit: "infantry", count: 4 });
    expect(() => play(s, { kind: "place", territory: "Caucasus", unit: "infantry" })).toThrow(/produced all/);
    s = play(s, { kind: "place", territory: "Russia", unit: "infantry", count: 4 });
    expect(count(s, "Russia", "infantry", "Russians")).toBeGreaterThanOrEqual(4);
    expect(s.toPlace.Russians.infantry).toBe(0);
  });

  it("only places at factories you own", () => {
    const s = russiaToPlace({ buyInfantry: 1 });
    expect(() => play(s, { kind: "place", territory: "Karelia S.S.R.", unit: "infantry" })).toThrow(/No factory/);
    expect(() => play(s, { kind: "place", territory: "Germany", unit: "infantry" })).toThrow(/don't own/);
    expect(placeableTerritories(def, s, "infantry").sort()).toEqual(["Caucasus", "Russia"]);
  });

  it("puts ships in sea zones next to a factory, sharing its limit", () => {
    let s = russiaToPlace({ buySubmarine: 3 });
    const seas = placeableTerritories(def, s, "submarine");
    expect(seas.length).toBeGreaterThan(0);
    for (const z of seas) expect(def.territories.find((t) => t.name === z)?.water).toBe(true);
    s = play(s, { kind: "place", territory: seas[0], unit: "submarine", count: 3 });
    expect(count(s, seas[0], "submarine", "Russians")).toBeGreaterThanOrEqual(3);
  });

  it("builds a new factory on owned land, which can't produce this turn", () => {
    let s = russiaToPlace({ buyFactory: 1, buyInfantry: 1 });
    s = play(s, { kind: "place", territory: "Karelia S.S.R.", unit: "factory" });
    expect(() => play(s, { kind: "place", territory: "Karelia S.S.R.", unit: "infantry" })).toThrow(/next turn/);
  });

  it("loses units that weren't placed", () => {
    let s = russiaToPlace({ buyInfantry: 2 });
    s = play(s, end);
    expect(s.toPlace.Russians).toEqual({});
    expect(s.log.join(" ")).toMatch(/lost 2 infantry/);
  });

  it("collects no income without the capital", () => {
    let s = russiaToPlace({});
    s.owners["Russia"] = "Germans";
    s = play(s, end);
    expect(s.resources.Russians.PUs).toBe(24);
  });
});
