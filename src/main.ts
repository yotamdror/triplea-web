import { loadMapPack, territoryInfo, unitStats, type MapPack } from "./model/game";
import { initialState, income, type GameState } from "./engine/state";
import { MapView } from "./render/mapView";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const UNIT_NAMES: Record<string, string> = {
  aaGun: "AA gun",
  armour: "Armour",
  factory: "Industrial complex",
};
const unitName = (t: string) => UNIT_NAMES[t] ?? t.replace(/([a-z])([A-Z])/g, "$1 $2");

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
  const neighbours = new Map<string, string[]>();
  for (const [a, b] of pack.game.connections) {
    (neighbours.get(a) ?? neighbours.set(a, []).get(a)!).push(b);
    (neighbours.get(b) ?? neighbours.set(b, []).get(b)!).push(a);
  }

  const bar = $("bar");
  const sheet = $("sheet");
  const body = $("sheetBody");

  const view = new MapView($("map") as HTMLCanvasElement, pack, baseImage, reliefImage, unitImages, state, {
    insets: () => ({ top: bar.offsetHeight, bottom: collapsedSheetHeight() }),
    onSelect: (t) => showTerritory(t),
  });

  function collapsedSheetHeight() {
    const was = sheet.classList.contains("open");
    if (!was) return sheet.offsetHeight;
    sheet.classList.remove("open");
    const h = sheet.offsetHeight;
    sheet.classList.add("open");
    return h;
  }

  renderTurn(pack, state);
  showTerritory(undefined);

  // Bottom sheet: tap the handle to open/close, or swipe it.
  const grab = $("grab");
  let grabY: number | null = null;
  grab.addEventListener("pointerdown", (e) => {
    grabY = e.clientY;
    grab.setPointerCapture(e.pointerId);
  });
  grab.addEventListener("pointerup", (e) => {
    if (grabY === null) return;
    const dy = e.clientY - grabY;
    grabY = null;
    if (Math.abs(dy) < 8) sheet.classList.toggle("open");
    else sheet.classList.toggle("open", dy < 0);
    grab.setAttribute("aria-label", sheet.classList.contains("open") ? "Collapse details" : "Expand details");
  });

  function showTerritory(t: string | undefined) {
    if (!t) {
      const p = currentPlayer(pack, state);
      body.innerHTML = `
        <p class="hint"><b>Tap a territory</b> for its units. Pinch or double-tap to zoom.</p>
        ${p ? `<p class="hint">${esc(p)} income: <b>${income(state, p, (x) => info.get(x)?.production ?? 0)} PUs</b> a turn.</p>` : ""}`;
      return;
    }
    const ti = info.get(t)!;
    const owner = state.owners[t];
    const stacks = state.units[t] ?? [];
    const flag = (p: string) => `${pack.base}flags/${encodeURIComponent(p)}_small.png`;
    const ownerLine = ti.water
      ? "Sea zone"
      : owner
        ? `<img src="${flag(owner)}" alt="">${esc(owner)}${pack.game.alliances[owner] ? ` · ${esc(pack.game.alliances[owner])}` : ""}`
        : "Neutral";

    const badges: string[] = [];
    if (ti.capitalOf) badges.push(`<span class="badge cap">${esc(ti.capitalOf)} capital</span>`);
    if (ti.victoryCity) badges.push(`<span class="badge">Victory city</span>`);
    if (ti.impassable) badges.push(`<span class="badge">Impassable</span>`);
    if (ti.originalOwner && owner && ti.originalOwner !== owner) badges.push(`<span class="badge">Originally ${esc(ti.originalOwner)}</span>`);

    const rows = stacks
      .map((s) => {
        const st = stats.get(s.type);
        const line = st ? `Attack ${st.attack} · Defence ${st.defense} · Move ${st.movement}${st.cost ? ` · ${st.cost} PUs` : ""}` : "";
        return `<div class="urow">
          <img src="${pack.base}units/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.type)}.png" alt="">
          <div><div class="n">${esc(unitName(s.type))}</div><div class="s">${esc(s.owner)} · ${esc(line)}</div></div>
          <div class="c">${s.count}</div></div>`;
      })
      .join("");

    const near = (neighbours.get(t) ?? [])
      .slice()
      .sort()
      .map((n) => {
        const o = state.owners[n];
        const ni = info.get(n);
        const dot = ni?.water ? "#2f6d96" : ni?.impassable ? pack.geo.colors.Impassable ?? "#d8ba7c" : (pack.geo.colors[o ?? "Neutral"] ?? "#888");
        return `<button class="chip" type="button" data-t="${esc(n)}"><i style="background:${dot}"></i>${esc(n)}</button>`;
      })
      .join("");

    body.innerHTML = `
      <div class="tHead">
        <div><h2 class="tName">${esc(t)}</h2><div class="tOwner">${ownerLine}</div></div>
        ${ti.water ? "" : `<div class="worth">${ti.production}<small>PUs</small></div>`}
      </div>
      ${badges.length ? `<div class="badges">${badges.join("")}</div>` : ""}
      <div class="unitsTitle">Units</div>
      ${rows || `<p class="empty">No units here.</p>`}
      <div class="unitsTitle">Next to</div>
      <div class="near">${near}</div>`;
    body.scrollTop = 0;
    for (const b of body.querySelectorAll<HTMLButtonElement>(".chip")) {
      b.addEventListener("click", () => {
        const n = b.dataset.t!;
        view.select(n);
        view.focus(n);
        showTerritory(n);
      });
    }
  }

  $("loading").classList.add("gone");
}

function currentPlayer(pack: MapPack, state: GameState) {
  return pack.game.steps[state.stepIndex]?.player;
}

function renderTurn(pack: MapPack, state: GameState) {
  const step = pack.game.steps[state.stepIndex];
  const player = step?.player;
  const what = step?.display ?? pack.game.delegates[step?.delegate ?? ""]?.display ?? step?.name ?? "";
  $("turnName").textContent = player ? `${player} · Round ${state.round}` : `Round ${state.round}`;
  $("turnStep").textContent = what;
  const flag = $<HTMLImageElement>("turnFlag");
  if (player) flag.src = `${pack.base}flags/${encodeURIComponent(player)}.png`;
  flag.style.visibility = player ? "visible" : "hidden";
  $("turnPus").textContent = player ? String(state.resources[player]?.PUs ?? 0) : "–";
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
          /* missing art: the stack still shows in the sheet */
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
