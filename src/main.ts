import { loadMapPack, territoryInfo, unitStats, type MapPack } from "./model/game";
import { initialState, type GameState } from "./engine/state";
import { MapView } from "./render/mapView";
import { turnPhases } from "./ui/phases";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const UNIT_NAMES: Record<string, string> = {
  aaGun: "AA gun",
  armour: "Armour",
  factory: "Industrial complex",
};
const unitName = (t: string) => {
  const n = UNIT_NAMES[t] ?? t.replace(/([a-z])([A-Z])/g, "$1 $2");
  return n.charAt(0).toUpperCase() + n.slice(1);
};

async function main() {
  const msg = $("loadMsg");
  const pack = await loadMapPack("revised");
  msg.textContent = "Loading art…";

  const [baseImage, reliefImage, unitImages] = await Promise.all([
    loadImage(pack.base + "base.webp"),
    pack.geo.hasRelief ? loadImage(pack.base + "relief.webp").catch(() => undefined) : undefined,
    loadUnitImages(pack),
  ]);
  const state = initialState(pack.id, pack.game);
  const info = territoryInfo(pack.game);
  const stats = unitStats(pack.game);

  const bar = $("bar");
  const phases = $("phases");
  const card = $("card");
  const cardBody = $("cardBody");

  renderTurn(pack, state);
  const syncPhaseHeight = () => document.documentElement.style.setProperty("--phase-h", phases.offsetHeight + "px");
  syncPhaseHeight();
  new ResizeObserver(syncPhaseHeight).observe(phases);

  let selected: string | undefined;
  const view = new MapView($("map") as HTMLCanvasElement, pack, baseImage, reliefImage, unitImages, state, {
    insets: () => ({ top: bar.offsetHeight, bottom: phases.offsetHeight }),
    // Tapping the selected territory again closes its card.
    onSelect: (t) => select(t === selected ? undefined : t),
  });

  function select(t: string | undefined) {
    selected = t;
    view.select(t);
    if (!t) {
      card.hidden = true;
      return;
    }
    renderCard(t);
    card.hidden = false;
    // Keep the territory visible above the card.
    requestAnimationFrame(() => view.reveal(t, card.offsetHeight + phases.offsetHeight + 16));
  }

  function renderCard(t: string) {
    const ti = info.get(t)!;
    const owner = state.owners[t];
    const stacks = state.units[t] ?? [];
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
        (s, i) => `<button class="uchip" type="button" data-i="${i}" aria-pressed="false"
          aria-label="${s.count} ${esc(unitName(s.type))}, ${esc(s.owner)}">
          <img src="${pack.base}units/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.type)}.png" alt="">
          <b>${s.count}</b></button>`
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
        const st = stats.get(s.type);
        for (const o of cardBody.querySelectorAll(".uchip")) o.setAttribute("aria-pressed", String(o === b));
        if (statEl && st) {
          statEl.innerHTML = `<b>${esc(unitName(s.type))}</b> · attack ${st.attack} · defence ${st.defense} · move ${st.movement}${st.cost ? ` · ${st.cost} PUs` : ""}`;
        }
      });
    }
  }

  // Close: the button, or a downward swipe on the card.
  $("cardClose").addEventListener("click", () => select(undefined));
  let swipeY: number | null = null;
  card.addEventListener("pointerdown", (e) => (swipeY = e.clientY));
  card.addEventListener("pointerup", (e) => {
    if (swipeY !== null && e.clientY - swipeY > 40) select(undefined);
    swipeY = null;
  });

  $("loading").classList.add("gone");
}

function renderTurn(pack: MapPack, state: GameState) {
  const step = pack.game.steps[state.stepIndex];
  const player = step?.player;
  $("turnName").textContent = player ? `${player} · Round ${state.round}` : `Round ${state.round}`;
  $("turnStep").textContent = player && pack.game.alliances[player] ? pack.game.alliances[player] : "";
  const flag = $<HTMLImageElement>("turnFlag");
  if (player) flag.src = `${pack.base}flags/${encodeURIComponent(player)}.png`;
  flag.style.visibility = player ? "visible" : "hidden";
  $("turnPus").textContent = player ? String(state.resources[player]?.PUs ?? 0) : "–";

  const { list, current } = turnPhases(pack.game, state.stepIndex);
  $("phaseList").innerHTML = list
    .map((p, i) => `<li class="${i < current ? "done" : i === current ? "now" : ""}"${i === current ? ' aria-current="step"' : ""}>${p.label}</li>`)
    .join("");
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
