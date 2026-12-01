import { describe, expect, it } from "vitest";
import fs from "node:fs";
import type { GameDef } from "../src/model/game";
import { initialState, type GameState } from "../src/engine/state";
import { applyMove, currentStep, RuleError, type Move } from "../src/engine/moves";
import { rulesFor } from "../src/engine/rules";
import { destinations } from "../src/engine/movement";
import { pendingBattles } from "../src/engine/battle";

const def: GameDef = JSON.parse(fs.readFileSync("public/maps/revised/game.json", "utf8"));
const rules = rulesFor(def);
const play = (s: GameState, ...moves: Move[]) => moves.reduce((st, m) => applyMove(def, st, m), s);
const end: Move = { kind: "endStep" };
const skipTurn: Move[] = [end, { kind: "buy", items: {} }, end, end, end, end];
const of = (s: GameState, t: string, type: string, owner: string) => (s.units[t] ?? []).filter((u) => u.type === type && u.owner === owner);

/** Skips Russia, Germany and Britain; returns at Japan's attack phase. */
function japanAttack(seed = 9) {
  let s = initialState("revised", def, seed);
  for (let i = 0; i < 3; i++) s = play(s, ...skipTurn);
  s = play(s, end, { kind: "buy", items: {} });
  expect(currentStep(def, s).name).toBe("japaneseCombatMove");
  return s;
}

describe("transports", () => {
  it("land units board a transport next to their territory", () => {
    let s = japanAttack();
    const inf = of(s, "Japan", "infantry", "Japanese").slice(0, 2);
    const d = destinations(rules, s, "Japanese", "Japan", inf, true);
    expect(d.find((x) => x.to === "60 Sea Zone")?.kind).toBe("load");
    s = play(s, { kind: "move", from: "Japan", unitIds: inf.map((u) => u.id), to: "60 Sea Zone" });
    const t = of(s, "60 Sea Zone", "transport", "Japanese")[0];
    expect(of(s, "60 Sea Zone", "infantry", "Japanese").every((u) => u.transportedBy === t.id)).toBe(true);
  });

  it("refuses cargo that won't fit (capacity 5: two infantry, or infantry + one heavier)", () => {
    const s = japanAttack();
    const three = of(s, "Japan", "infantry", "Japanese").slice(0, 3);
    expect(destinations(rules, s, "Japanese", "Japan", three, true).find((x) => x.to === "60 Sea Zone")).toBeUndefined();
  });

  it("lands troops on an enemy coast with shore bombardment; they can't retreat", () => {
    let s = japanAttack(4);
    const inf = of(s, "Japan", "infantry", "Japanese").slice(0, 2);
    s = play(s, { kind: "move", from: "Japan", unitIds: inf.map((u) => u.id), to: "60 Sea Zone" });
    const cargo = of(s, "60 Sea Zone", "infantry", "Japanese");
    const d = destinations(rules, s, "Japanese", "60 Sea Zone", cargo, true);
    expect(d.map((x) => x.to)).toContain("Buryatia S.S.R.");
    s = play(s, { kind: "move", from: "60 Sea Zone", unitIds: cargo.map((u) => u.id), to: "Buryatia S.S.R." });
    expect(of(s, "Buryatia S.S.R.", "infantry", "Japanese").every((u) => u.amphibious)).toBe(true);
    // the transport can't move after unloading
    const t = of(s, "60 Sea Zone", "transport", "Japanese");
    expect(destinations(rules, s, "Japanese", "60 Sea Zone", t, true)).toEqual([]);
    s = play(s, end);
    if (pendingBattles(rules, s, "Japanese").includes("Buryatia S.S.R.")) {
      s = play(s, { kind: "fight", territory: "Buryatia S.S.R." });
      expect(s.lastBattle?.dice.some((d) => d.label === "Bombardment")).toBe(true);
      if (pendingBattles(rules, s, "Japanese").includes("Buryatia S.S.R."))
        expect(() => play(s, { kind: "retreat", territory: "Buryatia S.S.R." })).toThrow(RuleError);
    }
  });

  it("ships carry their cargo when they move", () => {
    let s = japanAttack();
    const inf = of(s, "Japan", "infantry", "Japanese").slice(0, 2);
    s = play(s, { kind: "move", from: "Japan", unitIds: inf.map((u) => u.id), to: "60 Sea Zone" });
    const t = of(s, "60 Sea Zone", "transport", "Japanese");
    const d = destinations(rules, s, "Japanese", "60 Sea Zone", t, true).find((x) => x.kind === "move")!;
    s = play(s, { kind: "move", from: "60 Sea Zone", unitIds: t.map((u) => u.id), to: d.to });
    expect(of(s, d.to, "infantry", "Japanese").length).toBe(2);
    expect(of(s, "60 Sea Zone", "infantry", "Japanese").length).toBe(0);
  });

  it("cargo dies with its transport", () => {
    const s = japanAttack();
    // Put a loaded transport in a sea zone with a strong enemy fleet and fight it out.
    let st = play(s, { kind: "move", from: "Japan", unitIds: of(s, "Japan", "infantry", "Japanese").slice(0, 2).map((u) => u.id), to: "60 Sea Zone" });
    const zone = "60 Sea Zone";
    for (let i = 0; i < 4; i++) st.units[zone].push({ id: st.nextUnitId++, type: "battleship", owner: "Americans" });
    st.units[zone] = st.units[zone].filter((u) => u.owner !== "Japanese" || u.type === "transport" || u.type === "infantry");
    st = play(st, end);
    let guard = 0;
    while (pendingBattles(rules, st, "Japanese").includes(zone) && guard++ < 20) st = play(st, { kind: "fight", territory: zone });
    if (!of(st, zone, "transport", "Japanese").length) expect(of(st, zone, "infantry", "Japanese").length).toBe(0);
  });
});
