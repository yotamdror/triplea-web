# TripleA Web

[TripleA](https://github.com/triplea-game/triplea), the open-source turn-based World War II strategy game, running in the browser. It is the real TripleA Java client, run by [CheerpJ](https://cheerpj.com/) (a Java runtime compiled to WebAssembly). It can be installed to an iPhone or iPad home screen.

**Play:** https://yotamdror.github.io/triplea-web/

## What's here

| File | What it is |
|---|---|
| `index.html` | Launcher page. It loads CheerpJ, then starts the game. |
| `triplea.jar` | TripleA `game-headed` 2026-11.16.15918, retargeted from Java 25 to Java 21 bytecode (see below). |
| `weblauncher.jar` / `launcher-src/WebLauncher.java` | A small entry point. It copies the bundled maps into the browser's TripleA folder on first run and skips the online map-update prompts, then starts TripleA as normal. |
| `maps/*.zip` | Bundled maps from [triplea-maps](https://github.com/triplea-maps): World War II Classic, Revised and v3. |
| `manifest.webmanifest`, `icons/` | Home-screen install support. |

## Changes from upstream TripleA

- **Bytecode version.** Upstream builds for Java 25, but CheerpJ's Java 25 runtime is still in preview. The class-file version of TripleA's own classes was lowered from 69 (Java 25) to 65 (Java 21). Every JDK method, field and bootstrap they reference was checked to exist in Java 21. The game was then played on a Java 21 JVM to confirm it runs. No game logic was changed.
- **Launcher.** `WebLauncher` (above) sets two client preferences: it skips the map-update check and the tutorial-download prompt, because the browser can't reach TripleA's map server.

## Known limits

- **Downloading maps in the game doesn't work.** Browsers block TripleA's map server and GitHub's zip downloads. To add a map, put its zip in `maps/` and add its name to `MAPS` in `index.html`.
- **Online lobby play won't work.** Browsers can't open the raw network sockets it needs. Single-player against the AI and hot-seat games work.
- **The UI is built for a mouse.** Touch works through CheerpJ's touch-to-mouse translation, but the Swing UI is small on phones. An iPad in landscape is the best mobile option.

## Licence

TripleA is licensed under the GNU GPL v3 (see `LICENSE`). This repackaging is distributed under the same licence, free of charge. Source: https://github.com/triplea-game/triplea. Maps are © their respective authors via https://github.com/triplea-maps.

Built with CheerpJ, which is free for non-commercial open-source projects that credit it.
