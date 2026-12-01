import { describe, expect, it } from "vitest";
import fs from "node:fs";
import type { GameDef } from "../src/model/game";
import { initialState, type GameState } from "../src/engine/state";
import { applyMove, currentStep, RuleError, type Move } from "../src/engine/moves";
import { rulesFor } from "../src/engine/rules";
import { destinations, movementLeft } from "../src/engine/movement";

const def: GameDef = JSON.parse(fs.readFileSync("public/maps/revised/game.json", "utf8"));
const rules = rulesFor(def);
const play = (s: GameState, ...m: Move[]) => m.reduce((st, x) => applyMove(def, st, x), s);

describe("research (Revised model)", () => {
  it("costs 5 PUs a die and moves on to Buy", () => {
    let s = initialState("revised", def, 1);
    s = play(s, { kind: "research", tech: "jetPower", dice: 2 });
    expect(s.resources.Russians.PUs).toBe(14);
    expect(currentStep(def, s).delegate).toBe("purchase");
    expect(s.lastResearch?.rolls).toHaveLength(2);
    expect(s.techs.Russians.includes("jetPower")).toBe(s.lastResearch!.rolls.includes(6));
  });

  it("refuses unaffordable dice and unavailable techs", () => {
    const s = initialState("revised", def, 1);
    expect(() => play(s, { kind: "research", tech: "jetPower", dice: 5 })).toThrow(RuleError);
    expect(() => play(s, { kind: "research", tech: "rocket", dice: 1 })).toThrow(RuleError);
  });

  it("eventually succeeds with enough dice", () => {
    let hit = false;
    for (let seed = 1; seed < 40 && !hit; seed++) {
      const s = play(initialState("revised", def, seed), { kind: "research", tech: "longRangeAir", dice: 4 });
      hit = s.techs.Russians.includes("longRangeAir");
    }
    expect(hit).toBe(true);
  });
});

describe("tech effects", () => {
  it("long-range aircraft adds 2 to plane movement", () => {
    const s = initialState("revised", def);
    const f = (s.units["Russia"] ?? []).find((u) => u.type === "fighter")!;
    expect(movementLeft(rules, f, s)).toBe(4);
    s.techs.Russians.push("longRangeAir");
    expect(movementLeft(rules, f, s)).toBe(6);
  });

  it("industrial technology switches to the cheaper price list", () => {
    const normal = rulesFor(def).buyOptions("Germans").find((o) => o.unit === "infantry")!.cost;
    const cheap = rulesFor(def).buyOptions("Germans", ["industrialTechnology"]).find((o) => o.unit === "infantry")!.cost;
    expect(cheap).toBeLessThan(normal);
  });

  it("jets defend at +1, super subs attack at +1, heavy bombers roll 2", () => {
    expect(rules.defenseBonus("fighter", ["jetPower"])).toBe(1);
    expect(rules.defenseBonus("bomber", ["jetPower"])).toBe(0);
    expect(rules.attackBonus("submarine", ["superSub"])).toBe(1);
    expect(rules.diceRolls("bomber", ["heavyBomber"])).toBe(2);
    void destinations;
  });
});
