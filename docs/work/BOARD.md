# TripleA Web work board

Stages: ask, plan, build, fix, done, HOLD (same as RPS+ `docs/work/README.md`).

## Active

| Item | Stage | Branch | Plan | Updated | Next step |
|---|---|---|---|---|---|
| phase1 | build 3/9 | `main` | [plan](../plans/2026-11-30-phase1-plan.md) | 2026-11-30 | Steps 1–2 live at https://yotamdror.github.io/triplea-web/ (map pack 1.9 MB; tested at 402 × 874 emulated: tap, pinch, pan, fling, no errors). Owner UAT on iPhone 17 pending. Next: step 3, engine core (purchase, place, income, end turn). |

## Done

- **foundations** (ask, 2026-11-30): owner Q&A; answers in the design doc's decisions log.

- **java-port** (2026-11-30): TripleA's Java client running in the browser
  through CheerpJ, live on the `gh-pages` branch. Works on a JVM; in the
  browser it hadn't opened a window after 3.5 minutes. Kept in `java-port/`.
