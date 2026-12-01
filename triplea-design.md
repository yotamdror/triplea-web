# TripleA Web design

Source of truth for what the game is. Decisions log at the bottom, newest first.

## Goal

TripleA that works perfectly on iPhone: opens in seconds, touch-first, play
friends online by taking turns whenever you like. Built so the owner can mod
and expand it.

## Scope, in order

1. **WWII Revised** (TripleA `world_war_ii_revised`): full rules, online
   turn-based multiplayer.
2. **World War I 1914** (TripleA `world_war_i_1914`): the map the owner most
   wants; second because its rules are larger.
3. Later: computer opponents, more TripleA maps, owner mods, App Store wrapper.

## Rules

Exact TripleA rules are the starting point. A streamlined variant (shorter,
phone-sized turns) is defined together with the owner, rule by rule, and kept
as a named option.

## Open questions

Tracked on `docs/work/BOARD.md` under `foundations`.

## Decisions log

- 2026-11-30: Rebuild touch-first in TypeScript instead of running the Java
  client in the browser. Tested the CheerpJ port on the owner's Mac: no game
  window after 3.5 minutes, CPU-bound (5 MB downloaded); its UI is desktop-only.
  The port stays in `java-port/` for reference.
- 2026-11-30: Online play is turn-based and asynchronous (move when it's your
  turn, get notified), not live.
- 2026-11-30: First map WWII Revised, then World War I 1914.
- 2026-11-30: Exact TripleA rules first; streamlined rules defined together
  with the owner afterwards.
- 2026-11-30: Sign-in method and art style: no owner preference yet.
