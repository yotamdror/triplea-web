import { loadMapPack, type MapPack } from "./model/game";
import { initialState, stacksOf, type GameState } from "./engine/state";
import { rulesFor } from "./engine/rules";
import { applyMove, currentPlayer, currentStep, placeableTerritories, placementPlan, RuleError, type Move } from "./engine/moves";
import { MapView } from "./render/mapView";
import { destinations, movementLeft, type Destination } from "./engine/movement";
import { combatants, pendingBattles } from "./engine/battle";
import { turnPhases } from "./ui/phases";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const SAVE_KEY = "triplea-web/revised/v3"; // bump when GameState changes shape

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
  // Moving: units picked in `moveFrom`, and where they can go.
  let moveFrom: string | undefined;
  let moveSel = new Set<number>();
  let moveDests: Destination[] = [];
  const isCombatMove = () => currentStep(def, state).delegate === "move" && !/noncombat/i.test(currentStep(def, state).name);
  function clearMove() {
    moveFrom = undefined;
    moveSel = new Set();
    moveDests = [];
  }
  function movableIn(t: string) {
    const player = currentPlayer(def, state);
    const combat = isCombatMove();
    return (state.units[t] ?? []).filter(
      (u) =>
        u.owner === player &&
        (movementLeft(rules, u, state) > 0 || u.transportedBy !== undefined) &&
        destinations(rules, state, player!, t, [u], combat).length > 0
    );
  }
  function refreshDests() {
    const player = currentPlayer(def, state)!;
    const units = (state.units[moveFrom ?? ""] ?? []).filter((u) => moveSel.has(u.id));
    moveDests = moveFrom && units.length ? destinations(rules, state, player, moveFrom, units, isCombatMove()) : [];
  }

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
      // Dice are final: no undoing back past a battle round (as in TripleA).
      if (move.kind === "fight" || move.kind === "retreat") history = [];
      else history.push(before);
      if (currentStep(def, before).name !== currentStep(def, state).name) clearMove();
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
    if (moveSel.size && t && t !== moveFrom) {
      const dest = moveDests.find((d) => d.to === t);
      if (!dest) {
        toast(moveDests.length ? `Those units can't reach ${t}.` : "Those units can't move together.", true);
        view.select(moveFrom);
        return;
      }
      const n = moveSel.size;
      const from = moveFrom!;
      if (act({ kind: "move", from, unitIds: [...moveSel], to: t })) {
        clearMove();
        select(undefined);
        toast(
          dest.kind === "load"
            ? `Loaded ${n} unit${n > 1 ? "s" : ""} onto a transport`
            : `Moved ${n} unit${n > 1 ? "s" : ""} to ${t}${dest.kind === "attack" ? " · battle there" : dest.kind === "capture" ? " · taken" : ""}`
        );
        render();
      }
      return;
    }
    if (currentStep(def, state).delegate === "battle" && t && pendingBattles(rules, state, currentPlayer(def, state)!).includes(t)) {
      openBattle(t);
      return;
    }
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
    if (t !== moveFrom) {
      clearMove();
      render();
    }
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
        hint.innerHTML = `Roll for a new technology, or skip. <b>${rules.techCost(player)} PUs</b> a die.`;
        primary.textContent = "Research";
        break;
      case "purchase":
        hint.innerHTML = `You have <b>${state.resources[player].PUs} PUs</b> to spend.`;
        primary.textContent = "Buy units";
        break;
      case "move": {
        const combat = !/noncombat/i.test(step.name);
        if (moveSel.size) {
          const attack = moveDests.filter((d) => d.kind === "attack" || d.kind === "capture").map((d) => d.to);
          view.setHighlights(moveDests.filter((d) => d.kind === "move" || d.kind === "load").map((d) => d.to), attack);
          hint.innerHTML = moveDests.length
            ? `Tap where to send them${attack.length ? ` (<b>red</b> means attack)` : ""}.`
            : "These units can't move together. Pick fewer.";
        } else {
          hint.innerHTML = combat ? "Tap your units, then where to <b>attack</b> or move." : "Move units into place. Planes must land.";
        }
        primary.textContent = combat ? "Done attacking" : "Done moving";
        break;
      }
      case "battle": {
        const battles = pendingBattles(rules, state, player);
        view.setHighlights([], battles);
        if (battles.length) {
          hint.innerHTML = `<b>${battles.length}</b> battle${battles.length > 1 ? "s" : ""} to fight.`;
          primary.textContent = `Fight: ${battles[0]}`;
        } else {
          hint.textContent = "No battles left.";
          primary.textContent = "Continue";
        }
        break;
      }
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
    const step = currentStep(def, state);
    if (step.delegate === "move") {
      const movable = movableIn(t);
      if (movable.length) return renderMoveCard(t, movable);
    }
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

  function renderMoveCard(t: string, movable: ReturnType<typeof movableIn>) {
    const player = currentPlayer(def, state)!;
    // Group movable units by type and movement left; a chip selects the whole group.
    const groups = new Map<string, typeof movable>();
    for (const u of movable) {
      const k = u.transportedBy !== undefined ? `${u.type}|cargo` : `${u.type}|${movementLeft(rules, u, state)}`;
      groups.set(k, [...(groups.get(k) ?? []), u]);
    }
    const chips = [...groups.entries()]
      .map(([k, us]) => {
        const sel = us.filter((u) => moveSel.has(u.id)).length;
        const [type, left] = k.split("|");
        return `<button class="uchip" type="button" data-k="${esc(k)}" aria-pressed="${sel > 0}" aria-label="${us.length} ${esc(unitName(type))}, ${left === "cargo" ? "on a transport" : `${left} moves left`}">
          <img src="${pack.base}units/${encodeURIComponent(player)}/${encodeURIComponent(type)}.png" alt=""><b>${sel && sel < us.length ? `${sel}/` : ""}${us.length}</b></button>`;
      })
      .join("");
    cardBody.innerHTML = `
      <div class="cHead"><h2 class="cName">${esc(t)}</h2></div>
      <div class="cMeta">${rules.territories.get(t)?.water && movable.some((u) => u.transportedBy !== undefined) ? "Ships and the troops they carry move separately: pick troops to land them." : "Tap units to move. Tap a chip again to take one less."}</div>
      <div class="cUnits">${chips}</div>
      <div class="selRow"><span>${moveSel.size ? `<b>${moveSel.size}</b> selected` : "Nothing selected"}</span>
        <button class="linkBtn" type="button" id="selAll">${moveSel.size === movable.length ? "Clear" : "Select all"}</button></div>`;
    for (const b of cardBody.querySelectorAll<HTMLButtonElement>(".uchip")) {
      b.addEventListener("click", () => {
        const us = groups.get(b.dataset.k!)!;
        const sel = us.filter((u) => moveSel.has(u.id));
        // Tap cycles: none -> all -> one less ... -> none.
        if (!sel.length) us.forEach((u) => moveSel.add(u.id));
        else moveSel.delete(sel[sel.length - 1].id);
        afterSelect(t);
      });
    }
    $("selAll").addEventListener("click", () => {
      if (moveSel.size === movable.length) moveSel = new Set();
      else movable.forEach((u) => moveSel.add(u.id));
      afterSelect(t);
    });
  }
  function afterSelect(t: string) {
    moveFrom = moveSel.size ? t : undefined;
    refreshDests();
    renderCard(t);
    render();
    if (moveDests.length) requestAnimationFrame(() => view.fitTo([t, ...moveDests.map((d) => d.to)], card.offsetHeight + dock.offsetHeight + 16));
  }

  // ---------- research sheet ----------
  const resEl = $("research");
  let resTech: string | undefined;
  let resDice = 1;
  let resShowingResult = false;
  function openResearch() {
    resShowingResult = false;
    resDice = 1;
    const player = currentPlayer(def, state)!;
    resTech = rules.techList.find((t) => t.available && !(state.techs?.[player] ?? []).includes(t.id))?.id;
    renderResearch();
    openSheet(resEl);
  }
  function renderResearch() {
    const r = state.lastResearch;
    if (resShowingResult && r) {
      const t = rules.techList.find((x) => x.id === r.tech)!;
      $("resPus").textContent = String(state.resources[r.player].PUs);
      $("resBody").innerHTML = `
        <p class="resNote">${esc(r.player)} rolled for <b>${esc(t.name.toLowerCase())}</b> (${r.cost} PUs). A 6 is a breakthrough.</p>
        <div class="dice">${r.rolls.map((v) => `<span class="die${v === 6 ? " hit" : ""}">${v}</span>`).join("")}</div>
        <div class="bResult ${r.success ? "win" : "loss"}">${r.success ? `Breakthrough: ${esc(t.name)}. ${esc(t.effect)}` : "No breakthrough this turn."}</div>`;
      $("resSkip").hidden = true;
      $("resRoll").textContent = "Continue";
      return;
    }
    const player = currentPlayer(def, state)!;
    const pus = state.resources[player].PUs ?? 0;
    const cost = rules.techCost(player);
    const maxDice = Math.max(0, Math.floor(pus / cost));
    resDice = Math.min(Math.max(1, resDice), Math.max(1, maxDice));
    const owned = state.techs?.[player] ?? [];
    $("resPus").textContent = String(pus - resDice * cost);
    $("resBody").innerHTML = `
      <p class="resNote">Pick one technology and buy dice. Roll a 6 on any die and you have it for the rest of the game.</p>
      ${rules.techList
        .map((t) => {
          const own = owned.includes(t.id);
          return `<button class="tech" type="button" data-t="${t.id}" aria-pressed="${t.id === resTech}" ${own || !t.available ? "disabled" : ""}>
            <span class="n">${esc(t.name)}</span><span class="tag${own ? " own" : ""}">${own ? "Owned" : t.available ? "" : "Soon"}</span><span class="e">${esc(t.effect)}</span></button>`;
        })
        .join("")}
      <div class="diceRow"><span>Dice <span class="dim">(${cost} PUs each)</span></span>
        <div class="stepper">
          <button class="step" type="button" id="resLess" aria-label="One fewer die" ${resDice <= 1 ? "disabled" : ""}>−</button>
          <output>${resDice}</output>
          <button class="step" type="button" id="resMore" aria-label="One more die" ${resDice >= maxDice ? "disabled" : ""}>+</button>
        </div></div>`;
    $("resSkip").hidden = false;
    const roll = $<HTMLButtonElement>("resRoll");
    roll.textContent = maxDice ? `Roll ${resDice} for ${resDice * cost} PUs` : "Not enough PUs";
    roll.disabled = !maxDice || !resTech;
    for (const b of $("resBody").querySelectorAll<HTMLButtonElement>(".tech")) {
      b.addEventListener("click", () => {
        resTech = b.dataset.t;
        renderResearch();
      });
    }
    $("resLess").addEventListener("click", () => {
      resDice--;
      renderResearch();
    });
    $("resMore").addEventListener("click", () => {
      resDice++;
      renderResearch();
    });
  }
  $("resRoll").addEventListener("click", () => {
    if (resShowingResult) {
      closeSheets();
      return;
    }
    if (resTech && act({ kind: "research", tech: resTech, dice: resDice })) {
      history = []; // dice are final
      resShowingResult = true;
      renderResearch();
    }
  });
  $("resSkip").addEventListener("click", () => {
    closeSheets();
    act({ kind: "endStep" });
  });

  // ---------- battle sheet ----------
  const battleEl = $("battle");
  let battleAt: string | undefined;
  function openBattle(t: string) {
    battleAt = t;
    const fresh = state.lastBattle?.territory !== t;
    renderBattle(fresh);
    openSheet(battleEl);
  }
  function renderBattle(fresh = false) {
    const t = battleAt!;
    const player = currentPlayer(def, state)!;
    const { attackers, defenders } = combatants(rules, state, t, player);
    const rep = !fresh && state.lastBattle?.territory === t ? state.lastBattle : undefined;
    const over = !attackers.length || !defenders.length || rep?.result === "retreated";
    const defOwner = rep?.defender ?? defenders[0]?.owner;
    const side = (us: typeof attackers, cls: string, who: string | undefined) => {
      const stacks = new Map<string, { n: number; hurt: boolean; owner: string }>();
      for (const u of us) {
        const k = `${u.owner}|${u.type}`;
        const v = stacks.get(k) ?? { n: 0, hurt: false, owner: u.owner };
        v.n++;
        v.hurt ||= !!u.hits;
        stacks.set(k, v);
      }
      return `<div class="bSide ${cls}"><h3>${who ? `<img src="${pack.base}flags/${encodeURIComponent(who)}_small.png" alt="">${esc(who)}` : "—"}</h3>
        <div class="bUnits">${[...stacks.entries()].map(([k, v]) => `<span class="bUnit${v.hurt ? " hurt" : ""}"><img src="${pack.base}units/${encodeURIComponent(v.owner)}/${encodeURIComponent(k.split("|")[1])}.png" alt="${esc(unitName(k.split("|")[1]))}">${v.n}</span>`).join("") || '<span class="dim">none</span>'}</div></div>`;
    };
    const diceHtml = rep
      ? rep.dice
          .map(
            (d) => `<div class="dRow"><div class="lbl">${d.side === "attacker" ? esc(player) : esc(defOwner ?? "Defender")} · ${esc(d.label)}</div>
              <div class="dice">${d.rolls.map((r) => `<span class="die${r.hit ? " hit" : ""}" title="${esc(unitName(r.unit))} needs ${r.target}">${r.value}<small>${r.target}</small></span>`).join("")}</div></div>`
          )
          .join("") +
        (rep.attackerLost.length || rep.defenderLost.length || rep.damaged.length
          ? `<div class="lostLine">${rep.attackerLost.length ? `You lost <b>${esc(summary(rep.attackerLost))}</b>. ` : ""}${rep.defenderLost.length ? `They lost <b>${esc(summary(rep.defenderLost))}</b>. ` : ""}${rep.damaged.length ? `Damaged: ${esc(summary(rep.damaged))}.` : ""}</div>`
          : `<div class="lostLine">No hits this round.</div>`)
      : "";
    let result = "";
    if (over) {
      const won = rep?.result === "attackerWon" || (!defenders.length && attackers.length);
      result = rep?.result === "retreated"
        ? `<div class="bResult">You retreated.</div>`
        : won
          ? `<div class="bResult win">You won${state.owners[t] && rules.allied(state.owners[t], player) && !rules.territories.get(t)?.water ? ` and hold ${esc(t)}` : ""}.</div>`
          : `<div class="bResult loss">${attackers.length || defenders.length ? "The defenders held." : "Both sides were wiped out."}</div>`;
    }
    $("battleTitle").textContent = `Battle for ${t}`;
    $("battleRound").textContent = rep && rep.round ? `Round ${rep.round}` : "";
    $("battleBody").innerHTML = `<div class="bSides">${side(attackers, "att", player)}<div class="vs">vs</div>${side(defenders, "def", defOwner)}</div>${diceHtml}${result}`;
    const roll = $<HTMLButtonElement>("battleRoll");
    roll.textContent = over ? "Done" : rep ? "Next round" : "Roll";
    // Troops landed from the sea can't retreat; hide Retreat if that's everyone.
    $<HTMLButtonElement>("battleRetreat").hidden = over || !state.battleRounds[t] || attackers.every((u) => u.amphibious);
    $<HTMLButtonElement>("battleAuto").hidden = over;
  }
  function summary(types: string[]) {
    const c = new Map<string, number>();
    for (const t of types) c.set(t, (c.get(t) ?? 0) + 1);
    return [...c.entries()].map(([t, n]) => plural(n, t)).join(", ");
  }
  $("battleRoll").addEventListener("click", () => {
    const t = battleAt!;
    if ($("battleRoll").textContent === "Done") {
      closeSheets();
      render();
      return;
    }
    if (act({ kind: "fight", territory: t })) renderBattle();
  });
  $("battleAuto").addEventListener("click", () => {
    const t = battleAt!;
    let guard = 0;
    while (pendingBattles(rules, state, currentPlayer(def, state)!).includes(t) && guard++ < 50) {
      if (!act({ kind: "fight", territory: t })) break;
    }
    renderBattle();
  });
  $("battleRetreat").addEventListener("click", () => {
    if (act({ kind: "retreat", territory: battleAt! })) renderBattle();
  });

  // ---------- actions ----------
  primary.addEventListener("click", () => {
    const step = currentStep(def, state);
    if (step.delegate === "purchase") return openBuy();
    if (step.delegate === "tech") return openResearch();
    if (step.delegate === "battle") {
      const battles = pendingBattles(rules, state, step.player!);
      if (battles.length) return openBattle(battles[0]);
    }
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
    clearMove();
    select(undefined);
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
    $("battle").hidden = true;
    $("research").hidden = true;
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
    const options = rules.buyOptions(player, state.techs?.[player]);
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
    const news = prev ? state.log.slice(prev.log.length).slice(-6) : [];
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
