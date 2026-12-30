// Shared geometry primitives for every fill (`fill.ts`, `compact.ts`, `perimeter.ts`,
// `drawn.ts`) and Drawn's last pass (`untangle.ts`). These are stateless helpers: box
// measurement, the radial-frame boundary, leaf reading angle, the oriented-bounding-box
// (OBB) machinery used for label collision, and a uniform grid that finds which boxes
// can touch without testing every pair. The OBB helpers are generalized off small
// structural interfaces (`Boxed`, `Obb`) so any algorithm's particle struct can satisfy
// them without inheriting a shared base type.

import { clamp } from '../util/math';
import type { LayoutNode } from '../types';

export const TWO_PI = Math.PI * 2;
export const EPS = 1e-6;

export interface Box { minX: number; minY: number; maxX: number; maxY: number; }

/** A local, unrotated box plus a tilt — enough to compute a world AABB / OBB. */
export interface Boxed { box: Box; tilt: number; }

/** An oriented bounding box: center, primary axis (unit), and half-extents. */
export interface Obb {
  ocx: number; ocy: number;   // OBB center (world)
  ux: number; uy: number;     // primary axis (unit) = label tilt direction
  hx: number; hy: number;     // half-extents along the two axes
}

/** Anything that carries both its world AABB (`wb`, the broad phase) and its OBB. */
export type Collider = Obb & { wb: Box };

/** Re-exported so the layout modules take every geometry helper from one place. */
export { clamp };

export function median(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

/** Distance from frame center to the rectangle edge along angle `a`. */
export function boundaryDist(a: number, halfW: number, halfH: number): number {
  const dx = Math.max(Math.abs(Math.cos(a)), EPS);
  const dy = Math.max(Math.abs(Math.sin(a)), EPS);
  return Math.min(halfW / dx, halfH / dy);
}

/** Reading angle for a leaf label: align to the spoke, flipped to stay upright. */
export function readingAngle(a: number, maxTilt: number): number {
  let r = ((a + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI; // → [-π, π)
  if (r > Math.PI / 2) r -= Math.PI;
  else if (r <= -Math.PI / 2) r += Math.PI;
  return Math.max(-maxTilt, Math.min(maxTilt, r));
}

/** AABB of the local box rotated by `tilt`, translated to world center (cx, cy). */
export function worldBox(p: Boxed, cx: number, cy: number): Box {
  const { minX, minY, maxX, maxY } = p.box;
  if (Math.abs(p.tilt) < EPS) {
    return { minX: cx + minX, minY: cy + minY, maxX: cx + maxX, maxY: cy + maxY };
  }
  const c = Math.cos(p.tilt), s = Math.sin(p.tilt);
  // The four corners, rotated; min/max of them is the rotated box's AABB.
  const x0 = minX * c, x1 = maxX * c, y0s = minY * s, y1s = maxY * s;
  const x0s = minX * s, x1s = maxX * s, y0 = minY * c, y1 = maxY * c;
  const ax = x0 - y0s, bx = x0 - y1s, cx2 = x1 - y0s, dx = x1 - y1s;
  const ay = x0s + y0, by = x0s + y1, cy2 = x1s + y0, dy = x1s + y1;
  return {
    minX: cx + Math.min(ax, bx, cx2, dx), minY: cy + Math.min(ay, by, cy2, dy),
    maxX: cx + Math.max(ax, bx, cx2, dx), maxY: cy + Math.max(ay, by, cy2, dy),
  };
}

/** The node's own box, rotated by its tilt, as offsets from its anchor. This is
 *  what has to be RESERVED inside the frame: clamping the anchor alone lets a
 *  label hang over the edge by most of its own length. */
export function boxExtents(p: Boxed): Box {
  return worldBox(p, 0, 0);
}

/** `b` grown by `pad` on every side. */
export function padBox(b: Box, pad: number): Box {
  return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

/** Whether two AABBs overlap with positive area (touching edges do not count). */
export function boxesOverlap(a: Box, b: Box): boolean {
  return Math.min(a.maxX, b.maxX) > Math.max(a.minX, b.minX)
    && Math.min(a.maxY, b.maxY) > Math.max(a.minY, b.minY);
}

/** How far `b` has to move, per axis, to get back inside `rect` (0 when it is in). */
export function containPush(b: Box, rect: Box): { px: number; py: number } {
  let px = 0, py = 0;
  if (b.minX < rect.minX) px += rect.minX - b.minX;
  if (b.maxX > rect.maxX) px -= b.maxX - rect.maxX;
  if (b.minY < rect.minY) py += rect.minY - b.minY;
  if (b.maxY > rect.maxY) py -= b.maxY - rect.maxY;
  return { px, py };
}

/** Where a ray `o + t·d` leaves the interval [lo, hi]. Infinity when the interval
 *  cannot constrain the ray (empty, or parallel and already inside). */
function slabExit(o: number, d: number, lo: number, hi: number): number {
  if (hi < lo) return Infinity;                    // empty — see boxReach
  if (Math.abs(d) < EPS) return o < lo || o > hi ? 0 : Infinity;
  return Math.max((lo - o) / d, (hi - o) / d);
}

/**
 * Farthest a node with extents `ext` can sit from (cx, cy) along `angle` while
 * its whole box stays inside `rect` — the label-aware counterpart of
 * {@link boundaryDist}, which only ever placed the anchor on the edge.
 *
 * The anchor is confined to `rect` inset by the box's own overhang on each side
 * (an axis-aligned rectangle), and this ray-casts that inset rect. An axis whose
 * inset interval is empty — a label longer than the frame itself — is left
 * unconstrained: nothing can hold that label, and collapsing the node onto the
 * hub would be worse than the overhang.
 */
export function boxReach(angle: number, ext: Box, rect: Box, cx: number, cy: number): number {
  const t = Math.min(
    slabExit(cx, Math.cos(angle), rect.minX - ext.minX, rect.maxX - ext.maxX),
    slabExit(cy, Math.sin(angle), rect.minY - ext.minY, rect.maxY - ext.maxY),
  );
  return t === Infinity ? Infinity : Math.max(0, t);
}

/** Clamp an anchor position so the whole of `ext` stays inside `rect`. An axis
 *  that cannot hold the box is left alone (see {@link boxReach}). */
export function clampAnchor(x: number, y: number, ext: Box, rect: Box): { x: number; y: number } {
  const loX = rect.minX - ext.minX, hiX = rect.maxX - ext.maxX;
  const loY = rect.minY - ext.minY, hiY = rect.maxY - ext.maxY;
  return {
    x: hiX < loX ? x : clamp(x, loX, hiX),
    y: hiY < loY ? y : clamp(y, loY, hiY),
  };
}

/** Compute the oriented box (OBB) of a node's label/circle into `out`. */
export function computeObb(p: Boxed, cx: number, cy: number, out: Obb): void {
  const { minX, minY, maxX, maxY } = p.box;
  const lcx = (minX + maxX) / 2, lcy = (minY + maxY) / 2; // local box center (offset from node)
  const c = Math.cos(p.tilt), s = Math.sin(p.tilt);
  out.ocx = cx + (lcx * c - lcy * s);
  out.ocy = cy + (lcx * s + lcy * c);
  out.ux = c; out.uy = s;               // primary axis; secondary is (-s, c)
  out.hx = (maxX - minX) / 2;
  out.hy = (maxY - minY) / 2;
}

/** Separating-axis overlap of two OBBs. Returns the minimum push on A (away from B), or null. */
export function obbOverlap(A: Obb, B: Obb): { px: number; py: number; pen: number } | null {
  const dx = B.ocx - A.ocx, dy = B.ocy - A.ocy;
  let minOverlap = Infinity, mx = 0, my = 0;
  // The four candidate axes: A's two, then B's two. Unrolled so the hot pair loops
  // allocate nothing for a miss.
  for (let k = 0; k < 4; k++) {
    const Lx = k === 0 ? A.ux : k === 1 ? -A.uy : k === 2 ? B.ux : -B.uy;
    const Ly = k === 0 ? A.uy : k === 1 ? A.ux : k === 2 ? B.uy : B.ux;
    const rA = A.hx * Math.abs(A.ux * Lx + A.uy * Ly) + A.hy * Math.abs(-A.uy * Lx + A.ux * Ly);
    const rB = B.hx * Math.abs(B.ux * Lx + B.uy * Ly) + B.hy * Math.abs(-B.uy * Lx + B.ux * Ly);
    const dist = dx * Lx + dy * Ly;
    const overlap = rA + rB - Math.abs(dist);
    if (overlap <= 0) return null;             // separating axis found
    if (overlap < minOverlap) {
      minOverlap = overlap;
      const sign = dist >= 0 ? -1 : 1;         // push A away from B
      mx = Lx * sign; my = Ly * sign;
    }
  }
  return { px: mx * minOverlap, py: my * minOverlap, pen: minOverlap };
}

// ---------------------------------------------------------------------------------
// Broad phase: a uniform grid of boxes.

/** A box covering more cells than this is kept aside and offered to every query. */
const GRID_MAX_CELLS = 256;

/** Grid cell key. Distinct for every cell a poster can reach (|index| < 2^25). */
const cellKey = (gx: number, gy: number): number => gx * 67108864 + gy;

/**
 * Indices of boxes bucketed by the grid cells they cover, so a query only visits
 * boxes that can touch it. Queries return ascending, de-duplicated indices: callers
 * that sum forces walk candidates in the same order a plain `for` over every box
 * would, so the grid changes how fast a layout is found, never what it is.
 */
export class BoxGrid {
  private cells = new Map<number, number[]>();
  private big: number[] = [];
  private stamp = new Int32Array(0);
  private tick = 0;
  constructor(private readonly cell: number) {}

  clear(): void { this.cells.clear(); this.big.length = 0; }

  insert(i: number, b: Box): void {
    const s = this.cell;
    const x0 = Math.floor(b.minX / s), x1 = Math.floor(b.maxX / s);
    const y0 = Math.floor(b.minY / s), y1 = Math.floor(b.maxY / s);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > GRID_MAX_CELLS) { this.big.push(i); return; }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const k = cellKey(gx, gy);
        const list = this.cells.get(k);
        if (list) list.push(i); else this.cells.set(k, [i]);
      }
    }
  }

  /** Take `i` out again; `b` must be the box it was inserted with. */
  remove(i: number, b: Box): void {
    const s = this.cell;
    const x0 = Math.floor(b.minX / s), x1 = Math.floor(b.maxX / s);
    const y0 = Math.floor(b.minY / s), y1 = Math.floor(b.maxY / s);
    const drop = (list: number[] | undefined): void => {
      const at = list ? list.indexOf(i) : -1;
      if (at >= 0) list!.splice(at, 1);
    };
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > GRID_MAX_CELLS) { drop(this.big); return; }
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) drop(this.cells.get(cellKey(gx, gy)));
  }

  /** Indices of every box sharing a cell with `b` (a superset of those that touch it),
   *  each once, ascending unless `sorted` is false. Reuses `out`. */
  query(b: Box, out: number[] = [], sorted = true): number[] {
    out.length = 0;
    const tick = ++this.tick;
    const take = (list: number[]): void => {
      let stamp = this.stamp;
      for (let k = 0; k < list.length; k++) {
        const i = list[k];
        if (i >= stamp.length) {
          const grown = new Int32Array(Math.max(i + 1, stamp.length * 2, 64));
          grown.set(stamp);
          this.stamp = stamp = grown;
        }
        if (stamp[i] !== tick) { stamp[i] = tick; out.push(i); }
      }
    };
    take(this.big);
    const s = this.cell;
    const x0 = Math.floor(b.minX / s), x1 = Math.floor(b.maxX / s);
    const y0 = Math.floor(b.minY / s), y1 = Math.floor(b.maxY / s);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > GRID_MAX_CELLS) {
      // A huge query box: scanning every occupied cell is cheaper than its cells.
      for (const list of this.cells.values()) take(list);
    } else {
      for (let gx = x0; gx <= x1; gx++) {
        for (let gy = y0; gy <= y1; gy++) {
          const list = this.cells.get(cellKey(gx, gy));
          if (list) take(list);
        }
      }
    }
    return sorted ? out.sort((p, q) => p - q) : out;
  }
}

/** Grid cell size for a set of boxes: their median extent, at least 20. */
export function gridCellFor(boxes: Box[]): number {
  return Math.max(20, median(boxes.map((b) => Math.max(b.maxX - b.minX, b.maxY - b.minY))));
}

/** A grid holding `items[i].wb` under index i. */
export function gridOf(items: { wb: Box }[], cell = gridCellFor(items.map((p) => p.wb))): BoxGrid {
  const g = new BoxGrid(cell);
  items.forEach((p, i) => g.insert(i, p.wb));
  return g;
}

/**
 * Every overlapping pair among `parts`, found through a grid broad phase and an OBB
 * narrow phase. Pairs come out in the order Classic and Compact have always summed
 * their forces in — cell by cell in the order cells were first filled, each pair at
 * the first cell the two share — so a caller that accumulates forces in `onHit` gets
 * bit-identical results to that original loop.
 */
export function forEachOverlap(
  parts: Collider[],
  onHit: (A: number, B: number, hit: { px: number; py: number; pen: number }) => void,
): void {
  const cell = gridCellFor(parts.map((p) => p.wb));
  const grid = new Map<number, number[]>();
  for (let i = 0; i < parts.length; i++) {
    const b = parts[i].wb;
    for (let gx = Math.floor(b.minX / cell); gx <= Math.floor(b.maxX / cell); gx++)
      for (let gy = Math.floor(b.minY / cell); gy <= Math.floor(b.maxY / cell); gy++) {
        const k = cellKey(gx, gy);
        const arr = grid.get(k); if (arr) arr.push(i); else grid.set(k, [i]);
      }
  }
  const seen = new Set<number>();
  for (const arr of grid.values()) {
    for (let ai = 0; ai < arr.length; ai++) for (let bi = ai + 1; bi < arr.length; bi++) {
      const i = arr[ai], j = arr[bi];
      const key = i < j ? i * parts.length + j : j * parts.length + i;
      if (seen.has(key)) continue; seen.add(key);
      const A = parts[i], B = parts[j];
      if (!boxesOverlap(A.wb, B.wb)) continue;
      const hit = obbOverlap(A, B);
      if (hit) onHit(i, j, hit);
    }
  }
}

/** Number of pairs among `parts` whose OBBs overlap by more than `tol`. */
export function countObbOverlaps(parts: Collider[], tol: number): number {
  if (parts.length < 2) return 0;
  const grid = gridOf(parts);
  const near: number[] = [];
  let count = 0;
  for (let i = 0; i < parts.length; i++) {
    for (const j of grid.query(parts[i].wb, near)) {
      if (j <= i || !boxesOverlap(parts[i].wb, parts[j].wb)) continue;
      const hit = obbOverlap(parts[i], parts[j]);
      if (hit && hit.pen > tol) count++;
    }
  }
  return count;
}

// ---------------------------------------------------------------------------------
// Measuring labels.

/** Font size the fallback estimate assumes for a label (svg.ts sets 14–15). */
const FALLBACK_FONT = 15;
/** Average glyph advance as a fraction of the font size. */
const FALLBACK_ADVANCE = 0.5;
/** Half the line box as a fraction of the font size. */
const FALLBACK_HALF_LINE = 0.6;
/** Gap between a node's circle and the start of its label (svg.ts, `n.r + 7`). */
const LABEL_GAP = 7;
/** How far a circle-less leaf's label starts from the node (svg.ts). */
const NO_CIRCLE_OFFSET = 4;

/**
 * The angle a node's label baseline is drawn at, snapped to `bucketDeg` and turned
 * half round when the label is flipped; null when the node has no tilt (a centred
 * label has no direction). This is how `render/svg.ts` orients a label.
 */
export function labelBaselineAngle(n: LayoutNode, bucketDeg: number): number | null {
  if (n.tilt === undefined) return null;
  const raw = (n.tilt * 180) / Math.PI + (n.flipped ? 180 : 0);
  const deg = Math.round(raw / bucketDeg) * bucketDeg;
  return (deg * Math.PI) / 180;
}

/**
 * Distance along the spoke from a leaf node to the pivot its label is drawn from:
 * right at the node when leaf circles are hidden, otherwise just past the circle.
 * This is the rule `render/svg.ts` applies when it places a leaf label.
 */
export function leafLabelOffset(n: LayoutNode, hideLeafCircles: boolean): number {
  return hideLeafCircles ? NO_CIRCLE_OFFSET : n.r + LABEL_GAP;
}

/** Longest line of a node's label as drawn (not its padded box), or `fallback`. */
export function labelTextLength(g: SVGGElement | undefined, fallback: number): number {
  const texts = g ? [...g.querySelectorAll('text')] : [];
  const lens = texts.map((t) => { try { return t.getComputedTextLength(); } catch { return 0; } });
  const longest = lens.length ? Math.max(...lens) : 0;
  return longest > 0 ? longest : fallback;
}

/**
 * Union of a node group's children with any label ROTATION stripped — the box
 * the node would have at tilt 0.
 *
 * `getBBox()` on the group folds in each label's own rotate transform, so a
 * poster that has already been filled once would be measured with that fill's
 * tilt baked in and the caller would then apply the new tilt on top of it —
 * doubling the rotation and invalidating the space it reserves. Children
 * are therefore unioned individually (an element's own transform is excluded
 * from its `getBBox`), putting back only the other half of what `orientLabel`
 * applies: the per-node label scale, about the pivot in `data-ax`/`data-ay`.
 */
function untiltedBox(g: SVGGElement, n: LayoutNode): Box | null {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const child of Array.from(g.children) as SVGGraphicsElement[]) {
    const b = child.getBBox();
    if (!b.width && !b.height) continue;
    // Only oriented labels carry a pivot, and only they are scaled.
    const pivoted = child.dataset.ax !== undefined;
    const s = pivoted ? n.fontScale ?? 1 : 1;
    const ax = pivoted ? Number(child.dataset.ax) : 0;
    const ay = pivoted ? Number(child.dataset.ay ?? '0') : 0;
    minX = Math.min(minX, ax + (b.x - ax) * s);
    minY = Math.min(minY, ay + (b.y - ay) * s);
    maxX = Math.max(maxX, ax + (b.x + b.width - ax) * s);
    maxY = Math.max(maxY, ay + (b.y + b.height - ay) * s);
  }
  return minX === Infinity ? null : { minX, minY, maxX, maxY };
}

export function measureBox(g: SVGGElement | undefined, n: LayoutNode): Box {
  if (g) {
    try {
      const box = untiltedBox(g, n);
      if (box) return box;
    } catch { /* getBBox can throw when detached; fall through */ }
  }
  // Fallback: circle plus a rough outward label extent.
  const label = n.node.common ?? n.node.name;
  const est = label.length * FALLBACK_FONT * FALLBACK_ADVANCE;
  const half = FALLBACK_FONT * FALLBACK_HALF_LINE;
  const outX = n.r + LABEL_GAP + est;
  return n.labelSide === 'right'
    ? { minX: -n.r, minY: -half, maxX: outX, maxY: half }
    : { minX: -outX, minY: -half, maxX: n.r, maxY: half };
}
