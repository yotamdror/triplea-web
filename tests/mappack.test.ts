import { describe, expect, it } from "vitest";
import fs from "node:fs";
import type { GameDef, Geo } from "../src/model/game";
import { territoryInfo, unitStats } from "../src/model/game";
import { initialState, income, stacksOf } from "../src/engine/state";

const game: GameDef = JSON.parse(fs.readFileSync("public/maps/revised/game.json", "utf8"));
const geo: Geo = JSON.parse(fs.readFileSync("public/maps/revised/geo.json", "utf8"));

describe("WWII Revised map pack", () => {
  it("matches the TripleA XML", () => {
    expect(game.name).toBe("World War II Revised");
    expect(game.players.map((p) => p.name)).toEqual(["Russians", "Germans", "British", "Japanese", "Americans"]);
    expect(game.unitTypes).toHaveLength(12);
    expect(game.territories.length).toBeGreaterThan(140);
  });

  it("has geometry for every territory", () => {
    for (const t of game.territories) {
      expect(geo.polygons[t.name], t.name).toBeDefined();
      expect(geo.centers[t.name], t.name).toBeDefined();
    }
  });

  it("connections only name real territories", () => {
    const names = new Set(game.territories.map((t) => t.name));
    for (const [a, b] of game.connections) {
      expect(names.has(a), a).toBe(true);
      expect(names.has(b), b).toBe(true);
    }
  });

  it("reads unit stats and costs", () => {
    const s = unitStats(game);
    expect(s.get("infantry")).toMatchObject({ attack: 1, defense: 2, movement: 1, cost: 3 });
    expect(s.get("fighter")?.isAir).toBe(true);
    expect(s.get("battleship")?.isSea).toBe(true);
  });

  it("sets up the opening position", () => {
    const st = initialState("revised", game);
    expect(st.resources.Russians.PUs).toBe(24);
    expect(st.resources.Germans.PUs).toBe(40);
    expect(st.owners["Germany"]).toBe("Germans");
    expect(stacksOf(st.units["Karelia S.S.R."])).toContainEqual({ type: "infantry", owner: "Russians", count: 3 });
    expect(game.steps[st.stepIndex].name).toBe("russianTech");
    const info = territoryInfo(game);
    expect(info.get("Germany")).toMatchObject({ production: 10, capitalOf: "Germans", victoryCity: true });
    // Revised opening incomes: Russia 24, Germany 40, UK 30, Japan 30, USA 42.
    const prod = (t: string) => info.get(t)?.production ?? 0;
    expect(["Russians", "Germans", "British", "Japanese", "Americans"].map((p) => income(st, p, prod))).toEqual([24, 40, 30, 30, 42]);
  });
});

import { turnPhases } from "../src/ui/phases";
describe("phase bar", () => {
  it("groups a Revised turn into its phases", () => {
    const st = initialState("revised", game);
    const { list, current } = turnPhases(game, st.stepIndex);
    expect(list.map((p) => p.label)).toEqual(["Research", "Buy", "Attack", "Battles", "Move", "Place"]);
    expect(current).toBe(0);
  });
});
