// Groups a nation's TripleA turn steps into the short phase names the phase bar shows.

import type { GameDef, Step } from "../model/game";

export interface Phase {
  label: string;
  stepIndexes: number[];
}

function labelFor(step: Step): string | undefined {
  switch (step.delegate) {
    case "tech":
    case "tech_activation":
      return "Research";
    case "purchase":
      return "Buy";
    case "move":
      return /noncombat/i.test(step.name) ? "Move" : "Attack";
    case "battle":
      return "Battles";
    case "place":
      return "Place";
    default:
      return undefined; // bids, end of turn, end of round: no phase chip
  }
}

/** The phases of the turn containing stepIndex, and which one is current. */
export function turnPhases(game: GameDef, stepIndex: number): { list: Phase[]; current: number } {
  const player = game.steps[stepIndex]?.player;
  // This turn = the run of consecutive steps for the same player around stepIndex.
  let start = stepIndex;
  while (start > 0 && game.steps[start - 1].player === player) start--;
  let end = stepIndex;
  while (end < game.steps.length - 1 && game.steps[end + 1].player === player) end++;

  const list: Phase[] = [];
  for (let i = start; i <= end; i++) {
    const label = labelFor(game.steps[i]);
    if (!label) continue;
    const last = list[list.length - 1];
    if (last?.label === label) last.stepIndexes.push(i);
    else list.push({ label, stepIndexes: [i] });
  }
  let current = list.findIndex((p) => p.stepIndexes.includes(stepIndex));
  if (current < 0) current = list.findIndex((p) => p.stepIndexes[0] > stepIndex);
  return { list, current };
}
