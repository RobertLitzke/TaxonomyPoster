// The last pass of the Perimeter and Drawn fills: a local search that nudges what is free to move
// until the connectors stop crossing each other and stop running through labels. The
// construction before it gets the tree order and the spacing right but only knows the
// curves roughly; here every candidate is judged on the curves as they would be drawn.
//
// A candidate move shifts a group of nodes rigidly by a whole number of grid cells.
// Only the connectors it can affect are reshaped and rescored, and they are scored
// only against the connectors and labels near them (both are kept in grids), which
// is what makes it quick enough to try thousands of them.

import type { LayoutLink, LayoutNode, LayoutResult } from '../types';
import { type Shaper, RETREAT_SLACK, cubicAt, makeShaper, retreat } from './curves';
import { type Box, type Boxed, type Obb, BoxGrid, boxesOverlap, computeObb, gridCellFor, obbOverlap, worldBox } from './geometry';

export interface UntangleInput {
  /** Each label's local box and tilt. Nodes without one have no label to consider. */
  labels: Map<LayoutNode, Boxed>;
  /** Sets of nodes that move together. */
  groups: LayoutNode[][];
  /** Labels stay inside this. */
  bounds: Box;
  /** Labels stay out of these. */
  keepOut: Box[];
  /** Moves are whole multiples of this. */
  step: number;
  /** Also keep siblings' connectors apart once they have left their shared stem, and each
   *  connector flowing outward and turning no more than it has to, near where it started. */
  graceful?: boolean;
  /** Passes over the groups; the default is enough for it to settle. */
  sweeps?: number;
}

const WEIGHT_CROSSING = 10;
const WEIGHT_THROUGH_LEAF = 8;
const WEIGHT_THROUGH_INNER = 1.5;
/** The same for a `graceful` fill, where an inner label has somewhere else to go. */
const WEIGHT_THROUGH_INNER_GRACEFUL = 4;
const WEIGHT_OVERLAP = 24;
/** What a line behind a group's label counts for in the final tally: it is drawn under
 *  the label's halo, so many of them are still better than one crossing. */
const TALLY_THROUGH_INNER = 0.25;
const WEIGHT_INWARD = 5;
/** Off the sheet, on the hub or in the title block: never worth it. */
const WEIGHT_OUT = 1000;
/** Per unit moved: a clean layout stays as it was built. */
const WEIGHT_DRIFT = 0.002;

/** Per radian a connector turns in all, beyond what an easy S-curve needs: more for one
 *  to a leaf, which has to fan out and then line up with its row. */
const WEIGHT_BEND = 2.5;
const EASY_BEND = Math.PI / 3;
const EASY_BEND_LEAF = Math.PI / 1.8;
/** For a connector that doubles back towards the hub, and per unit it does. */
const WEIGHT_RETREAT = 6;
const WEIGHT_RETREAT_UNIT = 0.3;
/** What keeps straightening connectors from undoing the seats: per unit a node has moved
 *  from its own, and for an inner node brought within `CROWDED` of its parent. */
const WEIGHT_ASTRAY = 0.012;
const WEIGHT_CROWDED = 12;
const CROWDED = 110;

/** A `graceful` group costing no more than this is left alone: a little bend, no more. */
const SLIGHT = 1.5;

const SWEEPS = 6;
/** Offsets tried along the spoke and across it, in grid cells. */
const REACH = [1, 2, 4, 8];
/** Points per connector when scoring it. */
const SAMPLES = 12;
/** Siblings share their stem for about this many of those. */
const STEM_SAMPLES = 3;
/** Overlap allowed between label boxes: they are the font's line box, taller than the ink. */
const BOX_TOLERANCE = 3;

interface Wire {
  lk: LayoutLink;
  pts: Float64Array;
  minX: number; minY: number; maxX: number; maxY: number;
  /** Total angle it turns through, in radians. */
  bend: number;
  /** How far it doubles back towards the hub. */
  retreat: number;
  /** Where the wire is filed in the grid (null: not filed, it has no extent). */
  filed: Box | null;
}

interface Label extends Obb {
  n: LayoutNode;
  leaf: boolean;
  src: Boxed;
  wb: Box;
  filed: Box | null;
}

/** Smallest grid cell for wires and labels: connectors are long, and a cell much
 *  smaller than a label would file each one many times over. */
const MIN_CELL = 48;

const at = { x: 0, y: 0 };

function sample(w: Wire, shaper: Shaper, hub: LayoutNode): void {
  const k = shaper.controls(w.lk);
  const p = w.pts;
  if (!k) { p.fill(0); w.minX = w.minY = Infinity; w.maxX = w.maxY = -Infinity; w.bend = w.retreat = 0; return; }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i <= SAMPLES; i++) {
    cubicAt(k, i / SAMPLES, at);
    const { x, y } = at;
    p[i * 2] = x; p[i * 2 + 1] = y;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  w.minX = minX; w.minY = minY; w.maxX = maxX; w.maxY = maxY;
  w.retreat = retreat(k, hub, SAMPLES);
  w.bend = 0;
  for (let i = 1; i < SAMPLES; i++) {
    const ax = p[i * 2] - p[i * 2 - 2], ay = p[i * 2 + 1] - p[i * 2 - 1];
    const bx = p[i * 2 + 2] - p[i * 2], by = p[i * 2 + 3] - p[i * 2 + 1];
    w.bend += Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  }
}

function wiresCross(a: Wire, b: Wire, from = 0): boolean {
  if (a.maxX < b.minX || b.maxX < a.minX || a.maxY < b.minY || b.maxY < a.minY) return false;
  const p = a.pts, q = b.pts;
  for (let i = from; i < SAMPLES; i++) {
    const ax = p[i * 2], ay = p[i * 2 + 1], bx = p[i * 2 + 2], by = p[i * 2 + 3];
    if (Math.max(ax, bx) < b.minX || Math.min(ax, bx) > b.maxX || Math.max(ay, by) < b.minY || Math.min(ay, by) > b.maxY) continue;
    // Which side of this segment each of b's samples lies on. Neighbouring segments
    // of b share a sample, so each side is worked out once.
    const ex = bx - ax, ey = by - ay;
    let d1 = ex * (q[from * 2 + 1] - ay) - ey * (q[from * 2] - ax);
    for (let j = from; j < SAMPLES; j++) {
      const cx = q[j * 2], cy = q[j * 2 + 1], dx = q[j * 2 + 2], dy = q[j * 2 + 3];
      const d2 = ex * (dy - ay) - ey * (dx - ax);
      const straddles = !(d1 * d2 >= 0);
      d1 = d2;
      if (!straddles) continue;
      const d3 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
      const d4 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
      if (d3 * d4 < 0) return true;
    }
  }
  return false;
}

function wireHitsLabel(w: Wire, l: Label): boolean {
  if (w.maxX < l.wb.minX || l.wb.maxX < w.minX || w.maxY < l.wb.minY || l.wb.maxY < w.minY) return false;
  const p = w.pts;
  for (let i = 0; i < SAMPLES; i++) {
    // Half steps as well: a connector's samples can be further apart than a row is tall.
    for (let f = 0; f < 2; f++) {
      const x = f ? (p[i * 2] + p[i * 2 + 2]) / 2 : p[i * 2];
      const y = f ? (p[i * 2 + 1] + p[i * 2 + 3]) / 2 : p[i * 2 + 1];
      const dx = x - l.ocx, dy = y - l.ocy;
      if (Math.abs(dx * l.ux + dy * l.uy) <= l.hx && Math.abs(-dx * l.uy + dy * l.ux) <= l.hy) return true;
    }
  }
  return false;
}

const sharesEnd = (a: LayoutLink, b: LayoutLink): boolean =>
  a.source === b.source || a.source === b.target || a.target === b.source || a.target === b.target;

/** What is still wrong once the search is done. */
export interface Tangles {
  /** Crossings, connectors through labels and overlapping labels, by the weights above. */
  cost: number;
  /** The nodes involved: a label's own, and the far end of a connector. */
  nodes: Set<LayoutNode>;
}

export function untangle(result: LayoutResult, hub: LayoutNode, input: UntangleInput): Tangles {
  const graceful = input.graceful ?? false;
  const throughInner = graceful ? WEIGHT_THROUGH_INNER_GRACEFUL : WEIGHT_THROUGH_INNER;
  const start = new Map(result.nodes.map((n) => [n, { x: n.x, y: n.y }]));
  const shaper = makeShaper(result, hub, undefined, graceful);
  const wires: Wire[] = result.links.map((lk) => ({ lk, pts: new Float64Array((SAMPLES + 1) * 2), minX: 0, minY: 0, maxX: 0, maxY: 0, bend: 0, retreat: 0, filed: null }));
  wires.forEach((w) => sample(w, shaper, hub));
  const wireTo = new Map<LayoutNode, Wire>(wires.map((w) => [w.lk.target, w]));
  const wiresFrom = new Map<LayoutNode, Wire[]>();
  for (const w of wires) {
    if (!wiresFrom.has(w.lk.source)) wiresFrom.set(w.lk.source, []);
    wiresFrom.get(w.lk.source)!.push(w);
  }
  const spokes = wiresFrom.get(hub) ?? [];

  const labels: Label[] = [];
  const labelOf = new Map<LayoutNode, Label>();
  for (const [n, src] of input.labels) {
    const l: Label = { n, src, leaf: !n.node.children?.length, wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 }, filed: null, ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0 };
    labels.push(l);
    labelOf.set(n, l);
  }
  const place = (l: Label): void => {
    l.wb = worldBox(l.src, l.n.x, l.n.y);
    computeObb(l.src, l.n.x, l.n.y, l);
  };
  labels.forEach(place);

  // Wires and labels filed by where they are. A move re-files what it moved once it
  // is done with them; while it is trying offsets, what it moves is checked directly.
  const cell = Math.max(MIN_CELL, gridCellFor(labels.map((l) => l.wb)));
  const wireGrid = new BoxGrid(cell), labelGrid = new BoxGrid(cell);
  const wireIndex = new Map<Wire, number>(wires.map((w, i) => [w, i]));
  const labelIndex = new Map<Label, number>(labels.map((l, i) => [l, i]));
  const fileWire = (w: Wire): void => {
    const i = wireIndex.get(w)!;
    if (w.filed) wireGrid.remove(i, w.filed);
    w.filed = w.minX <= w.maxX && w.minY <= w.maxY ? { minX: w.minX, minY: w.minY, maxX: w.maxX, maxY: w.maxY } : null;
    if (w.filed) wireGrid.insert(i, w.filed);
  };
  const fileLabel = (l: Label): void => {
    const i = labelIndex.get(l)!;
    if (l.filed) labelGrid.remove(i, l.filed);
    l.filed = { ...l.wb };
    labelGrid.insert(i, l.filed);
  };
  wires.forEach(fileWire);
  labels.forEach(fileLabel);
  const nearWires: number[] = [], nearLabels: number[] = [];

  const r2 = (n: LayoutNode): number => (n.x - hub.x) ** 2 + (n.y - hub.y) ** 2;
  const { bounds, keepOut } = input;

  /** Everything a move of `group` can change. */
  const reach = (group: Set<LayoutNode>): Wire[] => {
    const set = new Set<Wire>();
    const add = (w?: Wire): void => { if (w) set.add(w); };
    let spoke = false;
    for (const n of group) {
      add(wireTo.get(n));
      wiresFrom.get(n)?.forEach(add);
      const par = n.parent;
      if (!par) continue;
      if (par === hub) spoke = true;
      else add(wireTo.get(par));
      wiresFrom.get(par)?.forEach(add);
    }
    if (spoke) spokes.forEach(add);
    return [...set];
  };

  const crosses = (a: Wire, b: Wire): boolean => {
    if (!sharesEnd(a.lk, b.lk)) return wiresCross(a, b);
    return graceful && a.lk.source === b.lk.source && wiresCross(a, b, STEM_SAMPLES);
  };

  /** Cost of `moved` wires and labels against everything: the part a move can change.
   *  But for the `graceful` terms, every weight is a small multiple of 0.5, so the sum is exact in any order. */
  // Marks for what the move being scored has moved, by wire / label index.
  const wireMark = new Uint8Array(wires.length), labelMark = new Uint8Array(labels.length);
  const scoreOf = (moved: Wire[], group: Set<LayoutNode>, movedLabels: Label[]): number => {
    let cost = 0;
    for (const w of moved) wireMark[wireIndex.get(w)!] = 1;
    for (const l of movedLabels) labelMark[labelIndex.get(l)!] = 1;
    const through = (w: Wire, l: Label): void => {
      if (l.n === w.lk.source || l.n === w.lk.target) return;
      if (wireHitsLabel(w, l)) cost += l.leaf ? WEIGHT_THROUGH_LEAF : throughInner;
    };
    for (const a of moved) {
      if (graceful) {
        const { source: s, target: t } = a.lk;
        const inner = !!t.node.children?.length;
        cost += WEIGHT_BEND * Math.max(0, a.bend - (inner ? EASY_BEND : EASY_BEND_LEAF));
        if (a.retreat > RETREAT_SLACK) cost += WEIGHT_RETREAT + WEIGHT_RETREAT_UNIT * a.retreat;
        if (s !== hub && inner) cost += WEIGHT_CROWDED * Math.max(0, 1 - Math.hypot(t.x - s.x, t.y - s.y) / CROWDED);
      }
      // Moved wires against each other (each pair once), then against the rest.
      for (const b of moved) {
        if (a === b || a.lk.id > b.lk.id) continue;
        if (crosses(a, b)) cost += WEIGHT_CROSSING;
      }
      for (const l of movedLabels) through(a, l);
      if (!(a.minX <= a.maxX)) continue;             // no extent: meets nothing
      for (const j of wireGrid.query(a, nearWires, false)) {
        const b = wires[j];
        if (wireMark[j]) continue;
        if (crosses(a, b)) cost += WEIGHT_CROSSING;
      }
      for (const j of labelGrid.query(a, nearLabels, false)) if (!labelMark[j]) through(a, labels[j]);
    }
    const overlap = (l: Label, m: Label): void => {
      if (!boxesOverlap(l.wb, m.wb)) return;
      const hit = obbOverlap(l, m);
      if (hit && hit.pen > BOX_TOLERANCE) cost += WEIGHT_OVERLAP;
    };
    for (const l of movedLabels) {
      for (const j of wireGrid.query(l.wb, nearWires, false)) if (!wireMark[j]) through(wires[j], l);
      for (const m of movedLabels) if (m !== l && m.n.id <= l.n.id) overlap(l, m);
      for (const j of labelGrid.query(l.wb, nearLabels, false)) if (!labelMark[j]) overlap(l, labels[j]);
      if (l.wb.minX < bounds.minX || l.wb.maxX > bounds.maxX || l.wb.minY < bounds.minY || l.wb.maxY > bounds.maxY) cost += WEIGHT_OUT;
      for (const b of keepOut) {
        if (Math.min(l.wb.maxX, b.maxX) > Math.max(l.wb.minX, b.minX) && Math.min(l.wb.maxY, b.maxY) > Math.max(l.wb.minY, b.minY)) cost += WEIGHT_OUT;
      }
    }
    if (graceful) {
      for (const n of group) { const q = start.get(n)!; cost += WEIGHT_ASTRAY * Math.hypot(n.x - q.x, n.y - q.y); }
    }
    // The tree flows outward: a child further in than its parent reads backward.
    for (const n of group) {
      if (n.parent && n.parent !== hub && !group.has(n.parent) && r2(n) < r2(n.parent)) cost += WEIGHT_INWARD;
      for (const w of wiresFrom.get(n) ?? []) if (!group.has(w.lk.target) && r2(w.lk.target) < r2(n)) cost += WEIGHT_INWARD;
    }
    for (const w of moved) wireMark[wireIndex.get(w)!] = 0;
    for (const l of movedLabels) labelMark[labelIndex.get(l)!] = 0;
    return cost;
  };

  const shift = (group: Set<LayoutNode>, dx: number, dy: number): void => {
    for (const n of group) { n.x += dx; n.y += dy; }
  };

  // Groups holding a child of each node: who a move might have opened a way for.
  const byParent = new Map<LayoutNode, number[]>();
  input.groups.forEach((list, gi) => {
    for (const n of list) {
      if (!n.parent) continue;
      const at = byParent.get(n.parent);
      if (!at) byParent.set(n.parent, [gi]); else if (at[at.length - 1] !== gi) at.push(gi);
    }
  });

  const leave = graceful ? SLIGHT : 0, retry = graceful ? WEIGHT_THROUGH_INNER_GRACEFUL : 0;
  let dirty: boolean[] = input.groups.map(() => true);
  for (let sweep = 0; sweep < (input.sweeps ?? SWEEPS); sweep++) {
    const next = input.groups.map(() => false);
    let improved = false;
    input.groups.forEach((list, gi) => {
      if (!dirty[gi]) return;
      const group = new Set(list);
      const moved = reach(group);
      const movedLabels = list.flatMap((n) => labelOf.get(n) ?? []);
      const touchesHub = moved.some((w) => w.lk.source === hub);
      const before = scoreOf(moved, group, movedLabels);
      if (before <= leave) return;

      const c = list[0];
      const r = Math.sqrt(r2(c)) || 1;
      const ax = (c.x - hub.x) / r, ay = (c.y - hub.y) / r;
      let best = { dx: 0, dy: 0, cost: before };
      const apply = (dx: number, dy: number): void => {
        shift(group, dx, dy);
        movedLabels.forEach(place);
        if (touchesHub) shaper.respread();
        shaper.still(() => moved.forEach((w) => sample(w, shaper, hub)));
      };
      for (const k of REACH) {
        for (const [p, q] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const off = k * input.step;
          const dx = Math.round(((p * ax - q * ay) * off) / input.step) * input.step;
          const dy = Math.round(((p * ay + q * ax) * off) / input.step) * input.step;
          apply(dx, dy);
          const cost = scoreOf(moved, group, movedLabels) + WEIGHT_DRIFT * Math.hypot(dx, dy);
          apply(-dx, -dy);
          if (cost < best.cost) best = { dx, dy, cost };
        }
      }
      if (best.dx || best.dy) {
        apply(best.dx, best.dy);
        improved = true;
        // Whatever it changed may have opened a way for its neighbours.
        const wake = (list?: number[]): void => { for (const oi of list ?? []) if (oi !== gi) next[oi] = true; };
        for (const n of group) wake(byParent.get(n));
        if (c.parent) wake(byParent.get(c.parent));
      }
      // Trying offsets and undoing them can leave the last bit of a coordinate
      // different, so what moved is re-filed whether or not the move stuck.
      moved.forEach(fileWire);
      movedLabels.forEach(fileLabel);
      // One that stayed put is only worth another look if something real is still wrong.
      if (best.cost > (best.dx || best.dy ? leave : retry)) next[gi] = true;
    });
    if (!improved) break;
    dirty = next;
  }

  const left: Tangles = { cost: 0, nodes: new Set() };
  const blame = (cost: number, a: LayoutNode, b: LayoutNode): void => { left.cost += cost; left.nodes.add(a).add(b); };
  wires.forEach((a, i) => {
    if (!(a.minX <= a.maxX)) return;
    for (const j of wireGrid.query(a, nearWires)) if (j > i && crosses(a, wires[j])) blame(WEIGHT_CROSSING, a.lk.target, wires[j].lk.target);
    for (const j of labelGrid.query(a, nearLabels)) {
      const l = labels[j];
      if (l.n !== a.lk.source && l.n !== a.lk.target && wireHitsLabel(a, l)) blame(l.leaf ? WEIGHT_THROUGH_LEAF : TALLY_THROUGH_INNER, a.lk.target, l.n);
    }
  });
  labels.forEach((l, i) => {
    for (const j of labelGrid.query(l.wb, nearLabels)) {
      const hit = j > i && boxesOverlap(l.wb, labels[j].wb) ? obbOverlap(l, labels[j]) : null;
      if (hit && hit.pen > BOX_TOLERANCE) blame(WEIGHT_OVERLAP, l.n, labels[j].n);
    }
  });
  return left;
}
