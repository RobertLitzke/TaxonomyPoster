// Perimeter fill: the leaves line the frame edge and the tree sweeps out to meet
// them. Where Classic and Compact grow a tree outward and ask it to fill the
// rectangle, this starts at the rectangle and works in, which is what suits a poster
// whose leaves are many, long and all at one rank (every bird family in the world)
// under a tree whose tiers run deep and uneven (three rungs for an ostrich, seven
// for a sparrow).
//
//   1. Lay the frame out as one closed loop: a rounded rectangle, notched at the
//      top left when the title block needs the corner.
//   2. Walk the leaves round it clockwise in tree order, one row each, sharing the
//      spare length out as gaps at group boundaries, so a branch reads as a cluster
//      and the deepest splits read widest. The richest branch is centred due east,
//      into the long side.
//   3. Each label's outer end sits on the loop and its text runs inward along a
//      direction field that turns smoothly with position: flush rows at the sides,
//      steep fans at top and bottom, and the connector arrives at the ragged inner
//      end. Taking the direction from the loop's own normal instead swings it fast
//      at the corners, and long labels there cross one another.
//   4. An inner node holding a single leaf (an order of one family) continues that
//      leaf's row, so a run of them cannot knot up. Every other inner node sits
//      between the hub and the middle of its own leaves, by how far it stands above
//      them. Only those relax against each other; the rows stay exactly as walked.
//
// The loop, the direction field and the walk are shared with Drawn (rim.ts).
// Positions are written back onto the LayoutNodes as in fill.ts and compact.ts, so
// the renderer, drag and export need no changes.

import type { LayoutNode, LayoutResult } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import type { FillOutcome } from './fill';
import {
  type Box, type Obb, BoxGrid, EPS, boxExtents, boxesOverlap, clamp, clampAnchor, computeObb, countObbOverlaps,
  gridCellFor, labelTextLength, leafLabelOffset, measureBox, median, obbOverlap, padBox, worldBox,
} from './geometry';
import { type Spot, GAP_BY_PARTING, fieldDir, frameLoop, pushOutward, rimWalk, ringSearch, usableRect } from './rim';
import { buildParts, findHub, innerTiers, leavesOf, partingDepth } from './tree';

export interface PerimeterOptions {
  /** Frame edge to the outer end of the labels. */
  margin: number;
  /** Radius of the loop's corners. */
  cornerRadius: number;
  /** Width and height of a top-left cut-out for the title block; 0 for none. */
  notchW: number;
  notchH: number;
  /** Exponent of the superellipse whose gradient sets each label's direction:
   *  higher keeps rows square to the edge for longer and turns them later. */
  fanPower: number;
  /** Row pitch as a fraction of the label box. The box is the font's line box, a
   *  good deal taller than the ink, so rows can sit closer than their boxes. */
  rowPitch: number;
  /** Inner node seat, as a fraction of the way from hub to its leaves' middle:
   *  the seat of the shallowest tier, and of a tier holding only leaves. */
  innerSeat: number;
  outerSeat: number;
  /** No node sits closer than this to the hub's edge. */
  hubClearance: number;
  /** Clearance each inner label keeps from its neighbours. */
  labelPad: number;
  /** Space between a single-leaf parent's label and its leaf, along the row. */
  laneGap: number;
  /** A child stays at least this much further from the hub than its parent. */
  tierGap: number;
  /** How far a label still overlapping after relaxation may jump to a clear spot. */
  searchRadius: number;
  maxIters: number;
  kHome: number;
  kRep: number;
  maxStep: number;
  /** Leaf circles are hidden on the poster (the render option of the same name), so
   *  a leaf's label starts at the node rather than past its circle. */
  hideLeafCircles: boolean;
}

const PERIMETER_DEFAULTS: PerimeterOptions = {
  margin: 30,
  cornerRadius: 40,
  notchW: 0,
  notchH: 0,
  fanPower: 5,
  rowPitch: 0.9,
  innerSeat: 0.2,
  outerSeat: 0.78,
  hubClearance: 70,
  labelPad: 4,
  laneGap: 22,
  tierGap: 22,
  searchRadius: 150,
  maxIters: 900,
  kHome: 0.04,
  kRep: 0.5,
  maxStep: 6,
  hideLeafCircles: true,
};

/** Extra reach when measuring rows: a label at a corner may slide this far back
 *  along its row to stay inside the frame. Parallel rows are unaffected. */
const SLIDE_ALLOWANCE = 25;

interface Part extends Obb {
  n: LayoutNode;
  x: number; y: number;
  homeX: number; homeY: number;
  tilt: number;
  box: Box;
  wb: Box;
  /** Length of the label text alone (what a leaf's row is measured by). */
  textLen: number;
  pinned: boolean;
  isLeaf: boolean;
  parent?: Part;
  children: Part[];
  fx: number; fy: number;
}

export function fillFramePerimeter(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  opts: Partial<PerimeterOptions> = {},
): FillOutcome {
  const o = { ...PERIMETER_DEFAULTS, ...opts };
  const nodes = result.nodes;
  const hubNode = findHub(nodes);
  if (!hubNode || nodes.length <= 1) return { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 };

  const fcx = frame.x + frame.w / 2;
  const fcy = frame.y + frame.h / 2;
  const rect = usableRect(
    { minX: frame.x + o.margin, minY: frame.y + o.margin, maxX: frame.x + frame.w - o.margin, maxY: frame.y + frame.h - o.margin },
    fcx, fcy,
  );

  // result.nodes is in pre-order, so its leaves are already in walking order.
  const pmap = buildParts<Part>(nodes, (n) => {
    const box = measureBox(handles.nodeEls.get(n.id), n);
    const isLeaf = !n.node.children?.length;
    // With circles hidden a leaf's box is just its text; with them shown it holds
    // the circle too, so the text is measured on its own.
    const textLen = isLeaf && !o.hideLeafCircles
      ? labelTextLength(handles.nodeEls.get(n.id), box.maxX - box.minX)
      : box.maxX - box.minX;
    return {
      n, x: fcx, y: fcy, homeX: fcx, homeY: fcy, tilt: 0, box, textLen,
      wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
      pinned: n === hubNode,
      isLeaf,
      children: [], fx: 0, fy: 0,
      ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0,
    };
  });
  const parts = [...pmap.values()];
  const hub = pmap.get(hubNode)!;
  const leaves = parts.filter((p) => p.isLeaf);
  const inner = parts.filter((p) => !p.isLeaf && !p.pinned);
  // A single-leaf parent shares its leaf's row, so that row reaches further in.
  const laneParent = (leaf: Part): Part | null => {
    const par = leaf.parent;
    return par && par !== hub && par.children.length === 1 ? par : null;
  };

  // --- 1. the loop ---
  const { minX: L, minY: T, maxX: R, maxY: B } = rect;
  const { loop, perimeter, index } = frameLoop(rect, o.notchW, o.notchH, o.cornerRadius, fcy);

  /** A label's direction at each loop sample, as it will actually be drawn: snapped
   *  to the rotation buckets, with `ux, uy` running from its pivot out to the frame. */
  const halfW = (R - L) / 2, halfH = (B - T) / 2;
  const fans = new Map<number, ReturnType<typeof fieldDir>>();
  const fanAt = (i: number): ReturnType<typeof fieldDir> => {
    let f = fans.get(i);
    if (!f) { f = fieldDir(loop[i].x, loop[i].y, fcx, fcy, halfW, halfH, o.fanPower); fans.set(i, f); }
    return f;
  };

  // --- 2. the walk ---
  const rowOf = (p: Part): number => (p.box.maxY - p.box.minY) * o.rowPitch;
  const gapWeight = leaves.map((p, i) => {
    const prev = leaves[(i + leaves.length - 1) % leaves.length];
    if (prev.parent === p.parent) return 0;
    return GAP_BY_PARTING[Math.min(partingDepth(prev, p), GAP_BY_PARTING.length - 1)];
  });

  const lengthOf = (p: Part): number => p.textLen + leafLabelOffset(p.n, o.hideLeafCircles);
  const laneLength = (p: Part): number => {
    const par = laneParent(p);
    return lengthOf(p) + (par ? o.laneGap + par.box.maxX - par.box.minX : 0);
  };

  const rim = rimWalk<Part>({
    rows: leaves,
    gapWeight,
    perimeter,
    index,
    spot: (i): Spot => ({ x: loop[i].x, y: loop[i].y, ux: fanAt(i).ux, uy: fanAt(i).uy }),
    reach: (a, b) => Math.min(laneLength(a), laneLength(b)) + SLIDE_ALLOWANCE,
    first: (last, b, squeeze) => ((rowOf(last) + rowOf(b)) / 2) * squeeze,
    need: (a, b, squeeze) => ((rowOf(a) + rowOf(b)) / 2) * squeeze,
    maxSteps: 30,
    bisections: 40,
  });

  // Centre the richest first-ring branch due east, where the loop starts.
  const richest = hub.children.reduce((a, b) => (leavesOf(b).length > leavesOf(a).length ? b : a));
  const span = leavesOf(richest);
  const { centres } = rim.centred(leaves.indexOf(span[0]), leaves.indexOf(span[span.length - 1]), 6);

  // --- 3. the rows ---
  leaves.forEach((p, i) => {
    const at = index(centres[i]);
    const pt = loop[at];
    const { tilt, right, ux, uy } = fanAt(at);
    const len = lengthOf(p);
    const half = (p.box.maxY - p.box.minY) / 2;
    p.tilt = tilt;
    // The label was measured on whichever side the first layout gave it, so its
    // box is rebuilt for the side it has now.
    p.box = right
      ? { minX: 0, maxX: len, minY: -half, maxY: half }
      : { minX: -len, maxX: 0, minY: -half, maxY: half };
    // A tilted label can poke past the frame at its outer corner. Slide it back
    // along its own row rather than clamping an axis, which would knock it into
    // the row beside it.
    const x = pt.x - ux * len, y = pt.y - uy * len;
    const ext = boxExtents(p);
    const overX = Math.max(rect.minX - (x + ext.minX), x + ext.maxX - rect.maxX, 0);
    const overY = Math.max(rect.minY - (y + ext.minY), y + ext.maxY - rect.maxY, 0);
    const slide = Math.max(overX / Math.max(Math.abs(ux), EPS), overY / Math.max(Math.abs(uy), EPS));
    p.x = p.homeX = x - ux * slide;
    p.y = p.homeY = y - uy * slide;
    p.pinned = true;
    p.n.labelSide = right ? 'right' : 'left';

    const par = laneParent(p);
    if (par) {
      const back = o.laneGap + (par.box.maxX - par.box.minX) / 2;
      par.x = par.homeX = p.x - ux * back;
      par.y = par.homeY = p.y - uy * back;
      par.tilt = tilt;
      par.pinned = true;
    }
  });
  const free = inner.filter((p) => !p.pinned);

  // --- 4. the tree ---
  const seat = (p: Part): number => p.n.depth / (p.n.depth + innerTiers(p));
  for (const p of free) {
    const own = leavesOf(p);
    const mx = own.reduce((s, l) => s + l.x, 0) / own.length;
    const my = own.reduce((s, l) => s + l.y, 0) / own.length;
    const f = o.innerSeat + (o.outerSeat - o.innerSeat) * seat(p);
    let dx = (mx - fcx) * f, dy = (my - fcy) * f;
    const r = Math.hypot(dx, dy) || 1;
    const floor = hubNode.r + o.hubClearance;
    if (r < floor) { dx *= floor / r; dy *= floor / r; }
    p.x = p.homeX = fcx + dx;
    p.y = p.homeY = fcy + dy;
  }

  const clearance = (p: Part): Part => ({ ...p, box: padBox(p.box, o.labelPad) });
  hub.x = fcx; hub.y = fcy;
  const padded = new Map<Part, Part>(parts.map((p) => [p, p.pinned ? p : clearance(p)]));

  // Pinned parts never move from here on, so their boxes are bucketed once; the free
  // ones are re-bucketed each time they are re-measured.
  const indexOf = new Map<Part, number>(parts.map((p, i) => [p, i]));
  const freeOrder = new Map<Part, number>(free.map((p, i) => [p, i]));
  let fixedGrid = new BoxGrid(1), freeGrid = new BoxGrid(1);
  const obbs = (all: boolean): void => {
    for (const p of all ? parts : free) {
      const q = padded.get(p)!;
      q.tilt = p.tilt;
      p.wb = worldBox(q, p.x, p.y);
      computeObb(q, p.x, p.y, p);
    }
    if (all) {
      const cell = gridCellFor(parts.map((p) => p.wb));
      fixedGrid = new BoxGrid(cell);
      freeGrid = new BoxGrid(cell);
      parts.forEach((p, i) => { if (p.pinned) fixedGrid.insert(i, p.wb); });
    }
    freeGrid.clear();
    for (const p of free) freeGrid.insert(indexOf.get(p)!, p.wb);
  };
  const fixedNear: number[] = [], freeNear: number[] = [];
  /** Parts whose boxes may touch `b`, in `parts` order. */
  const near = (b: Box): number[] =>
    [...fixedGrid.query(b, fixedNear), ...freeGrid.query(b, freeNear)].sort((p, q) => p - q);

  obbs(true);
  let iterations = 0;
  for (let it = 0; it < o.maxIters; it++) {
    iterations = it + 1;
    obbs(false);
    let moved = 0;
    // The pull home fades, so a label boxed in on all sides can still work its way out.
    const kHome = o.kHome * (1 - 0.85 * (it / o.maxIters));
    for (const p of free) { p.fx = kHome * (p.homeX - p.x); p.fy = kHome * (p.homeY - p.y); }

    for (const a of free) {
      const ai = freeOrder.get(a)!;
      for (const j of near(a.wb)) {
        const b = parts[j];
        // Each free pair once, from the earlier of the two.
        if (a === b || (!b.pinned && freeOrder.get(b)! < ai)) continue;
        if (!boxesOverlap(a.wb, b.wb)) continue;
        const hit = obbOverlap(a, b);
        if (!hit) continue;
        moved = Math.max(moved, hit.pen);
        const share = b.pinned ? 1 : 0.5;
        a.fx += o.kRep * hit.px * share; a.fy += o.kRep * hit.py * share;
        if (!b.pinned) { b.fx -= o.kRep * hit.px * share; b.fy -= o.kRep * hit.py * share; }
      }
    }

    pushOutward(free, hub, fcx, fcy, o.tierGap);

    for (const p of free) {
      const c = clampAnchor(p.x + clamp(p.fx, -o.maxStep, o.maxStep), p.y + clamp(p.fy, -o.maxStep, o.maxStep), boxExtents(padded.get(p)!), rect);
      p.x = c.x; p.y = c.y;
    }
    if (it > 40 && moved < 0.5) break;
  }

  // Forces only ever slide a label along the gap it is in, so one wedged between
  // two rows stays wedged. Lift any still-overlapping label to the nearest clear spot.
  const probe: Obb = { ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0 };
  const clashes = (p: Part, x: number, y: number): boolean => {
    const q = padded.get(p)!;
    computeObb(q, x, y, probe);
    const wb = worldBox(q, x, y);
    if (wb.minX < rect.minX || wb.maxX > rect.maxX || wb.minY < rect.minY || wb.maxY > rect.maxY) return true;
    return near(wb).some((j) => parts[j] !== p && boxesOverlap(wb, parts[j].wb) && obbOverlap(probe, parts[j]) !== null);
  };
  obbs(false);
  for (const p of free) {
    if (!clashes(p, p.x, p.y)) continue;
    const spot = ringSearch(p.x, p.y, o.searchRadius, (x, y) => !clashes(p, x, y));
    if (spot) { p.x = spot.x; p.y = spot.y; obbs(false); }
  }

  // --- write back (same contract as fill.ts) ---
  hub.pinned = true;
  for (const p of parts) {
    if (p === hub) { p.n.x = fcx; p.n.y = fcy; p.n.tilt = undefined; continue; }
    p.n.x = p.x;
    p.n.y = p.y;
    p.n.angle = Math.atan2(p.y - fcy, p.x - fcx);
    // A leaf's label runs along its row, and so does a single-leaf parent's.
    const lane = !p.isLeaf && p.children.length === 1 && p.children[0].isLeaf;
    p.n.tilt = p.isLeaf || lane ? p.tilt : undefined;
  }
  result.cx = fcx;
  result.cy = fcy;

  for (const p of parts) { p.wb = worldBox(p, p.x, p.y); computeObb(p, p.x, p.y, p); }
  // Rows are pitched inside their line boxes on purpose, so that much is not a clash.
  const tolerance = 1 + (1 - o.rowPitch) * median(leaves.map((l) => l.box.maxY - l.box.minY));
  const overlaps = countObbOverlaps(parts, tolerance);
  return { ok: overlaps === 0, placed: nodes.length, overlaps, iterations };
}
