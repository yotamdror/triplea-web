# TripleA Web project instructions

These instructions apply inside the TripleA Web repository and extend the
shared `~/Projects/AGENTS.md` guide. `CLAUDE.md` is a link to this file.

## What this is

A touch-first, phone-first rebuild of [TripleA](https://github.com/triplea-game/triplea)
(GPL-3.0) for iPhone, with online turn-based play against friends. It reads
TripleA's own map files (the game XML and map art) so community maps keep
working. `java-port/` is the earlier experiment that runs the real Java client
in the browser through CheerpJ; it is reference only (too slow, not touch-friendly).

## Canonical docs

- [`triplea-design.md`](triplea-design.md) is the design source of truth.
  Owner decisions go in its decisions log with the date.
- `docs/work/BOARD.md` lists open work and its stage; plans live in `docs/plans/`.
- Design work uses the `art-of-game-design` skill (Schell's lenses, 1st
  edition numbering). Cite lens numbers when a lens drives a decision.
- Rules questions are settled against upstream TripleA's code and the map's XML,
  not memory. Upstream source: https://github.com/triplea-game/triplea

## Work lifecycle

Same stages as RPS+: **ask**, **plan**, **build**, **fix**, then **done** or
**HOLD**. Title threads `slug stage` (build adds `n/N`, e.g. `map-render build 2/5`).
No emoji. A plan names files, verification and a model per step; owner approval
marks it `plan ✓`.

## Hard rules

- **Rules engine is pure and deterministic.** Game state is plain data that
  serializes to JSON in one call; every change is a move applied by a pure
  function; dice come from a seeded RNG stored in the state. No `Math.random`
  or `Date.now` in the engine. This is what makes async online play, replays
  and server-side move validation possible.
- **Render reads state; it never writes it.**
- **Exact TripleA rules are the baseline.** Streamlined rules are opt-in
  variants, each named and logged in the design doc, never silent changes.
- **Phone first.** Every action reachable by thumb; no hover, no right-click,
  no tiny targets (44 pt minimum). The owner's acceptance device is an
  **iPhone 17 (402 × 874 pt)**; test at that size before anything larger.
- **Deploy:** `npm run build && bash scripts/deploy-pages.sh` publishes to
  https://yotamdror.github.io/triplea-web/ (the Java port stays at `/java-port/`).
- **Licence.** Code is GPL-3.0 like upstream. Map files keep their authors'
  licences; credit them in the app.

## Commit attribution

Every commit you make must end with a `Co-Authored-By:` trailer naming the agent that wrote it, so line counts per agent stay accurate:

- Codex: `Co-Authored-By: Codex <noreply@openai.com>`
- Antigravity: `Co-Authored-By: Antigravity <noreply@google.com>`
- Claude Code: keep your usual `Co-Authored-By: Claude <model> <noreply@anthropic.com>` trailer.
- Any other AI agent: `Co-Authored-By: <agent name> <noreply@example.com>`.

Put the trailer on its own line after a blank line at the end of the commit message. Commits a human writes by hand need no trailer.
