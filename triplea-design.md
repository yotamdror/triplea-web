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

## Players and online play

- 2 to 5 people per game; nations nobody takes are played by the computer.
- Turn-based and asynchronous: you move when it's your turn and get a
  notification. Join by invite link with a display name (default; sign-in
  method open to change).
- Defender choices never pause the attacker's turn: each player sets a standing
  loss order (and sub-submerge choice) that the battle uses automatically.
- Slow turns: reminder notifications, then optionally the AI plays the turn
  after a deadline. Whether the AI takes over, and the deadline, are per-game
  settings the creator picks.
- The server runs the same rules engine to check every move (no cheating by
  editing the app).

## Platform

- Portrait iPhone first. The map fills the screen. A slim turn bar on top
  (nation, round, PUs); a phase bar at the bottom in thumb reach (Research,
  Buy, Attack, Battles, Move, Place) that will carry the turn's main action
  button. Tapping a territory opens a small card above the phase bar (owner,
  value, unit chips; tap a chip for its stats). No persistent info panel.
- TypeScript + Vite + Vitest, as in `smite`. Backend: Cloudflare Worker + D1,
  as in RPS+.
- Art: each map's own TripleA artwork and TripleA's unit images (default).

## Rules

Exact TripleA rules are the starting point. A streamlined variant (shorter,
phone-sized turns) is defined together with the owner, rule by rule, and kept
as a named option. The auto-defend rule above is the first named variant
(`auto-defend`).

## Computer opponent

Basic first: sensible purchases, attacks it expects to win, holds capitals.
Beatable. TripleA's stronger AI may be ported later.

## Open questions

Tracked on `docs/work/BOARD.md` under `foundations`.

## Decisions log

- 2026-12-01: Research follows TripleA's Revised model: pick one tech, buy
  dice at 5 PUs, any 6 wins it. Rockets are listed but disabled until rocket
  strikes are built.

- 2026-12-01: App Store: GPL code, TripleA's map files and art conflict with
  Apple's store terms (VLC precedent). Stay a home-screen web app; an App
  Store version would need the TripleA team's permission or our own map,
  art and name.
- 2026-12-01: Transports: tap troops, then a yellow sea zone to board; pick
  the troops in the sea zone to land them. Ships and troops move separately.

- 2026-12-01: Battles resolve a round per tap (or "To the end"), with a dice
  screen. Casualties are automatic for both sides for now: damage a
  battleship first, then cheapest first. Letting the attacker pick their own
  losses is a planned follow-up. No undo past a dice roll (as TripleA).
  Moving: tap your territory, tap unit chips (tap again for one fewer), then
  tap a yellow (move) or red (attack) territory.

- 2026-12-01: Turn UI: phase chips, a one-line hint and Undo + one primary
  action in the dock. Buying is a sheet with steppers; placing is pick a unit
  in the tray, the map zooms to valid territories, tap to place one. Hot-seat
  games show a pass-the-phone screen between nations. Research is skip-only
  until tech is built.

- 2026-12-01: Dropped the pull-up bottom sheet and the "Next to" list (owner:
  unclear purpose; the map already shows neighbours). Replaced with a phase
  bar plus a tap-to-open territory card.

- 2026-11-30: Backend Cloudflare Worker + D1 (owner: "you choose"). Same
  tooling as RPS+, and a Worker can run the TypeScript engine to validate moves.
- 2026-11-30: 2–5 players, AI plays the rest, so a basic AI is in Phase 1.
- 2026-11-30: Defender casualties chosen automatically from standing settings.
- 2026-11-30: Stalled turns: nudges, then AI takeover if the creator turned it on.
- 2026-11-30: Portrait. AI strength: basic first.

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
