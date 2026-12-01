import { loadMapPack, type MapPack } from "./model/game";
import { initialState, stacksOf, type GameState } from "./engine/state";
import { rulesFor } from "./engine/rules";
import { applyMove, currentPlayer, currentStep, placeableTerritories, placementPlan, RuleError, type Move } from "./engine/moves";
import { MapView } from "./render/mapView";
import { turnPhases } from "./ui/phases";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SAVE_KEY = "triplea-web/revised/v1";

const UNIT_NAMES: Record<string, string> = { aaGun: "AA gun", armour: "Armour", factory: "Industrial complex" };
const unitName = (t: string) => {
  const n = UNIT_NAMES[t] ?? t.replace(/([a-z])([A-Z])/g, "$1 $2");
  return n.charAt(0).toUpperCase() + n.slice(1);
};
const plural = (n: number, t: string) => `${n} ${unitName(t).toLowerCase()}${n === 1 ? "" : t === "infantry" || t === "armour" ? "" : "s"}`;

async function main() {
  const pack = await loadMapPack("revised");
  $("loadMsg").textContent = "Loading art…";
  const [baseImage, reliefImage, unitImages] = await Promise.all([
    loadImage(pack.base + "base.webp"),
    pack.geo.hasRelief ? loadImage(pack.base + "relief.webp").catch(() => undefined) : undefined,
    loadUnitImages(pack),
  ]);
  const def = pack.game;
  const rules = rulesFor(def);

  // ---------- game state, undo and saving ----------
  let state: GameState = load() ?? initialState(pack.id, def, Date.now() % 2147483647);
  let history: GameState[] = []; // this nation's turn, for Undo
  let placing: string | undefined; // unit type chosen in the tray
  let selected: string | undefined;

  function load(): GameState | undefined {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      const s = raw ? (JSON.parse(raw) as GameState) : undefined;
      return s && s.mapId === pack.id && Array.isArray(Object.values(s.units)[0]) && typeof s.nextUnitId === "number" ? s : undefined;
    } catch {
      return undefined;
    }
  }
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify(state));
    } catch {
      /* private mode or full: the game still plays, it just won't resume */
    }
  }

  function act(move: Move): boolean {
    try {
      const before = state;
      const playerBefore = currentPlayer(def, state);
      state = applyMove(def, state, move);
      if (currentPlayer(def, state) !== playerBefore) {
        history = [];
        placing = undefined;
        save();
        render();
        showHandoff(before);
        return true;
      }
      history.push(before);
      save();
      render();
      return true;
    } catch (e) {
      if (e instanceof RuleError) toast(e.message, true);
      else throw e;
      return false;
    }
  }

  // ---------- UI elements ----------
  const bar = $("bar");
  const dock = $("dock");
  const card = $("card");
  const cardBody = $("cardBody");
  const tray = $("tray");
  const primary = $<HTMLButtonElement>("primaryBtn");
  const undo = $<HTMLButtonElement>("undoBtn");

  const syncDock = () => document.documentElement.style.setProperty("--dock-h", dock.offsetHeight + "px");
  new ResizeObserver(syncDock).observe(dock);

  const view = new MapView($("map") as HTMLCanvasElement, pack, baseImage, reliefImage, unitImages, state, {
    insets: () => ({ top: bar.offsetHeight, bottom: dock.offsetHeight }),
    onSelect: (t) => onMapTap(t),
    doubleTapZoom: () => !placing,
  });

  function onMapTap(t: string | undefined) {
    if (placing && t) {
      const unit = placing;
      const player = currentPlayer(def, state)!;
      const plan = placementPlan(rules, state, player, t, unit, 1);
      if (typeof plan === "string") {
        toast(plan, true);
        view.select(undefined);
        return;
      }
      if (act({ kind: "place", territory: t, unit })) {
        const left = state.toPlace[player]?.[unit] ?? 0;
        toast(`Placed 1 ${unitName(unit).toLowerCase()} in ${t}${left ? ` · ${left} left` : ""}`);
        if (!left) {
          placing = undefined;
          render();
        }
      }
      view.select(undefined);
      return;
    }
    select(t === selected ? undefined : t);
  }

  function select(t: string | undefined) {
    selected = t;
    view.select(t);
    if (!t) {
      card.hidden = true;
      return;
    }
    renderCard(t);
    card.hidden = false;
    requestAnimationFrame(() => view.reveal(t, card.offsetHeight + dock.offsetHeight + 16));
  }

  // ---------- render ----------
  function render() {
    const step = currentStep(def, state);
    const player = step.player!;
    view.setState(state);

    $("turnName").textContent = `${player} · Round ${state.round}`;
    $("turnStep").textContent = def.alliances[player] ?? "";
    $<HTMLImageElement>("turnFlag").src = `${pack.base}flags/${encodeURIComponent(player)}.png`;
    $("turnPus").textContent = String(state.resources[player]?.PUs ?? 0);

    const { list, current } = turnPhases(def, state.stepIndex);
    $("phaseList").innerHTML = list
      .map((p, i) => `<li class="${i < current ? "done" : i === current ? "now" : ""}"${i === current ? ' aria-current="step"' : ""}>${p.label}</li>`)
      .join("");

    undo.disabled = history.length === 0;
    const hint = $("hint");
    const pool = Object.entries(state.toPlace[player] ?? {}).filter(([, n]) => n > 0);
    tray.hidden = true;
    view.setHighlights([]);

    switch (step.delegate) {
      case "tech":
        hint.textContent = "Research isn't in yet. Skip it for now.";
        primary.textContent = "Skip research";
        break;
      case "purchase":
        hint.innerHTML = `You have <b>${state.resources[player].PUs} PUs</b> to spend.`;
        primary.textContent = "Buy units";
        break;
      case "move":
        if (/noncombat/i.test(step.name)) {
          hint.textContent = "Moving units arrives in the next update.";
          primary.textContent = "Skip moves";
        } else {
          hint.textContent = "Attacks arrive in the next update.";
          primary.textContent = "Skip attacks";
        }
        break;
      case "battle":
        hint.textContent = "No battles to fight.";
        primary.textContent = "Continue";
        break;
      case "place": {
        const total = pool.reduce((a, [, n]) => a + n, 0);
        if (total) {
          tray.hidden = false;
          tray.innerHTML = pool
            .map(
              ([u, n]) => `<button class="uchip" type="button" data-u="${esc(u)}" aria-pressed="${u === placing}"
                aria-label="Place ${esc(plural(n, u))}"><img src="${pack.base}units/${encodeURIComponent(player)}/${encodeURIComponent(u)}.png" alt=""><b>${n}</b></button>`
            )
            .join("");
          for (const b of tray.querySelectorAll<HTMLButtonElement>(".uchip")) {
            b.addEventListener("click", () => {
              placing = placing === b.dataset.u ? undefined : b.dataset.u;
              select(undefined);
              render();
              if (placing) requestAnimationFrame(() => view.fitTo(placeableTerritories(def, state, placing!), dock.offsetHeight));
            });
          }
          if (placing && !pool.some(([u]) => u === placing)) placing = undefined;
          if (placing) {
            const targets = placeableTerritories(def, state, placing);
            view.setHighlights(targets);
            hint.innerHTML = targets.length
              ? `Tap a <b>highlighted</b> territory to place ${unitName(placing).toLowerCase()}.`
              : `Nowhere left to place ${unitName(placing).toLowerCase()} this turn.`;
          } else {
            hint.innerHTML = `Pick a unit, then tap where it goes. <b>${total}</b> to place.`;
          }
        } else {
          hint.textContent = "All units placed.";
        }
        primary.textContent = "End turn";
        break;
      }
    }
    requestAnimationFrame(syncDock);
  }

  function renderCard(t: string) {
    const ti = rules.territories.get(t)!;
    const owner = state.owners[t];
    const stacks = stacksOf(state.units[t], rules.unitOrder);
    const flag = owner && !ti.water ? `<img src="${pack.base}flags/${encodeURIComponent(owner)}_small.png" alt="">` : "";
    const meta = ti.water
      ? "Sea zone"
      : ti.impassable
        ? "Neutral · impassable"
        : [owner ? esc(owner) : "Neutral", `<b>${ti.production} PUs</b>`, ti.capitalOf ? "capital" : "", ti.victoryCity ? "victory city" : ""]
            .filter(Boolean)
            .join(" · ");
    const chips = stacks
      .map(
        (s, i) => `<button class="uchip" type="button" data-i="${i}" aria-pressed="false" aria-label="${s.count} ${esc(unitName(s.type))}, ${esc(s.owner)}">
          <img src="${pack.base}units/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.type)}.png" alt=""><b>${s.count}</b></button>`
      )
      .join("");
    cardBody.innerHTML = `
      <div class="cHead">${flag}<h2 class="cName">${esc(t)}</h2></div>
      <div class="cMeta">${meta}</div>
      ${chips ? `<div class="cUnits">${chips}</div><div class="uStat" id="uStat">Tap a unit for its stats.</div>` : `<div class="cEmpty">No units.</div>`}`;
    const statEl = cardBody.querySelector<HTMLElement>("#uStat");
    for (const b of cardBody.querySelectorAll<HTMLButtonElement>(".uchip")) {
      b.addEventListener("click", () => {
        const s = stacks[Number(b.dataset.i)];
        const st = rules.units.get(s.type);
        for (const o of cardBody.querySelectorAll(".uchip")) o.setAttribute("aria-pressed", String(o === b));
        if (statEl && st) statEl.innerHTML = `<b>${esc(unitName(s.type))}</b> · ${esc(s.owner)} · attack ${st.attack} · defence ${st.defense} · move ${st.movement}`;
      });
    }
  }

  // ---------- actions ----------
  primary.addEventListener("click", () => {
    const step = currentStep(def, state);
    if (step.delegate === "purchase") return openBuy();
    if (step.delegate === "place") {
      const player = step.player!;
      const left = Object.entries(state.toPlace[player] ?? {}).reduce((a, [, n]) => a + n, 0);
      if (left && !confirmTwice(`${left} unplaced ${left === 1 ? "unit is" : "units are"} lost. Tap End turn again to confirm.`)) return;
    }
    act({ kind: "endStep" });
  });
  let confirmUntil = 0;
  function confirmTwice(message: string) {
    if (Date.now() < confirmUntil) {
      confirmUntil = 0;
      return true;
    }
    confirmUntil = Date.now() + 3500;
    toast(message, true);
    return false;
  }

  undo.addEventListener("click", () => {
    const prev = history.pop();
    if (!prev) return;
    state = prev;
    save();
    render();
    toast("Undone");
  });

  $("cardClose").addEventListener("click", () => select(undefined));
  let swipeY: number | null = null;
  card.addEventListener("pointerdown", (e) => (swipeY = e.clientY));
  card.addEventListener("pointerup", (e) => {
    if (swipeY !== null && e.clientY - swipeY > 40) select(undefined);
    swipeY = null;
  });

  // ---------- buy sheet ----------
  const buy = $("buy");
  const scrim = $("scrim");
  let cart: Record<string, number> = {};
  function openSheet(el: HTMLElement) {
    scrim.hidden = false;
    el.hidden = false;
  }
  function closeSheets() {
    scrim.hidden = true;
    buy.hidden = true;
    $("menu").hidden = true;
  }
  scrim.addEventListener("click", closeSheets);

  function openBuy() {
    cart = {};
    renderBuy();
    openSheet(buy);
  }
  function renderBuy() {
    const player = currentPlayer(def, state)!;
    const pus = state.resources[player].PUs ?? 0;
    const options = rules.buyOptions(player);
    const spent = options.reduce((a, o) => a + o.cost * (cart[o.rule] ?? 0), 0);
    const left = pus - spent;
    $("buyLeft").textContent = String(left);
    $("buyList").innerHTML = options
      .map((o) => {
        const st = rules.units.get(o.unit)!;
        const n = cart[o.rule] ?? 0;
        const stats = rules.isConstruction(o.unit) ? "Builds units next turn" : `Attack ${st.attack} · Defence ${st.defense} · Move ${st.movement}`;
        return `<div class="brow">
          <img src="${pack.base}units/${encodeURIComponent(player)}/${encodeURIComponent(o.unit)}.png" alt="">
          <div><div class="n">${esc(unitName(o.unit))} · ${o.cost} PUs</div><div class="s">${stats}</div></div>
          <div class="stepper">
            <button class="step" type="button" data-r="${esc(o.rule)}" data-d="-1" aria-label="One less ${esc(unitName(o.unit))}" ${n ? "" : "disabled"}>−</button>
            <output>${n}</output>
            <button class="step" type="button" data-r="${esc(o.rule)}" data-d="1" aria-label="One more ${esc(unitName(o.unit))}" ${o.cost <= left ? "" : "disabled"}>+</button>
          </div></div>`;
      })
      .join("");
    const count = Object.values(cart).reduce((a, b) => a + b, 0);
    $("buyConfirm").textContent = count ? `Buy ${count} for ${spent} PUs` : "Buy nothing";
  }
  $("buyList").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLButtonElement>(".step");
    if (!b || b.disabled) return;
    const r = b.dataset.r!;
    cart[r] = Math.max(0, (cart[r] ?? 0) + Number(b.dataset.d));
    renderBuy();
  });
  $("buyCancel").addEventListener("click", closeSheets);
  $("buyConfirm").addEventListener("click", () => {
    if (act({ kind: "buy", items: cart })) closeSheets();
  });

  // ---------- menu ----------
  $("menuBtn").addEventListener("click", () => {
    $("menuBody").innerHTML = `
      <button id="newGame" class="btn ghost menuItem" type="button">New game</button>
      <p class="credits"><b>World War II Revised</b> map and rules from
      <a href="https://github.com/triplea-maps/world_war_ii_revised">TripleA maps</a>.
      Game engine based on <a href="https://github.com/triplea-game/triplea">TripleA</a> (GPL-3.0).
      This app's <a href="https://github.com/yotamdror/triplea-web">source</a> is GPL-3.0 too.</p>`;
    $("newGame").addEventListener("click", () => {
      if (!confirmTwice("This ends the current game. Tap New game again to confirm.")) return;
      state = initialState(pack.id, def, Date.now() % 2147483647);
      history = [];
      placing = undefined;
      save();
      closeSheets();
      select(undefined);
      render();
      showHandoff(undefined);
    });
    openSheet($("menu"));
  });
  $("menuClose").addEventListener("click", closeSheets);

  // ---------- turn handoff (pass the phone) ----------
  function showHandoff(prev: GameState | undefined) {
    const player = currentPlayer(def, state)!;
    $<HTMLImageElement>("handoffFlag").src = `${pack.base}flags/${encodeURIComponent(player)}_large.png`;
    $<HTMLImageElement>("handoffFlag").onerror = function () {
      (this as HTMLImageElement).src = `${pack.base}flags/${encodeURIComponent(player)}.png`;
    };
    $("handoffTitle").textContent = `${player} to play`;
    $("handoffSub").textContent = `Round ${state.round} · ${state.resources[player].PUs} PUs`;
    const news = prev ? state.log.slice(prev.log.length) : [];
    $("handoffLog").innerHTML = news.map((l) => `<li>${esc(l)}</li>`).join("");
    select(undefined);
    $("handoff").hidden = false;
  }
  $("handoffGo").addEventListener("click", () => ($("handoff").hidden = true));

  // ---------- toast ----------
  let toastTimer = 0;
  function toast(text: string, bad = false) {
    const t = $("toast");
    t.textContent = text;
    t.classList.toggle("bad", bad);
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (t.hidden = true), bad ? 3200 : 1800);
  }

  render();
  (window as unknown as { __triplea: unknown }).__triplea = { view, state: () => state }; // test hook
  $("loading").classList.add("gone");
  showHandoff(undefined); // also the resume screen when reopening a saved game
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => res(img);
    img.onerror = () => rej(new Error("Couldn't load " + src));
    img.src = src;
  });
}

async function loadUnitImages(pack: MapPack) {
  const out = new Map<string, HTMLImageElement>();
  await Promise.all(
    pack.game.players.flatMap((p) =>
      pack.game.unitTypes.map(async (u) => {
        try {
          out.set(`${p.name}/${u}`, await loadImage(`${pack.base}units/${encodeURIComponent(p.name)}/${encodeURIComponent(u)}.png`));
        } catch {
          /* missing art: the card still lists the stack */
        }
      })
    )
  );
  return out;
}

function esc(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

main().catch((e) => {
  console.error(e);
  $("loadMsg").textContent = "Couldn't load the game. Check your connection and reopen.";
});
