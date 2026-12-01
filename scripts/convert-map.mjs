#!/usr/bin/env node
// Converts a TripleA map folder into a web map pack under public/maps/<id>/.
//
//   node scripts/convert-map.mjs <tripleaMapFolder> <gameXmlFileName> <id>
//   node scripts/convert-map.mjs ../maps/world_war_ii_revised-master ww2v2.xml revised
//
// Output:
//   game.json  the game XML, normalised (see src/model/game.ts)
//   geo.json   map size, player colours, polygons, centres, unit placement points
//   map.webp   base tiles + relief tiles composited into one image
//   mini.jpg   TripleA's small overview map
//   units/<Player>/<unit>.png and flags/<Player>.png (map's own art first, else TripleA's defaults)

import fs from "node:fs";
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import sharp from "sharp";

const [, , srcArg, xmlName, id] = process.argv;
if (!srcArg || !xmlName || !id) {
  console.error("usage: convert-map.mjs <tripleaMapFolder> <gameXmlFileName> <id>");
  process.exit(1);
}
const root = path.resolve(srcArg);
const mapDir = fs.existsSync(path.join(root, "map")) ? path.join(root, "map") : root;
const outDir = path.resolve("public/maps", id);
const vendor = path.resolve("vendor/triplea-assets");
fs.mkdirSync(outDir, { recursive: true });

// ---------- game XML ----------
const xmlPath = findFile(mapDir, xmlName);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  isArray: (_name, _jpath, _isLeaf, isAttribute) => !isAttribute, // every element an array; attributes stay strings
});
const doc = parser.parse(fs.readFileSync(xmlPath, "utf8")).game[0];
const one = (x) => (x ? x[0] : undefined);
const many = (x) => x || [];

const game = {
  name: one(doc.info)?.name,
  version: one(doc.info)?.version,
  territories: many(one(doc.map)?.territory).map((t) => ({
    name: t.name,
    water: t.water === "true",
  })),
  connections: many(one(doc.map)?.connection).map((c) => [c.t1, c.t2]),
  resources: many(one(doc.resourceList)?.resource).map((r) => r.name),
  players: many(one(doc.playerList)?.player).map((p) => ({ name: p.name, optional: p.optional === "true" })),
  alliances: Object.fromEntries(many(one(doc.playerList)?.alliance).map((a) => [a.player, a.alliance])),
  unitTypes: many(one(doc.unitList)?.unit).map((u) => u.name),
  delegates: Object.fromEntries(
    many(one(doc.gamePlay)?.delegate).map((d) => [d.name, { javaClass: d.javaClass, display: d.display }])
  ),
  steps: many(one(one(doc.gamePlay)?.sequence)?.step).map((s) => ({
    name: s.name,
    delegate: s.delegate,
    player: s.player,
    display: s.display,
    maxRunCount: s.maxRunCount ? Number(s.maxRunCount) : undefined,
  })),
  productionRules: Object.fromEntries(
    many(one(doc.production)?.productionRule).map((r) => [
      r.name,
      {
        cost: Object.fromEntries(many(r.cost).map((c) => [c.resource, Number(c.quantity)])),
        result: Object.fromEntries(many(r.result).map((c) => [c.resourceOrUnit, Number(c.quantity)])),
      },
    ])
  ),
  productionFrontiers: Object.fromEntries(
    many(one(doc.production)?.productionFrontier).map((f) => [f.name, many(f.frontierRules).map((r) => r.name)])
  ),
  playerProduction: Object.fromEntries(
    many(one(doc.production)?.playerProduction).map((p) => [p.player, p.frontier])
  ),
  technologies: many(one(one(doc.technology)?.technologies)?.techname).map((t) => t.name),
  attachments: many(one(doc.attachmentList)?.attachment).map((a) => ({
    name: a.name,
    attachTo: a.attachTo,
    type: a.type,
    javaClass: a.javaClass,
    options: Object.fromEntries(
      many(a.option).map((o) => [o.name, o.count !== undefined ? `${o.value}|count=${o.count}` : o.value])
    ),
  })),
  initial: {
    owners: Object.fromEntries(
      many(one(one(doc.initialize)?.ownerInitialize)?.territoryOwner).map((o) => [o.territory, o.owner])
    ),
    units: many(one(one(doc.initialize)?.unitInitialize)?.unitPlacement).map((u) => ({
      unitType: u.unitType,
      territory: u.territory,
      quantity: Number(u.quantity),
      owner: u.owner,
    })),
    resources: many(one(one(doc.initialize)?.resourceInitialize)?.resourceGiven).map((r) => ({
      player: r.player,
      resource: r.resource,
      quantity: Number(r.quantity),
    })),
  },
  properties: Object.fromEntries(
    many(one(doc.propertyList)?.property).map((p) => [p.name, coerce(p.value ?? one(p.value))])
  ),
};
write("game.json", game);

// ---------- geometry ----------
const props = readProps(path.join(mapDir, "map.properties"));
const width = Number(props["map.width"]);
const height = Number(props["map.height"]);
const colors = {};
for (const [k, v] of Object.entries(props)) if (k.startsWith("color.")) colors[k.slice(6)] = "#" + v;

const geo = {
  width,
  height,
  wrapX: (props["map.scrollWrapX"] ?? "true") !== "false",
  wrapY: props["map.scrollWrapY"] === "true",
  hasRelief: (props["map.hasRelief"] ?? "true") !== "false",
  blend: props["map.mapBlends"] === "true"
    ? { mode: props["map.mapBlendMode"] ?? "normal", alpha: parseFloat(props["map.mapBlendAlpha"] ?? "0.5") }
    : null,
  colors,
  polygons: readPolygons(path.join(mapDir, "polygons.txt")),
  centers: firstPoint(readPoints(path.join(mapDir, "centers.txt"))),
  place: readPoints(path.join(mapDir, "place.txt")),
  capitals: firstPoint(readPoints(path.join(mapDir, "capitols.txt"))),
  victoryCities: firstPoint(readPoints(path.join(mapDir, "vc.txt"))),
  puPlace: firstPoint(readPoints(path.join(mapDir, "pu_place.txt"))),
};
const missing = game.territories.filter((t) => !geo.polygons[t.name]).map((t) => t.name);
if (missing.length) console.warn("territories without polygons:", missing);
write("geo.json", geo);

// ---------- map images ----------
// TripleA paints base tiles, fills owned land with the owner's colour, then
// blends the relief tiles on top. Keep the two layers separate so the browser
// can do the same.
for (const [kind, file, opts] of [
  ["baseTiles", "base.webp", { quality: 85 }],
  ["reliefTiles", "relief.webp", { quality: 80, alphaQuality: 90 }],
]) {
  const dir = path.join(mapDir, kind);
  if (!fs.existsSync(dir)) continue;
  const tiles = [];
  for (const f of fs.readdirSync(dir)) {
    const m = /^(\d+)_(\d+)\.png$/.exec(f);
    if (m) tiles.push({ input: path.join(dir, f), left: Number(m[1]) * 256, top: Number(m[2]) * 256 });
  }
  await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(tiles)
    .webp({ ...opts, effort: 5 })
    .toFile(path.join(outDir, file));
}
const small = path.join(mapDir, "smallMap.jpeg");
if (fs.existsSync(small)) fs.copyFileSync(small, path.join(outDir, "mini.jpg"));

// ---------- unit and flag art ----------
for (const p of game.players) {
  for (const u of game.unitTypes) {
    const src =
      [path.join(mapDir, "units", p.name, u + ".png"), path.join(vendor, "units", p.name, u + ".png")].find((f) =>
        fs.existsSync(f)
      ) ?? path.join(vendor, "units", "missing_unit_image.png");
    copy(src, path.join(outDir, "units", p.name, u + ".png"));
  }
  for (const suffix of ["", "_small", "_large"]) {
    const src = [path.join(mapDir, "flags", p.name + suffix + ".png"), path.join(vendor, "flags", p.name + suffix + ".png")].find(
      (f) => fs.existsSync(f)
    );
    if (src) copy(src, path.join(outDir, "flags", p.name + suffix + ".png"));
  }
}

console.log(
  `${id}: ${game.territories.length} territories, ${game.connections.length} connections, ` +
    `${game.players.length} players, ${game.unitTypes.length} unit types, ${game.steps.length} steps -> ${outDir}`
);

// ---------- helpers ----------
function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name === name) return p;
    if (e.isDirectory()) {
      const r = findFileSafe(p, name);
      if (r) return r;
    }
  }
  throw new Error(`${name} not found under ${dir}`);
}
function findFileSafe(dir, name) {
  try {
    return findFile(dir, name);
  } catch {
    return undefined;
  }
}
function coerce(v) {
  if (v === "true") return true;
  if (v === "false") return false;
  if (v !== undefined && v !== "" && !isNaN(Number(v))) return Number(v);
  return v;
}
function readProps(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*([^#=\s][^=]*?)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
// "Name  (x,y)  (x,y) ..." -> { Name: [[x,y], ...] }
function readPoints(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const i = line.indexOf("(");
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    out[name] = [...line.slice(i).matchAll(/\((-?\d+)\s*,\s*(-?\d+)\)/g)].map((m) => [Number(m[1]), Number(m[2])]);
  }
  return out;
}
function firstPoint(points) {
  return Object.fromEntries(Object.entries(points).map(([k, v]) => [k, v[0]]));
}
// "Name  <  (x,y) ... >  <  ... >" -> { Name: [[x0,y0,x1,y1,...], ...] }
function readPolygons(file) {
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const i = line.indexOf("<");
    if (i < 0) continue;
    const name = line.slice(0, i).trim();
    out[name] = [...line.slice(i).matchAll(/<([^>]*)>/g)].map((m) =>
      [...m[1].matchAll(/\((-?\d+)\s*,\s*(-?\d+)\)/g)].flatMap((p) => [Number(p[1]), Number(p[2])])
    );
  }
  return out;
}
function write(name, data) {
  fs.writeFileSync(path.join(outDir, name), JSON.stringify(data));
}
function copy(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}
