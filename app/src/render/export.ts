// Saving and loading a poster: the layout as JSON (positions, colors and the
// render settings that restore its look), and the poster as a print-ready SVG
// regrouped into named Illustrator layers, with the poster font embedded so the
// file renders the same anywhere.

import type { Frame } from '../interaction/frame';
import type { CurveHandle, LayoutLink, LayoutNode, LayoutResult, TaxonNode } from '../types';
import { parseDecorList, type DecorImage } from './decor';
import { clampToGamut } from './cmyk';
import { adjustHsl, paletteById, shade, SPLICED_TINT, tint, type TextInk } from './palette';
import { BIRD_LADDER, isColorRoot, ladder, makeLadder, setLadder, type Ladder } from '../taxonomy/ranks';
import {
  cropMarkGapIn, cropMarkSegments, cropMarkStrokeWidth, printGeometry, printHeaderComment,
  type Box, type PrintGeometry, type PrintOptions,
} from '../print-svg';
import { downloadBlob } from '../print-svg/download';
import { isHex } from '../util/color';
import { parseViewBox, round } from '../util/math';
import { TITLE_BOXES, TITLE_CORNERS, type SavedTitle } from '../util/title';

/** Render/state settings stored alongside a layout so a reload restores the look. */
export interface LayoutMeta {
  /** Bumped when the layout schema gains structure (e.g. the superfamily tier).
   *  Detection of old saves is structural, so this is informational for now. */
  schemaVersion?: number;
  paletteId?: string;
  contrastOrders?: boolean;
  familyColors?: boolean;
  depthFade?: number;
  /** Colors were clamped into the coated-CMYK gamut. */
  cmykSafe?: boolean;
  /** `'black'` when the neutral type was inked with the black plate alone. */
  textInk?: TextInk;
  /** Seed for the order-contrast solver, so a reloaded poster recolors identically. */
  colorSeed?: number;
  fontId?: string;
  intermediateTextStyle?: boolean;
  hideLeafCircles?: boolean;
  /** Taper the primary branch spokes by species count. */
  taperBranches?: boolean;
  /** Corner vignette strength (0 = off). */
  vignette?: number;
  /** Paper-grain overlay strength (0 = off). */
  grain?: number;
  /** Draw an inset border rectangle. */
  border?: boolean;
  /** Border stroke color. */
  borderColor?: string;
  /** Border inset, as a multiple of the border width. */
  borderInset?: number;
  /** Crop/aspect guide geometry, if one was set up. */
  frame?: Frame | null;
  /** The aspect-ratio string driving the frame (e.g. "3:2"). */
  frameAspect?: string;
  /** Snap-grid cell size in px (< 5 = off). */
  gridSize?: number;
  /** Free-floating decorative images, with their artwork embedded — a vector
   *  silhouette keeps the save small, an embedded bitmap does not (base64 runs
   *  about 1.37x the file), but either way the save stays self-contained. */
  decor?: DecorImage[];
  /** Which poster this layout came from, and the rank ladder it was built with.
   *  Absent in saves made before datasets existed — those are all bird layouts,
   *  so importJson falls back to the bird ladder. */
  dataset?: { id?: string; ladder: Ladder };
  /** The corner title block as configured. */
  title?: SavedTitle;
  /** The "Show detail down to" rank. */
  depth?: string;
  /** "Fold single-species genera". */
  foldMonotypic?: boolean;
  nestFamilies?: boolean;
  /** Hub-and-spoke or top-down; saves made before there was a choice are the former. */
  layoutStyle?: string;
  /** The fill algorithm the layout was arranged with. */
  fillAlgorithm?: string;
}

export interface ExportSvgOptions {
  /** The live layout — used to regroup the flat SVG into taxonomic layers. */
  result: LayoutResult;
  /** Path to the poster font's CSS (woff2 is inlined as base64). '' = system font. */
  fontCssPath?: string;
  /** Crop the export to this frame's interior (the guide border/label/grid are
   *  never exported). Omit/null to export the full poster canvas. */
  frame?: Frame | null;
  /** Multiply the exported pixel width/height by this factor so it imports at a
   *  larger size (vector stays crisp; only the default raster size grows).
   *  Ignored when {@link print} sets a physical size. Default 1. */
  scale?: number;
  /** Physical sizing; null keeps screen/scaled sizing. */
  print?: PrintOptions | null;
  filename?: string;
}

/** Text the renderer put on the black plate alone, for the file header. Counted
 *  off the clone rather than off the setting, so the note describes the runs that
 *  are really in the file. */
function kOnlyRuns(clone: SVGSVGElement): { count: number; hexes: string[] } {
  const els = Array.from(clone.querySelectorAll('[data-ink="k"]'));
  const hexes = new Set<string>();
  for (const e of els) {
    const f = e.getAttribute('fill');
    if (f) hexes.add(f.toLowerCase());
  }
  return { count: els.length, hexes: [...hexes].sort() };
}

/** Serialize the current layout (positions, radii, tilts, colors, hierarchy) as
 *  JSON text. Reflects the live tweaked state — drags, fill, rotation,
 *  label resizing. `meta` records the render settings so a reload looks identical. */
export function layoutJson(result: LayoutResult, meta: LayoutMeta = {}): string {
  const data = {
    meta: {
      ...meta,
      schemaVersion: 2,
      width: result.width, height: result.height, cx: result.cx, cy: result.cy,
      nodeCount: result.nodes.length,
      // Record the ladder so the ranks in this file can still be interpreted
      // after the app has been switched to a different poster. Written after the
      // spread so a caller's `dataset: undefined` cannot drop it.
      dataset: { ...(meta.dataset ?? {}), ladder: ladder() },
    },
    nodes: result.nodes.map((n) => ({
      id: n.id,
      parent: n.parent?.id ?? null,
      rank: n.rank,
      depth: n.depth,
      name: n.node.name,
      common: n.node.common ?? null,
      count: n.node.count,
      x: round(n.x),
      y: round(n.y),
      r: round(n.r),
      angle: round(n.angle, 4),
      tilt: n.tilt !== undefined ? round(n.tilt, 4) : null,
      flipped: !!n.flipped,
      fontScale: n.fontScale !== undefined ? round(n.fontScale, 3) : null,
      labelSide: n.labelSide,
      hueIndex: n.hueIndex,
      hueShift: n.hueShift ?? 0,
      lightJog: n.lightJog ?? 0,
      color: n.color,
      stroke: n.stroke,
      ...(n.spokes ? { spokes: n.spokes } : {}),
    })),
    links: result.links.map((lk) => ({
      source: lk.source.id, target: lk.target.id, color: lk.color,
      ...(lk.curve ? { curve: lk.curve } : {}),
    })),
  };
  return JSON.stringify(data, null, 2);
}

/** Download the current layout as a JSON file. */
export function exportJson(result: LayoutResult, meta: LayoutMeta = {}, filename = 'taxonomy-layout.json'): void {
  downloadBlob(new Blob([layoutJson(result, meta)], { type: 'application/json' }), filename);
}

// --- validation helpers for importJson ---------------------------------------
// A layout file can come from anywhere, so every field is checked for type
// before it reaches the renderer; a wrong-typed field is dropped (or falls back
// to a default) rather than rendered.

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
const hex = (v: unknown): string | undefined => (isHex(v) ? v.trim() : undefined);

function handle(v: unknown): CurveHandle | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const h = v as Record<string, unknown>;
  const t = num(h.t), u = num(h.u);
  return t !== undefined && u !== undefined ? { t, u } : undefined;
}

function curveOf(v: unknown): LayoutLink['curve'] | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const c = v as Record<string, unknown>;
  const c1 = handle(c.c1), c2 = handle(c.c2);
  return c1 && c2 ? { c1, c2 } : undefined;
}

/** A saved title block, or undefined unless `show` and `title` are present and
 *  typed; the optional lines fall back to empty and the corner to bottom-left. */
function titleOf(v: unknown): SavedTitle | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const t = v as Record<string, unknown>;
  const show = bool(t.show), title = str(t.title);
  if (show === undefined || title === undefined) return undefined;
  const corner = TITLE_CORNERS.find((c) => c === t.corner) ?? 'bottom-left';
  const box = TITLE_BOXES.find((b) => b === t.box) ?? 'none';
  return { show, title, subtitle: str(t.subtitle) ?? '', region: str(t.region) ?? '', source: str(t.source) ?? '', corner, box };
}

/** Type-guard: a plausible serialized Frame (all six geometry fields finite). */
function isFrame(v: unknown): v is Frame {
  if (!v || typeof v !== 'object') return false;
  const f = v as Record<string, unknown>;
  return ['ratioW', 'ratioH', 'x', 'y', 'w', 'h'].every((k) => num(f[k]) !== undefined);
}

/**
 * Make each branch's `hue` agree with the colour it was saved in. A save from before its
 * palette changed has hue numbers that now pick other colours, so a hue worked out from
 * them would draw the branch's label in one colour and its saved connectors in another.
 */
function keepSavedHues(nodes: LayoutNode[]): void {
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  /** The branch each node takes its hue from, and that branch's hue before correction. */
  const roots = new Map<LayoutNode, LayoutNode | undefined>();
  const rootOf = (n: LayoutNode): LayoutNode | undefined => {
    const seen = new Set<LayoutNode>();   // parents in a damaged file can form a loop
    let c: LayoutNode | undefined = n;
    while (c && !isColorRoot(c.rank, c.depth) && !seen.has(c)) { seen.add(c); c = c.parent; }
    return c && isColorRoot(c.rank, c.depth) ? c : undefined;
  };
  for (const n of nodes) roots.set(n, rootOf(n));

  const moved = new Set<LayoutNode>();
  // Shallow first: a superfamily added to an old save is a tint of its order's colour.
  for (const n of nodes.filter((x) => roots.get(x) === x).sort((a, b) => a.depth - b.depth)) {
    if (same(n.color, n.hue) || same(n.color, clampToGamut(n.hue))) continue;
    const over = n.parent && roots.get(n.parent);
    n.hue = over && same(n.color, tint(over.color, SPLICED_TINT)) ? over.hue : n.color;
    moved.add(n);
  }
  for (const n of nodes) {
    const root = roots.get(n);
    if (!root || root === n || !moved.has(root)) continue;
    n.hue = adjustHsl(root.hue, { dh: (n.hueShift ?? 0) - (root.hueShift ?? 0), dl: (n.lightJog ?? 0) - (root.lightJog ?? 0) });
  }
}

/**
 * Rebuild a LayoutResult from a JSON string produced by {@link exportJson}. Each
 * node's minimal TaxonNode is reconstructed and re-parented from the flat list
 * (children arrays are repopulated from parent ids) so rendering — which keys
 * leaf/intermediate styling off `node.children` — behaves exactly as it did when
 * the layout was exported. Throws if the JSON isn't a recognizable layout. */
export function importJson(text: string): { result: LayoutResult; meta: LayoutMeta; ladder: Ladder } {
  const data = JSON.parse(text);
  if (!data || !Array.isArray(data.nodes)) throw new Error('not a taxonomy layout (missing nodes)');

  // Install the ladder this layout was built with before reading a single rank.
  // Saves that predate datasets carry none and are always bird layouts.
  const saved = data.meta?.dataset?.ladder;
  const importedLadder = saved?.ranks?.length ? makeLadder(saved) : BIRD_LADDER;
  setLadder(importedLadder);

  const m = (data.meta && typeof data.meta === 'object' ? data.meta : {}) as Record<string, unknown>;
  const width = num(m.width) ?? 1600;
  const height = num(m.height) ?? 1000;
  const cx = num(m.cx) ?? width / 2;
  const cy = num(m.cy) ?? height / 2;

  // Rebuild each node's `hue` — the base color ingredient every later color
  // decision reads (order/superfamily label fills, nodes added by reconcile
  // inheriting a parent's hue). It isn't serialized: applyColoring derives it
  // from hueIndex + hueShift/lightJog against the palette, so resolve it the
  // same way here, against the palette this layout was saved with.
  const hues = paletteById(str(m.paletteId) ?? '').hues;
  const hueOf = (idx: number, dh: number, dl: number): string =>
    adjustHsl(hues[(idx >= 0 ? idx : 0) % hues.length], { dh, dl });

  type RawNode = Record<string, unknown>;
  const raws: RawNode[] = [];
  const byId = new Map<string, LayoutNode>();
  const taxaById = new Map<string, TaxonNode>();
  for (const nd of data.nodes as unknown[]) {
    if (!nd || typeof nd !== 'object') continue;
    const r = nd as RawNode;
    const id = str(r.id);
    if (!id || byId.has(id)) continue;   // a node needs an id, and only one node may have it
    const name = str(r.name) ?? id;
    const rank = str(r.rank) ?? '';
    const taxon: TaxonNode = { name, rank, common: str(r.common), count: num(r.count) ?? 1, children: [] };
    const hueIndex = num(r.hueIndex) ?? -1;
    const hueShift = num(r.hueShift) ?? 0;
    const lightJog = num(r.lightJog) ?? 0;
    const hue = hueOf(hueIndex, hueShift, lightJog);
    const color = hex(r.color) ?? hue;
    const fontScale = num(r.fontScale);
    taxaById.set(id, taxon);
    byId.set(id, {
      id,
      node: taxon,
      rank,
      depth: num(r.depth) ?? 0,
      x: num(r.x) ?? cx, y: num(r.y) ?? cy, r: Math.max(0, num(r.r) ?? 8),
      angle: num(r.angle) ?? 0,
      hue, hueIndex, hueShift, lightJog,
      color,
      stroke: hex(r.stroke) ?? shade(color, 0.28),
      labelSide: r.labelSide === 'left' ? 'left' : 'right',
      tilt: num(r.tilt),
      flipped: !!r.flipped,
      ...(r.spokes === 'facing' ? { spokes: 'facing' as const } : {}),
      fontScale: fontScale !== undefined && fontScale > 0 ? fontScale : undefined,
    });
    raws.push(r);
  }
  // Re-parent + rebuild children arrays.
  for (const r of raws) {
    const parentId = str(r.parent);
    if (!parentId) continue;
    const id = r.id as string;
    const child = byId.get(id)!;
    const parent = byId.get(parentId);
    if (!parent || parent === child) continue;
    child.parent = parent;
    parent.node.children!.push(taxaById.get(id)!);
  }

  const nodes = [...byId.values()];
  keepSavedHues(nodes);
  const links: LayoutLink[] = [];
  for (const lk of Array.isArray(data.links) ? data.links as unknown[] : []) {
    if (!lk || typeof lk !== 'object') continue;
    const l = lk as Record<string, unknown>;
    const source = byId.get(str(l.source) ?? '');
    const target = byId.get(str(l.target) ?? '');
    if (!source || !target) continue;
    const curve = curveOf(l.curve);
    links.push({
      id: `link:${target.id}`,
      source, target,
      color: hex(l.color) ?? shade(source.hue, 0.05),
      ...(curve ? { curve } : {}),
    });
  }

  const layoutStyle = m.layoutStyle === 'down' ? 'down' : 'radial';
  const result: LayoutResult = { nodes, links, width, height, cx, cy, ...(layoutStyle === 'down' ? { flow: 'down' as const } : {}) };
  const dataset = m.dataset as { id?: unknown } | undefined;
  const textInk = m.textInk === 'black' || m.textInk === 'palette' ? m.textInk : undefined;
  const meta: LayoutMeta = {
    paletteId: str(m.paletteId),
    contrastOrders: bool(m.contrastOrders),
    familyColors: bool(m.familyColors),
    depthFade: num(m.depthFade),
    cmykSafe: bool(m.cmykSafe),
    textInk,
    colorSeed: num(m.colorSeed),
    fontId: str(m.fontId),
    intermediateTextStyle: bool(m.intermediateTextStyle),
    hideLeafCircles: bool(m.hideLeafCircles),
    taperBranches: bool(m.taperBranches),
    vignette: num(m.vignette),
    grain: num(m.grain),
    border: bool(m.border),
    borderColor: hex(m.borderColor),
    borderInset: num(m.borderInset),
    frame: isFrame(m.frame) ? m.frame : undefined,
    frameAspect: str(m.frameAspect),
    gridSize: num(m.gridSize),
    decor: m.decor ? parseDecorList(m.decor) : undefined,
    dataset: dataset && typeof dataset.id === 'string' && dataset.id ? { id: dataset.id, ladder: importedLadder } : undefined,
    title: titleOf(m.title),
    depth: str(m.depth),
    foldMonotypic: bool(m.foldMonotypic),
    nestFamilies: bool(m.nestFamilies),
    layoutStyle,
    fillAlgorithm: str(m.fillAlgorithm),
  };
  return { result, meta, ladder: importedLadder };
}

// --- font embedding ------------------------------------------------------------

/** Code points named by a CSS `unicode-range` value ("U+0000-00FF, U+0131, U+4??"). */
function parseUnicodeRange(value: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const tok of value.split(',')) {
    const t = tok.trim().replace(/^u\+/i, '');
    if (!t) continue;
    let lo: number, hi: number;
    if (t.includes('?')) { lo = parseInt(t.replace(/\?/g, '0'), 16); hi = parseInt(t.replace(/\?/g, 'F'), 16); }
    else if (t.includes('-')) { const [a, b] = t.split('-'); lo = parseInt(a, 16); hi = parseInt(b, 16); }
    else { lo = hi = parseInt(t, 16); }
    if (Number.isFinite(lo) && Number.isFinite(hi)) out.push([lo, hi]);
  }
  return out;
}

/** base64 of a buffer, built in chunks rather than one character at a time. */
function base64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const CHUNK = 0x8000;
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * The poster font's @font-face rules with their woff2 files inlined as base64.
 * Only the faces whose `unicode-range` covers a character the poster actually
 * sets are kept (a Latin poster drops the Cyrillic and Devanagari subsets), and
 * each file is fetched and encoded once however many rules name it. Returns ''
 * on any failure, in which case the export references the font by name.
 */
async function inlineFontCss(cssPath: string, used: Set<number>): Promise<string> {
  try {
    const css = await (await fetch(cssPath)).text();
    // Font URLs in the CSS are relative to the CSS file itself.
    const cssUrl = new URL(cssPath, document.baseURI);
    const encoded = new Map<string, Promise<string>>();
    const dataUrl = (u: string): Promise<string> => {
      let p = encoded.get(u);
      if (!p) {
        p = fetch(new URL(u, cssUrl)).then((r) => r.arrayBuffer()).then((b) => `data:font/woff2;base64,${base64(b)}`);
        encoded.set(u, p);
      }
      return p;
    };
    const faces: string[] = [];
    for (const [block] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
      const range = /unicode-range\s*:\s*([^;}]+)/i.exec(block);
      if (range) {
        const spans = parseUnicodeRange(range[1]);
        let hit = false;
        for (const cp of used) if (spans.some(([lo, hi]) => cp >= lo && cp <= hi)) { hit = true; break; }
        if (!hit) continue;
      }
      const url = /url\(\s*['"]?([^'")]+\.woff2)['"]?\s*\)/.exec(block);
      if (!url) continue;
      const src = await dataUrl(url[1]);
      faces.push(block.replace(url[0], `url(${src})`));
    }
    return faces.join('\n');
  } catch {
    return ''; // fall back to referencing the font by name
  }
}

/** Every code point set in the poster's text. */
function usedCodePoints(root: Element): Set<number> {
  const used = new Set<number>();
  for (const t of Array.from(root.querySelectorAll('text'))) {
    for (const ch of t.textContent ?? '') used.add(ch.codePointAt(0)!);
  }
  return used;
}

const SVGNS = 'http://www.w3.org/2000/svg';

/** Turn a taxon name into a valid, readable SVG/Illustrator id token. */
function sanitizeId(raw: string): string {
  let s = raw.trim().replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!s) s = 'x';
  if (!/^[A-Za-z]/.test(s)) s = `n-${s}`;
  return s;
}

/** The depth-1 (first-ring clade) ancestor of a node, or null for the hub. */
function cladeOf(n: LayoutNode): LayoutNode | null {
  let cur: LayoutNode | undefined = n;
  while (cur && cur.depth > 1) cur = cur.parent;
  return cur && cur.depth === 1 ? cur : null;
}

/**
 * Regroup the flat cloned SVG (one `.links` layer + one `.nodes` layer of
 * per-node groups) into an Illustrator-friendly tree: element-type top layers
 * (Background / Connectors / Circles / Labels), each with per-order clade
 * subgroups, and stable human-readable `id`s throughout. Illustrator names
 * layers/objects from `id`, so this is what makes the Layers panel navigable.
 *
 * Works on the export clone only, driven by `result`, so the live interactive
 * DOM (dragging, tilt, recolor) is untouched. Node groups carry a pure
 * `translate(x,y)` transform; splitting a node's circle and label into separate
 * layers re-wraps each in a clone of that translate, so geometry is exact.
 */
function restructureForIllustrator(clone: SVGSVGElement, result: LayoutResult): void {
  const used = new Set<string>();
  const uid = (base: string): string => {
    const root = sanitizeId(base);
    let id = root;
    for (let i = 2; used.has(id); i++) id = `${root}-${i}`;
    used.add(id);
    return id;
  };
  const layer = (id: string): SVGGElement => {
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('id', uid(id));
    return g;
  };
  const wrap = (transform: string, id: string): SVGGElement => {
    const g = document.createElementNS(SVGNS, 'g');
    if (transform) g.setAttribute('transform', transform);
    g.setAttribute('id', id);
    return g;
  };

  const bg = clone.querySelector('rect');
  const linkLayer = clone.querySelector('g.links');
  const nodeLayer = clone.querySelector('g.nodes');
  const titleBlock = clone.querySelector('#title-block');
  const decorBack = clone.querySelector('g.decor-back');

  const backgroundG = layer('Background');
  const connectorsG = layer('Connectors');
  // The original stroke-only link layer carried fill="none"; that attribute is
  // lost when paths move into these new groups, so re-declare it here — otherwise
  // each Bezier's interior fills with default black.
  connectorsG.setAttribute('fill', 'none');
  const circlesG = layer('Circles');
  const labelsG = layer('Labels');

  const subGroups = new Map<string, SVGGElement>();
  const sub = (parent: SVGGElement, orderName: string, suffix: string): SVGGElement => {
    const key = `${parent.id}/${orderName}`;
    let g = subGroups.get(key);
    if (!g) {
      g = document.createElementNS(SVGNS, 'g');
      g.setAttribute('id', uid(`${orderName}-${suffix}`));
      parent.appendChild(g);
      subGroups.set(key, g);
    }
    return g;
  };
  const orderName = (n: LayoutNode): string => {
    const o = cladeOf(n);
    return o ? o.node.name : n.depth === 0 ? 'Hub' : 'Other';
  };

  if (bg) {
    bg.setAttribute('id', uid('Background-fill'));
    backgroundG.appendChild(bg);
  }

  // Connectors: matched by data-link-id (as nodes are by data-id below), so the
  // grouping never depends on DOM order. Grouped by the target's order.
  if (linkLayer) {
    const paths = new Map<string, Element>();
    for (const p of Array.from(linkLayer.children)) {
      const id = p.getAttribute('data-link-id');
      if (id) paths.set(id, p);
    }
    result.links.forEach((lk) => {
      const p = paths.get(lk.id);
      if (!p) return;
      p.setAttribute('id', uid(`link-${lk.source.node.name}-${lk.target.node.name}`));
      sub(connectorsG, orderName(lk.target), 'links').appendChild(p);
    });
  }

  // Nodes: split each node group's circle vs. label children into the Circles /
  // Labels layers, re-wrapped in the node's own translate.
  if (nodeLayer) {
    // Matched by data-id, not index: dragging a node raises its group to the end
    // of the layer, so DOM order stops matching result.nodes after the first drag.
    const groups = new Map<string, SVGGElement>();
    for (const g of Array.from(nodeLayer.children) as SVGGElement[]) {
      const id = g.getAttribute('data-id');
      if (id) groups.set(id, g);
    }
    result.nodes.forEach((n) => {
      const g = groups.get(n.id);
      if (!g) return;
      const transform = g.getAttribute('transform') ?? '';
      const oname = orderName(n);
      const circles: Element[] = [];
      const labels: Element[] = [];
      for (const ch of Array.from(g.children)) {
        (ch.tagName.toLowerCase() === 'circle' ? circles : labels).push(ch);
      }
      if (circles.length) {
        const w = wrap(transform, uid(`${n.rank}-${n.node.name}`));
        circles.forEach((c) => w.appendChild(c));
        sub(circlesG, oname, 'circles').appendChild(w);
      }
      if (labels.length) {
        const w = wrap(transform, uid(`${n.rank}-${n.node.name}-label`));
        labels.forEach((c) => w.appendChild(c));
        sub(labelsG, oname, 'labels').appendChild(w);
      }
    });
  }

  linkLayer?.remove();
  nodeLayer?.remove();

  // Stack bottom→top: background, connectors, circles, labels, then the title
  // block on top. Any leftover children (e.g. a crop frame overlay) stay put.
  if (titleBlock) titleBlock.remove();
  clone.prepend(backgroundG, connectorsG, circlesG, labelsG);
  // prepend() would have jumped the back-decor layer over the labels it is meant
  // to sit under, so put it back between the background and the connectors. The
  // front layer needs nothing: leftover children keep their render order, and it
  // was appended above the nodes but below the texture effects.
  if (decorBack) clone.insertBefore(decorBack, connectorsG);
  if (titleBlock) clone.appendChild(titleBlock);
}

/**
 * Four L-shaped corner crop marks showing where the knife falls. Where the arms
 * go is computed in src/print-svg; this turns the segments it returns
 * into the <line> elements Illustrator wants to see.
 */
function buildCropMarks(trim: Box, uPerIn: number, gapIn: number): SVGGElement {
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('id', 'Crop-marks');
  g.setAttribute('stroke', '#000');
  g.setAttribute('stroke-width', String(cropMarkStrokeWidth(uPerIn)));
  g.setAttribute('shape-rendering', 'crispEdges');
  for (const seg of cropMarkSegments(trim, uPerIn, gapIn)) {
    const ln = document.createElementNS(SVGNS, 'line');
    ln.setAttribute('x1', round(seg.x1).toString());
    ln.setAttribute('y1', round(seg.y1).toString());
    ln.setAttribute('x2', round(seg.x2).toString());
    ln.setAttribute('y2', round(seg.y2).toString());
    g.appendChild(ln);
  }
  return g;
}

/** Stretch the background rect to cover a box (in user units). */
function coverBackground(clone: SVGSVGElement, box: Box): void {
  const bg = clone.querySelector<SVGRectElement>('#Background-fill') ?? clone.querySelector('rect');
  if (!bg) return;
  bg.setAttribute('x', round(box.x).toString());
  bg.setAttribute('y', round(box.y).toString());
  bg.setAttribute('width', round(box.w).toString());
  bg.setAttribute('height', round(box.h).toString());
}

/**
 * Illustrator (and many other tools) ignore SVG `paint-order`, so a label's
 * background-colored halo stroke — meant to paint UNDER its fill to knock out
 * connectors behind the text — instead paints OVER the glyphs and hides them.
 * Split every haloed <text> into two stacked copies that read correctly anywhere:
 * a stroke-only underlay (the halo) followed by a fill-only copy (the text).
 */
function flattenHalos(clone: SVGSVGElement): void {
  clone.querySelectorAll<SVGTextElement>('text[paint-order="stroke"]').forEach((el) => {
    const under = el.cloneNode(true) as SVGTextElement;
    under.setAttribute('fill', 'none');           // underlay = the fat halo stroke only
    under.removeAttribute('paint-order');
    // The underlay paints in the background color, not ink: it is the knockout
    // behind the type, so it must not inherit the K-only marking from the run it
    // was cloned from (which would both double the count and put paper on the
    // black plate).
    under.removeAttribute('data-ink');
    el.parentNode?.insertBefore(under, el);
    // Foreground copy: just the fill, no stroke.
    el.removeAttribute('stroke');
    el.removeAttribute('stroke-width');
    el.removeAttribute('stroke-linejoin');
    el.removeAttribute('paint-order');
  });
}

/** Slant angle used to fake italics geometrically (degrees). ~12° reads as a
 *  gentle handwriting italic without over-shearing the condensed Caveat glyphs. */
const ITALIC_SKEW_DEG = 12;

/**
 * Caveat ships only upright faces, so italic scientific names rely on the
 * renderer synthesizing the slant. On screen that works, but renderers that
 * resolve "Caveat" to an installed system font (ignoring our embedded @font-face)
 * find no italic face and fall back to the generic `cursive` — the labels come in
 * as e.g. "Cursive Serif". Fix it geometrically: drop `font-style: italic` (so the
 * text always matches the upright Caveat face every renderer handles) and shear the
 * glyphs about their own baseline with a skewX, preserving the italic look for any
 * renderer. Run AFTER {@link flattenHalos} so both the halo underlay and fill copy
 * of a label get the same slant. The skew is the last item in the transform list,
 * i.e. applied in the text's local frame BEFORE any orientLabel rotate/scale.
 */
function slantItalics(clone: SVGSVGElement): void {
  clone.querySelectorAll<SVGTextElement>('text[font-style="italic"]').forEach((t) => {
    t.removeAttribute('font-style');
    const b = Number(t.getAttribute('y') ?? '0'); // baseline row → skew pivot
    const skew = `translate(0 ${round(b)}) skewX(-${ITALIC_SKEW_DEG}) translate(0 ${round(-b)})`;
    const existing = t.getAttribute('transform');
    t.setAttribute('transform', existing ? `${existing} ${skew}` : skew);
  });
}

const FRAME_CLIP_ID = 'frame-clip';

/** Move every artwork layer (all but the Background group) into a group clipped to
 *  `rect` (user units), so anything spilling past the frame is masked off. The
 *  background is left out so it can still fill letterbox/bleed under print sizing.
 *  Returns the new clipped group. */
function clipArtwork(clone: SVGSVGElement, rect: Box): SVGGElement {
  let defs = clone.querySelector('defs');
  if (!defs) { defs = document.createElementNS(SVGNS, 'defs'); clone.insertBefore(defs, clone.firstChild); }
  const cp = document.createElementNS(SVGNS, 'clipPath');
  cp.setAttribute('id', FRAME_CLIP_ID);
  cp.setAttribute('clipPathUnits', 'userSpaceOnUse');
  const r = document.createElementNS(SVGNS, 'rect');
  r.setAttribute('x', round(rect.x).toString());
  r.setAttribute('y', round(rect.y).toString());
  r.setAttribute('width', round(rect.w).toString());
  r.setAttribute('height', round(rect.h).toString());
  cp.appendChild(r);
  defs.appendChild(cp);

  const clipG = document.createElementNS(SVGNS, 'g');
  clipG.setAttribute('id', 'Artwork');
  clipG.setAttribute('clip-path', `url(#${FRAME_CLIP_ID})`);
  const bgGroup = clone.querySelector('#Background');
  for (const el of [...clone.children]) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'style' || tag === 'defs' || el === bgGroup) continue;
    clipG.appendChild(el);
  }
  clone.appendChild(clipG);
  return clipG;
}

/**
 * Attributes that only drive the interactive editor: the `data-*` hooks (cached
 * centerlines, label pivots, ids for hit-testing), the `class` names the app's
 * CSS and queries use, `pointer-events`, and the grab cursor. `data-ink` stays —
 * it is the K-only instruction the file header refers to.
 */
function stripEditorAttributes(clone: SVGSVGElement): void {
  for (const el of Array.from(clone.querySelectorAll<SVGElement>('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const n = attr.name;
      if ((n.startsWith('data-') && n !== 'data-ink') || n === 'class' || n === 'pointer-events') {
        el.removeAttribute(n);
      }
    }
    if (el.hasAttribute('style')) {
      el.style.removeProperty('cursor');
      if (!el.style.length) el.removeAttribute('style');
    }
  }
}

/** Wrap everything but <style>/<defs> in a group translated by (-x, -y), so the
 *  document can use a viewBox at origin 0,0 — the one Illustrator maps onto the
 *  artboard cleanly. A clip rect stays in the original coordinates, since the
 *  ancestor transform moves clip and content together. Returns the group. */
function shiftToOrigin(clone: SVGSVGElement, x: number, y: number): SVGGElement {
  const shift = document.createElementNS(SVGNS, 'g');
  shift.setAttribute('transform', `translate(${round(-x)} ${round(-y)})`);
  for (const el of [...clone.children]) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'style' || tag === 'defs') continue;
    shift.appendChild(el);
  }
  clone.appendChild(shift);
  return shift;
}

/** Screen/vector sizing with a clean crop. The background covers the crop, the
 *  artwork is clipped to it, and everything is translated so the crop's top-left
 *  is the origin — Illustrator maps `viewBox`→artboard cleanly at origin 0,0, so
 *  the artboard and background line up exactly with the visible poster. Pixel
 *  width/height = crop × scale (vector stays crisp; scale only sets import size). */
function applyScaled(clone: SVGSVGElement, crop: Box, scale: number): void {
  coverBackground(clone, crop);
  clipArtwork(clone, crop);        // clip rect in original poster coords
  shiftToOrigin(clone, crop.x, crop.y);

  clone.setAttribute('viewBox', `0 0 ${round(crop.w)} ${round(crop.h)}`);
  clone.setAttribute('width', round(crop.w * scale).toString());
  clone.setAttribute('height', round(crop.h * scale).toString());
}

/**
 * Apply physical trim size, bleed and crop marks. The document runs to trim +
 * bleed, plus a blank slug when crop marks are on so the marks are fully inside
 * the file instead of being cut off by the viewBox.
 *
 * The artwork is clipped to the crop in `contain` (it letterboxes inside the trim
 * and the background fills the bars) or to the bleed box in `cover` (it fills
 * trim + bleed and the overhang is trimmed away). Either way the background is
 * stretched over trim + bleed, so no unprinted gap can appear at the knife.
 */
function applyPrint(clone: SVGSVGElement, crop: Box, print: PrintOptions): PrintGeometry {
  const geo = printGeometry(crop, print);
  const { trim, bleed, doc, clip, uPerIn } = geo;

  clipArtwork(clone, clip);

  // Ink runs to the bleed edge and no further; the slug stays bare so the crop
  // marks read against it the way a printer expects.
  coverBackground(clone, bleed);

  // Same origin treatment as the screen export: the document box starts at 0,0.
  const shift = shiftToOrigin(clone, doc.x, doc.y);
  if (print.cropMarks) {
    shift.appendChild(buildCropMarks(trim, uPerIn, cropMarkGapIn(print.bleedIn)));
  }

  clone.setAttribute('viewBox', `0 0 ${round(doc.w)} ${round(doc.h)}`);
  clone.setAttribute('width', `${round(geo.docWIn, 4)}in`);
  clone.setAttribute('height', `${round(geo.docHIn, 4)}in`);

  // Leave the physical intent in the file itself — whoever opens it next can read
  // the trim and bleed without having to measure the artboard.
  clone.setAttribute('data-trim-size', `${round(geo.trimWIn, 3)}x${round(geo.trimHIn, 3)}in`);
  clone.setAttribute('data-bleed', `${round(Math.max(0, print.bleedIn), 4)}in`);
  clone.setAttribute('data-fit', geo.fit);
  return geo;
}

/**
 * The poster-specific half of the print header.
 *
 * SVG has no CMYK, so K-only cannot be a value in the file — it has to be an
 * instruction sitting next to it. Spelled out for whoever opens this, because a
 * default RGB to CMYK conversion will happily re-separate these runs as
 * four-color black and hand back the misregistration the setting was chosen to
 * avoid. The trim/bleed/document lines above it come from src/print-svg.
 */
function kOnlyNote(k: { count: number; hexes: string[] }): string[] {
  if (!k.count) return [];
  return [
    `Black text: ${k.count} text runs are marked data-ink="k" (fill ${k.hexes.join(', ')}).`,
    '            They are neutral by construction and MUST print 100% K — black',
    '            plate only, no C/M/Y. In Illustrator, after converting the',
    '            document to CMYK: select one, Select > Same > Fill Color, then',
    '            apply a K-only black swatch. Colored labels are deliberately',
    '            not marked and keep their four-ink build.',
  ];
}

export async function exportSvg(svg: SVGSVGElement, opts: ExportSvgOptions): Promise<void> {
  const { result, fontCssPath = 'fonts/caveat.css', frame = null, scale = 1, print = null, filename = 'taxonomy-poster.svg' } = opts;
  const clone = svg.cloneNode(true) as SVGSVGElement;

  // Crop region: the frame's interior when one is set, else the full poster
  // canvas (ignoring the current zoom/pan viewBox).
  const full = parseViewBox(svg.dataset.fullVb) ?? { x: 0, y: 0, w: result.width, h: result.height };
  const crop: Box = frame ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h } : full;

  // Strip overlays that are guides only: curve-edit hit paths/handles, and the
  // whole crop-frame group (dashed border, ratio label, resize handles, grid).
  clone.querySelectorAll('.edit-only, .frame').forEach((e) => e.remove());
  // Leftovers from the interactive stage that mean nothing in a print file (the
  // pan cursor, the pre-zoom viewBox cached for export).
  clone.removeAttribute('style');
  clone.removeAttribute('data-full-vb');

  restructureForIllustrator(clone, result);
  // Split label halos into stroke-under + fill-over so text stays visible in
  // renderers (Illustrator) that ignore SVG paint-order.
  flattenHalos(clone);
  // Replace font-style:italic with a geometric slant so scientific names keep the
  // Caveat face in renderers that won't synthesize italics from an upright font.
  slantItalics(clone);
  stripEditorAttributes(clone);
  // applyPrint does its own clipping (to the bleed box in `cover`), so the clip
  // rect isn't known until the physical geometry is resolved.
  const geo = print ? applyPrint(clone, crop, print) : null;
  if (!geo) applyScaled(clone, crop, Math.max(0.01, scale));

  // System fonts have no self-hosted CSS to embed; export references them by name.
  const fontCss = fontCssPath ? await inlineFontCss(fontCssPath, usedCodePoints(clone)) : '';
  if (fontCss) {
    const style = document.createElementNS(SVGNS, 'style');
    style.textContent = fontCss;
    clone.insertBefore(style, clone.firstChild);
  }

  const xml = new XMLSerializer().serializeToString(clone);
  const doc = `<?xml version="1.0" encoding="UTF-8"?>\n${printHeaderComment(geo, print, kOnlyNote(kOnlyRuns(clone)))}${xml}`;
  const blob = new Blob([doc], { type: 'image/svg+xml;charset=utf-8' });
  downloadBlob(blob, filename);
}
