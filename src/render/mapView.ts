// Touch map: draws a TripleA map pack with owner colours and units, and turns
// pinch / pan / tap / double-tap into camera moves and territory selection.
// Render reads state; it never writes it.

import type { MapPack, Point } from "../model/game";
import { stacksOf, type GameState } from "../engine/state";

export interface MapViewOptions {
  onSelect: (territory: string | undefined) => void;
  /** Screen-space insets the map should keep clear (top bar, bottom sheet). */
  insets: () => { top: number; bottom: number };
  /** Return false while quick repeated taps mean something else (e.g. placing units). */
  doubleTapZoom?: () => boolean;
}

interface Camera {
  s: number; // screen px per map px
  x: number; // map x at screen left
  y: number; // map y at screen top
}

const UNIT_PX = 48; // TripleA unit art is 48 × 48 map px
const TAP_SLOP = 10; // px a finger may drift and still count as a tap
const DOUBLE_TAP_MS = 300;

export class MapView {
  private ctx: CanvasRenderingContext2D;
  private board: HTMLCanvasElement; // map art + owner tint, map resolution
  private cam: Camera = { s: 1, x: 0, y: 0 };
  private dpr = 1;
  private w = 0; // CSS px
  private h = 0;
  private dirty = true;
  private selected: string | undefined;
  private highlights = new Set<string>();
  private attackHighlights = new Set<string>();
  private paths = new Map<string, Path2D>();
  private bounds = new Map<string, [number, number, number, number]>();
  private landFirst: string[] = [];
  private impassable = new Set<string>();
  private pointers = new Map<number, { x: number; y: number }>();
  private gesture: {
    startX: number;
    startY: number;
    startT: number;
    moved: boolean;
    pinchDist?: number;
    pinchMid?: Point;
    pinchCam?: Camera;
  } | null = null;
  private lastTap = { t: 0, x: 0, y: 0 };
  private velocity = { x: 0, y: 0, t: 0 };
  private inertiaRaf = 0;
  private zoomAnim = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private pack: MapPack,
    private baseImage: HTMLImageElement,
    private reliefImage: HTMLImageElement | undefined,
    private unitImages: Map<string, HTMLImageElement>,
    private state: GameState,
    private opts: MapViewOptions
  ) {
    this.ctx = canvas.getContext("2d")!;
    this.board = document.createElement("canvas");
    this.board.width = pack.geo.width;
    this.board.height = pack.geo.height;

    const water = new Set(pack.game.territories.filter((t) => t.water).map((t) => t.name));
    for (const [name, rings] of Object.entries(pack.geo.polygons)) {
      const p = new Path2D();
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const r of rings) {
        p.moveTo(r[0], r[1]);
        for (let i = 2; i < r.length; i += 2) p.lineTo(r[i], r[i + 1]);
        p.closePath();
        for (let i = 0; i < r.length; i += 2) {
          minX = Math.min(minX, r[i]); maxX = Math.max(maxX, r[i]);
          minY = Math.min(minY, r[i + 1]); maxY = Math.max(maxY, r[i + 1]);
        }
      }
      this.paths.set(name, p);
      this.bounds.set(name, [minX, minY, maxX, maxY]);
    }
    // Land is tested before sea so islands inside sea-zone polygons win.
    this.landFirst = [...this.paths.keys()].sort((a, b) => Number(water.has(a)) - Number(water.has(b)));

    for (const a of pack.game.attachments)
      if (a.name === "territoryAttachment" && a.options.isImpassable === "true") this.impassable.add(a.attachTo);

    this.paintBoard();
    this.resize();
    this.fitHeight();
    this.bindInput();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.loop();
  }

  setState(state: GameState) {
    const ownersChanged = JSON.stringify(state.owners) !== JSON.stringify(this.state.owners);
    this.state = state;
    if (ownersChanged) this.paintBoard();
    this.dirty = true;
  }

  /** Territories to mark as valid targets (e.g. where the chosen unit can be placed). */
  setHighlights(list: Iterable<string>, attack: Iterable<string> = []) {
    this.highlights = new Set(list);
    this.attackHighlights = new Set(attack);
    this.dirty = true;
  }

  select(t: string | undefined) {
    this.selected = t;
    this.dirty = true;
  }

  /** Smoothly centres a territory in the visible area. */
  focus(t: string, scale?: number) {
    const c = this.pack.geo.centers[t];
    if (!c) return;
    const ins = this.opts.insets();
    const s = scale ?? Math.max(this.cam.s, this.minScale() * 1.8);
    const visH = this.h - ins.top - ins.bottom;
    this.animateTo({ s, x: c[0] - this.w / 2 / s, y: c[1] - (ins.top + visH / 2) / s });
  }

  /** Animates so all the given territories are in view between the top bar and `bottomPx`. */
  fitTo(list: string[], bottomPx: number) {
    if (!list.length) return;
    const { width: W, wrapX } = this.pack.geo;
    // Use the first territory as the anchor and unwrap the others towards it (shortest way round).
    const b0 = this.bounds.get(list[0]);
    if (!b0) return;
    const ax = (b0[0] + b0[2]) / 2;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of list) {
      const b = this.bounds.get(t);
      if (!b) continue;
      let shift = 0;
      if (wrapX) {
        const cx = (b[0] + b[2]) / 2;
        if (cx - ax > W / 2) shift = -W;
        else if (ax - cx > W / 2) shift = W;
      }
      minX = Math.min(minX, b[0] + shift); maxX = Math.max(maxX, b[2] + shift);
      minY = Math.min(minY, b[1]); maxY = Math.max(maxY, b[3]);
    }
    const top = this.opts.insets().top + 16;
    const visW = this.w - 32, visH = this.h - bottomPx - top - 8;
    const pad = 40;
    const fit = Math.min(visW / (maxX - minX + pad * 2), visH / (maxY - minY + pad * 2));
    const s = Math.min(Math.max(fit, this.minScale()), 1.1);
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    this.animateTo({ s, x: cx - this.w / 2 / s, y: cy - (top + visH / 2) / s }, 380);
  }

  /** Where a territory's centre is on screen (CSS px), e.g. for tests. */
  screenPointOf(t: string): [number, number] | undefined {
    const c = this.pack.geo.centers[t];
    if (!c) return undefined;
    const { width: W, wrapX } = this.pack.geo;
    let dx = c[0] - this.cam.x;
    if (wrapX) dx = ((dx % W) + W) % W;
    return [dx * this.cam.s, (c[1] - this.cam.y) * this.cam.s];
  }

  /** Pans just enough to keep a territory's centre clear of the given bottom overlay. */
  reveal(t: string, bottomPx: number) {
    const c = this.pack.geo.centers[t];
    if (!c) return;
    const { width: W, wrapX } = this.pack.geo;
    const top = this.opts.insets().top + 12;
    const bottom = this.h - bottomPx;
    let dxMap = c[0] - this.cam.x;
    if (wrapX) dxMap = ((dxMap % W) + W) % W;
    const sx = dxMap * this.cam.s;
    const sy = (c[1] - this.cam.y) * this.cam.s;
    if (sy >= top && sy <= bottom && sx >= 12 && sx <= this.w - 12) return;
    const targetY = sy < top || sy > bottom ? c[1] - (top + (bottom - top) / 2) / this.cam.s : this.cam.y;
    const targetX = sx < 12 || sx > this.w - 12 ? c[0] - this.w / 2 / this.cam.s : this.cam.x;
    this.animateTo({ s: this.cam.s, x: targetX, y: targetY });
  }

  // ---------- drawing ----------

  private paintBoard() {
    // Same order as TripleA's MapPanel: base map, owner colour per land
    // territory (with a black outline), then the semi-transparent relief on top.
    const g = this.board.getContext("2d")!;
    const { geo, game } = this.pack;
    g.globalCompositeOperation = "source-over";
    g.globalAlpha = 1;
    g.drawImage(this.baseImage, 0, 0);
    const water = new Set(game.territories.filter((t) => t.water).map((t) => t.name));
    g.lineWidth = 1;
    g.strokeStyle = "#000";
    for (const { name: t } of game.territories) {
      if (water.has(t)) continue;
      const owner = this.state.owners[t];
      const path = this.paths.get(t);
      // TripleA: impassable land gets the Impassable colour, unowned land the Neutral one.
      const color = this.impassable.has(t) ? geo.colors.Impassable : geo.colors[owner ?? "Neutral"];
      if (!path || !color) continue;
      g.fillStyle = color;
      g.fill(path);
      g.stroke(path);
    }
    if (this.reliefImage) g.drawImage(this.reliefImage, 0, 0);
    this.dirty = true;
  }

  private loop = () => {
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
    requestAnimationFrame(this.loop);
  };

  private draw() {
    const { ctx, cam, dpr } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#16384f";
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.imageSmoothingQuality = "high";

    for (const ox of this.wrapOffsets()) {
      ctx.setTransform(cam.s * dpr, 0, 0, cam.s * dpr, (-cam.x + ox) * cam.s * dpr, -cam.y * cam.s * dpr);
      ctx.drawImage(this.board, 0, 0);
      this.drawOverlays(ox);
    }
  }

  private wrapOffsets(): number[] {
    const { width: W, wrapX } = this.pack.geo;
    if (!wrapX) return [0];
    const left = this.cam.x;
    const right = this.cam.x + this.w / this.cam.s;
    const out: number[] = [];
    for (let k = Math.floor(left / W); k <= Math.floor(right / W); k++) out.push(k * W);
    return out;
  }

  private drawOverlays(ox: number) {
    const { ctx, cam } = this;
    const { geo } = this.pack;
    const viewL = cam.x - ox - 60, viewR = cam.x - ox + this.w / cam.s + 60;
    const viewT = cam.y - 60, viewB = cam.y + this.h / cam.s + 60;

    // Valid targets: a light wash and a bright edge.
    if (this.highlights.size || this.attackHighlights.size) {
      ctx.save();
      ctx.lineJoin = "round";
      const paint = (set: Set<string>, fill: string, edge: string) => {
        for (const t of set) {
          const p = this.paths.get(t);
          if (!p) continue;
          ctx.fillStyle = fill;
          ctx.fill(p);
          ctx.strokeStyle = edge;
          ctx.lineWidth = 3.5 / cam.s;
          ctx.stroke(p);
        }
      };
      paint(this.highlights, "rgba(255, 236, 140, 0.28)", "#ffe36e");
      paint(this.attackHighlights, "rgba(255, 70, 60, 0.30)", "#ff5a4e");
      ctx.restore();
    }

    // Selection outline.
    if (this.selected) {
      const p = this.paths.get(this.selected);
      if (p) {
        ctx.save();
        ctx.lineJoin = "round";
        ctx.strokeStyle = "rgba(0,0,0,.55)";
        ctx.lineWidth = 9 / cam.s;
        ctx.stroke(p);
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 4 / cam.s;
        ctx.stroke(p);
        ctx.restore();
      }
    }

    // Units: one icon per owner+type stack on the territory's placement points.
    const fontPx = Math.max(12, 13 / cam.s);
    ctx.font = `700 ${fontPx}px -apple-system, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [t, units] of Object.entries(this.state.units)) {
      const b = this.bounds.get(t);
      if (!b || b[2] < viewL || b[0] > viewR || b[3] < viewT || b[1] > viewB) continue;
      const spots = geo.place[t] ?? (geo.centers[t] ? [geo.centers[t]] : []);
      if (!spots.length) continue;
      stacksOf(units).forEach((st, i) => {
        const spot = spots[i] ?? overflowSpot(spots, i);
        const img = this.unitImages.get(`${st.owner}/${st.type}`);
        if (img) ctx.drawImage(img, spot[0], spot[1], UNIT_PX, UNIT_PX);
        if (st.count > 1) {
          const cx = spot[0] + UNIT_PX - 4, cy = spot[1] + UNIT_PX - 6;
          const label = String(st.count);
          const r = Math.max(fontPx * 0.72, (ctx.measureText(label).width + fontPx * 0.5) / 2);
          ctx.fillStyle = "rgba(15,17,19,.82)";
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = "#fff";
          ctx.fillText(label, cx, cy + fontPx * 0.04);
        }
      });
    }
  }

  // ---------- camera ----------

  private resize() {
    const r = this.canvas.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.w = r.width;
    this.h = r.height;
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.clamp();
    this.dirty = true;
  }

  private minScale() {
    const ins = this.opts.insets();
    // Whole map height fits between the top bar and the collapsed sheet.
    return Math.max(0.1, (this.h - ins.top - ins.bottom) / this.pack.geo.height);
  }

  private fitHeight() {
    const ins = this.opts.insets();
    const s = this.minScale();
    // Start centred on Europe-ish: the map's middle third.
    this.cam = { s, x: this.pack.geo.width * 0.29 - this.w / 2 / s, y: -ins.top / s };
    this.clamp();
  }

  private clamp() {
    const { width: W, height: H, wrapX } = this.pack.geo;
    const ins = this.opts.insets();
    const min = this.minScale();
    this.cam.s = Math.min(Math.max(this.cam.s, min), 1.6); // map art is 1×; past ~1.6 it pixelates
    const s = this.cam.s;
    const top = -ins.top / s;
    const bottom = H - (this.h - ins.bottom) / s;
    this.cam.y = Math.min(Math.max(this.cam.y, top), Math.max(top, bottom));
    if (wrapX) this.cam.x = ((this.cam.x % W) + W) % W;
    else this.cam.x = Math.min(Math.max(this.cam.x, 0), Math.max(0, W - this.w / s));
  }

  private zoomAt(sx: number, sy: number, newScale: number, from = this.cam) {
    const mx = from.x + sx / from.s;
    const my = from.y + sy / from.s;
    this.cam = { s: newScale, x: mx - sx / newScale, y: my - sy / newScale };
    this.clamp();
    this.dirty = true;
  }

  private animateTo(target: Camera, ms = 280) {
    cancelAnimationFrame(this.zoomAnim);
    cancelAnimationFrame(this.inertiaRaf);
    const from = { ...this.cam };
    const W = this.pack.geo.width;
    let dx = target.x - from.x;
    if (this.pack.geo.wrapX) dx = ((dx + W / 2) % W + W) % W - W / 2; // shortest way round
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      this.cam = { s: from.s + (target.s - from.s) * e, x: from.x + dx * e, y: from.y + (target.y - from.y) * e };
      this.clamp();
      this.dirty = true;
      if (k < 1) this.zoomAnim = requestAnimationFrame(step);
    };
    this.zoomAnim = requestAnimationFrame(step);
  }

  // ---------- input ----------

  private bindInput() {
    const c = this.canvas;
    c.style.touchAction = "none";
    c.addEventListener("pointerdown", this.onDown);
    c.addEventListener("pointermove", this.onMove);
    c.addEventListener("pointerup", this.onUp);
    c.addEventListener("pointercancel", this.onUp);
    c.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const r = c.getBoundingClientRect();
        this.zoomAt(e.clientX - r.left, e.clientY - r.top, this.cam.s * Math.exp(-e.deltaY * 0.0015));
      },
      { passive: false }
    );
    // iOS Safari pinch-zooms the page unless gesture events are cancelled.
    for (const ev of ["gesturestart", "gesturechange", "gestureend"]) c.addEventListener(ev, (e) => e.preventDefault());
  }

  private local(e: PointerEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private onDown = (e: PointerEvent) => {
    this.canvas.setPointerCapture(e.pointerId);
    cancelAnimationFrame(this.inertiaRaf);
    cancelAnimationFrame(this.zoomAnim);
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    if (this.pointers.size === 1) {
      this.gesture = { startX: p.x, startY: p.y, startT: performance.now(), moved: false };
      this.velocity = { x: 0, y: 0, t: performance.now() };
    } else if (this.pointers.size === 2 && this.gesture) {
      const [a, b] = [...this.pointers.values()];
      this.gesture.moved = true;
      this.gesture.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.gesture.pinchMid = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      this.gesture.pinchCam = { ...this.cam };
    }
  };

  private onMove = (e: PointerEvent) => {
    const prev = this.pointers.get(e.pointerId);
    if (!prev || !this.gesture) return;
    const p = this.local(e);
    this.pointers.set(e.pointerId, p);
    const g = this.gesture;

    if (this.pointers.size >= 2 && g.pinchDist && g.pinchMid && g.pinchCam) {
      const [a, b] = [...this.pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const mid: Point = [(a.x + b.x) / 2, (a.y + b.y) / 2];
      const s = g.pinchCam.s * (dist / g.pinchDist);
      // Zoom about the original midpoint, then pan by how far the midpoint moved.
      this.zoomAt(g.pinchMid[0], g.pinchMid[1], s, g.pinchCam);
      this.cam.x -= (mid[0] - g.pinchMid[0]) / this.cam.s;
      this.cam.y -= (mid[1] - g.pinchMid[1]) / this.cam.s;
      this.clamp();
      return;
    }

    if (!g.moved && Math.hypot(p.x - g.startX, p.y - g.startY) > TAP_SLOP) g.moved = true;
    if (g.moved) {
      const dx = p.x - prev.x, dy = p.y - prev.y;
      this.cam.x -= dx / this.cam.s;
      this.cam.y -= dy / this.cam.s;
      this.clamp();
      this.dirty = true;
      const now = performance.now();
      const dt = Math.max(1, now - this.velocity.t);
      this.velocity = { x: 0.8 * (dx / dt) + 0.2 * this.velocity.x, y: 0.8 * (dy / dt) + 0.2 * this.velocity.y, t: now };
    }
  };

  private onUp = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    if (!g || !p) return;

    if (this.pointers.size === 1) {
      // Pinch ended with one finger still down: continue as a pan from here.
      const [rest] = [...this.pointers.values()];
      this.gesture = { startX: rest.x, startY: rest.y, startT: performance.now(), moved: true };
      return;
    }
    if (this.pointers.size > 0) return;
    this.gesture = null;

    if (!g.moved && performance.now() - g.startT < 500) {
      const now = performance.now();
      const isDouble =
        (this.opts.doubleTapZoom?.() ?? true) &&
        now - this.lastTap.t < DOUBLE_TAP_MS &&
        Math.hypot(p.x - this.lastTap.x, p.y - this.lastTap.y) < 30;
      this.lastTap = { t: isDouble ? 0 : now, x: p.x, y: p.y };
      if (isDouble) {
        const target = this.cam.s < this.minScale() * 2.2 ? this.cam.s * 2.2 : this.minScale();
        const mx = this.cam.x + p.x / this.cam.s, my = this.cam.y + p.y / this.cam.s;
        this.animateTo({ s: target, x: mx - p.x / target, y: my - p.y / target });
        return;
      }
      const t = this.hitTest(p.x, p.y);
      this.select(t);
      this.opts.onSelect(t);
      return;
    }

    // Fling.
    if (performance.now() - this.velocity.t < 80 && Math.hypot(this.velocity.x, this.velocity.y) > 0.15) {
      let vx = this.velocity.x, vy = this.velocity.y, last = performance.now();
      const step = (now: number) => {
        const dt = now - last;
        last = now;
        this.cam.x -= (vx * dt) / this.cam.s;
        this.cam.y -= (vy * dt) / this.cam.s;
        const decay = Math.pow(0.995, dt);
        vx *= decay;
        vy *= decay;
        this.clamp();
        this.dirty = true;
        if (Math.hypot(vx, vy) > 0.02) this.inertiaRaf = requestAnimationFrame(step);
      };
      this.inertiaRaf = requestAnimationFrame(step);
    }
  };

  hitTest(sx: number, sy: number): string | undefined {
    const { width: W, wrapX } = this.pack.geo;
    let mx = this.cam.x + sx / this.cam.s;
    const my = this.cam.y + sy / this.cam.s;
    if (wrapX) mx = ((mx % W) + W) % W;
    const g = this.ctx;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0); // paths are in map space
    try {
      for (const name of this.landFirst) {
        const b = this.bounds.get(name)!;
        if (mx < b[0] || mx > b[2] || my < b[1] || my > b[3]) continue;
        if (g.isPointInPath(this.paths.get(name)!, mx, my, "evenodd")) return name;
      }
      return undefined;
    } finally {
      g.restore();
    }
  }
}

function overflowSpot(spots: Point[], i: number): Point {
  // More stacks than placement points: continue the last row to the right.
  const last = spots[spots.length - 1];
  return [last[0] + (i - spots.length + 1) * (UNIT_PX + 4), last[1]];
}
