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
//      spare length out as gaps at group boundaries: widest across the hub and between
//      big branches, so the mass spreads and relatives stay together. The richest
//      branch is centred due east, into the long side.
//   3. Each label's outer end sits on the loop and its text runs inward along a
//      direction field that turns smoothly with position: flush rows at the sides, and
//      fans at top and bottom that lean outward as far as the rows have room to.
//      Taking the direction from the loop's own normal instead swings it fast at the
//      corners, and long labels there cross one another.
//   4. An inner node holding a single leaf (an order of one family) continues that
//      leaf's row, so a run of them cannot knot up. Every other inner node is seated
//      from the leaves up, just far enough in front of its children to fan them out
//      (seats.ts) and close enough to the hub that no connector has to double back. The
//      hub sits at the middle of the frame and its spokes leave facing their targets.
//      Only the seated nodes relax against each other; the rows stay exactly as walked.
//   5. Any branches the Drawn fill wants inside are set down in the open space (nest.ts).
//   6. untangle.ts nudges them until the connectors stop crossing and stop running
//      through labels, and curves.ts shapes the connectors.
//
// A poster with few names would be bare in the middle, so there parents sit further in
// front of their rows and the gaps along the edge even out.
//
// Steps 2-6 follow the hand-tuned Pacific Northwest birds. Drawn is this fill too, with
// step 5 in use.
// Positions are written back onto the LayoutNodes as in fill.ts and compact.ts, so
// the renderer, drag and export need no changes.

import type { LayoutLink, LayoutNode, LayoutResult } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import type { FillOutcome } from './fill';
import { RETREAT_SLACK, drawCurves, makeShaper, retreat, wirePoints } from './curves';
import { branchOf, nestBranches } from './nest';
import { untangle } from './untangle';
import {
  type Box, type Obb, BoxGrid, EPS, boxExtents, boxesOverlap, clamp, clampAnchor, computeObb, countObbOverlaps,
  gridCellFor, labelTextLength, leafLabelOffset, measureBox, median, obbOverlap, padBox, worldBox,
} from './geometry';
import { type Spot, GAP_BY_PARTING, fieldDir, frameLoop, leanDir, pushOutward, rimWalk, ringSearch, usableRect } from './rim';
import { makeSeater } from './seats';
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
  /** Spare-length weight between sibling rows, against `GAP_BY_PARTING` between groups. */
  rowGap: number;
  /** How far a poster with few names evens those gaps out: 0 not at all, 1 to all alike. */
  sparseEven: number;
  /** Children are fanned no wider than this either side of their parent. */
  fanLimitDeg: number;
  /** Shortest chord to a child, plus this much per tier the node stands above its leaves. */
  chord: number;
  chordPerTier: number;
  /** How much longer those get on a poster with few names, where the middle would be bare. */
  sparseStretch: number;
  /** Step of the last search, which moves inner labels off crossings. */
  nudge: number;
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

export const PERIMETER_DEFAULTS: PerimeterOptions = {
  margin: 30,
  cornerRadius: 40,
  notchW: 0,
  notchH: 0,
  fanPower: 5,
  rowPitch: 0.9,
  rowGap: 0.2,
  sparseEven: 0.8,
  fanLimitDeg: 55,
  chord: 56,
  chordPerTier: 50,
  sparseStretch: 2.5,
  nudge: 10,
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

/** Leans tried for the rows at top and bottom, most first, before the upright
 *  `fanPower` field: leaning rows converge at their inner ends, so they take more room. */
const LEANS = [1, 0.8, 0.6, 0.45, 0.3, 0.15];
/** A lean is taken only if it leaves this much spare length per unit of gap weight. */
const MIN_SPARE = 2;

/** Past this many nodes the last search makes one pass: more take minutes, on a sheet too
 *  full for them to clear. */
export const HUGE = 1200;

/** Overlap the final count allows: a label's box is the font's line box, a good deal taller
 *  than the ink, and rows are pitched inside it on purpose. */
const OVERLAP_TOLERANCE = 5;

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
  /** The way a leaf's row runs, away from the hub. */
  dirX: number; dirY: number;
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
  return arrange(result, handles, frame, { ...PERIMETER_DEFAULTS, ...opts }).outcome;
}

export interface Arranged {
  outcome: FillOutcome;
  /** What is left of crossings and collisions, in untangle.ts's weights. */
  cost: number;
  /** The nested branches that have no clean place inside. */
  misfits: LayoutNode[];
}

/** The fill itself. The branches under `nested` go inside, in open space (nest.ts), and
 *  everything else lines the edge. `sweeps` cuts the last search short, for a trial. */
export function arrange(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  o: PerimeterOptions,
  nested: LayoutNode[] = [],
  sweeps?: number,
): Arranged {
  const nodes = result.nodes;
  const hubNode = findHub(nodes);
  if (!hubNode || nodes.length <= 1) return { outcome: { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 }, cost: 0, misfits: [] };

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
      dirX: 1, dirY: 0,
      children: [], fx: 0, fy: 0,
      ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0,
    };
  });
  const parts = [...pmap.values()];
  const hub = pmap.get(hubNode)!;
  const nests = nested.map((n) => pmap.get(n)!);
  const inNest = new Set<Part>(nests.flatMap((p) => branchOf(p)));
  // Until the nested branches go in, everything works on the rest of the tree.
  const outer = parts.filter((p) => !inNest.has(p));
  const outerNodes = new Set(outer.map((p) => p.n));
  const kidsOf = (p: Part): Part[] => p.children.filter((k) => !inNest.has(k));
  const leaves = outer.filter((p) => p.isLeaf);
  const inner = outer.filter((p) => !p.isLeaf && !p.pinned);
  // A single-leaf parent shares its leaf's row, so that row reaches further in.
  const laneParent = (leaf: Part): Part | null => {
    const par = leaf.parent;
    return par && par !== hub && par.children.length === 1 ? par : null;
  };

  // --- 1. the loop ---
  const { minX: L, minY: T, maxX: R, maxY: B } = rect;
  const { loop, perimeter, index } = frameLoop(rect, o.notchW, o.notchH, o.cornerRadius, fcy);

  // --- 2. the walk ---
  const rowOf = (p: Part): number => (p.box.maxY - p.box.minY) * o.rowPitch;
  const branchAt = (p: Part, depth: number): Part => { let c = p; while (c.parent && c.n.depth > depth) c = c.parent; return c; };
  // How much of the edge the rows would leave bare, past a quarter.
  const sparse = Math.max(0, 0.75 - leaves.reduce((s, p) => s + rowOf(p), 0) / perimeter);
  const gapWeight = leaves.map((p, i) => {
    const prev = leaves[(i + leaves.length - 1) % leaves.length];
    if (prev.parent === p.parent) return o.rowGap;
    const parting = partingDepth(prev, p);
    // The two branches that part here: the more they hold, the wider they stand apart.
    const held = (leavesOf(branchAt(prev, parting + 1)).length + leavesOf(branchAt(p, parting + 1)).length) / 2;
    return GAP_BY_PARTING[Math.min(parting, GAP_BY_PARTING.length - 1)] * (0.6 + 0.4 * Math.log2(1 + held));
  });
  if (sparse) gapWeight.forEach((w, i) => { gapWeight[i] = w ** (1 - o.sparseEven * sparse); });

  const lengthOf = (p: Part): number => p.textLen + leafLabelOffset(p.n, o.hideLeafCircles);
  const laneLength = (p: Part): number => {
    const par = laneParent(p);
    return lengthOf(p) + (par ? o.laneGap + par.box.maxX - par.box.minX : 0);
  };

  /** A label's direction at each loop sample, as it will actually be drawn: snapped
   *  to the rotation buckets, with `ux, uy` running from its pivot out to the frame. */
  type Dir = ReturnType<typeof fieldDir>;
  const walkWith = (dirAt: (x: number, y: number) => Dir): { rim: ReturnType<typeof rimWalk<Part>>; fanAt: (i: number) => Dir } => {
    const fans = new Map<number, Dir>();
    const fanAt = (i: number): Dir => {
      let f = fans.get(i);
      if (!f) { f = dirAt(loop[i].x, loop[i].y); fans.set(i, f); }
      return f;
    };
    const rim = rimWalk<Part>({
      rows: leaves,
      gapWeight,
      perimeter,
      index,
      spot: (i): Spot => ({ x: loop[i].x, y: loop[i].y, ux: fanAt(i).ux, uy: fanAt(i).uy }),
      reach: (a, b) => Math.min(laneLength(a), laneLength(b)) + SLIDE_ALLOWANCE,
      first: (last, b, squeeze) => ((rowOf(last) + rowOf(b)) / 2) * squeeze,
      need: (a, b, squeeze) => {
        // Two single-leaf parents side by side in their rows can be taller than their leaves:
        // room for that too, where there is any to spare.
        const pa = sparse && laneParent(a), pb = sparse && laneParent(b);
        const rows = (rowOf(a) + rowOf(b)) / 2;
        return (pa && pb ? Math.max(rows, (rowOf(pa) + rowOf(pb)) / 2) : rows) * squeeze;
      },
      maxSteps: 30,
      bisections: 40,
    });
    return { rim, fanAt };
  };
  let walk = walkWith((x, y) => fieldDir(x, y, fcx, fcy, (R - L) / 2, (B - T) / 2, o.fanPower));
  for (const lean of LEANS) {
    const w = walkWith((x, y) => leanDir(x, y, fcx, fcy, rect, lean));
    const { spare, squeeze } = w.rim.solveSpare(0);
    if (squeeze === 1 && spare >= MIN_SPARE) { walk = w; break; }
  }
  const { rim, fanAt } = walk;
  // Where the names take up only part of the edge, parents sit further in front of them.
  const stretch = 1 + o.sparseStretch * sparse;
  const chord = o.chord * stretch, chordPerTier = o.chordPerTier * stretch;

  // Centre the richest first-ring branch due east, where the loop starts.
  const richest = hub.children.reduce((a, b) => (leavesOf(b).length > leavesOf(a).length ? b : a));
  const span = leavesOf(richest).filter((p) => !inNest.has(p));
  const { centres } = rim.centred(leaves.indexOf(span[0]), leaves.indexOf(span[span.length - 1]), 6);

  // --- 3. the rows ---
  leaves.forEach((p, i) => {
    const at = index(centres[i]);
    const pt = loop[at];
    const { tilt, right, ux, uy } = fanAt(at);
    const len = lengthOf(p);
    const half = (p.box.maxY - p.box.minY) / 2;
    p.tilt = tilt;
    p.dirX = ux; p.dirY = uy;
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
  hubNode.x = fcx; hubNode.y = fcy;
  hubNode.spokes = 'facing';
  const seater = makeSeater({
    hx: fcx, hy: fcy, rect, floor: hubNode.r + o.hubClearance, fanLimitDeg: o.fanLimitDeg, chord, chordPerTier,
  });
  // Every connector flows from the hub to the edge. Where one would have to double back to
  // reach a child, the child moves outward if it has room in front of its own children,
  // and failing that the parent moves in towards the hub.
  // A node with a nested branch keeps room for it in front of the rows.
  const rowDepth = median(leaves.map(lengthOf)) + chord;
  const roomFor = (p: Part): number => {
    const within = p.children.filter((k) => inNest.has(k));
    return within.length ? rowDepth + Math.max(...within.map((k) => Math.max(...leavesOf(k).map(laneLength)) + o.chord * (1 + innerTiers(k)))) : 0;
  };
  for (const p of leaves) { p.n.x = p.x; p.n.y = p.y; p.n.tilt = p.tilt; }
  for (const p of inner) { p.n.x = p.x; p.n.y = p.y; }
  const shaper = makeShaper(result, hubNode, outerNodes, true);
  const linksFrom = new Map<LayoutNode, LayoutLink[]>();
  for (const lk of result.links) if (outerNodes.has(lk.target)) linksFrom.set(lk.source, [...(linksFrom.get(lk.source) ?? []), lk]);
  const backward = (lk: LayoutLink): boolean => {
    const k = shaper.controls(lk);
    return k !== null && retreat(k, hubNode, 24) > RETREAT_SLACK;
  };
  const doublesBack = (p: Part): boolean => (linksFrom.get(p.n) ?? []).some(backward);
  /** Put `p` at `r` from the hub, on the bearing of (x, y). */
  const seatAt = (p: Part, x: number, y: number, r: number): void => {
    const d = Math.hypot(x - fcx, y - fcy) || 1;
    p.n.x = p.x = fcx + ((x - fcx) * r) / d;
    p.n.y = p.y = fcy + ((y - fcy) * r) / d;
  };
  /** Move the far end of `lk` outward until it no longer doubles back; false (and back
   *  where it was) when its own children are in the way first. */
  const pushOut = (lk: LayoutLink): boolean => {
    const k = pmap.get(lk.target)!;
    if (k.isLeaf || k.pinned) return false;
    const { x, y } = k, r = Math.hypot(x - fcx, y - fcy);
    for (let at = r + o.nudge; ; at += o.nudge) {
      seatAt(k, x, y, at);
      if (k.children.some((c) => Math.hypot(c.x - k.x, c.y - k.y) < o.chord) || doublesBack(k)) break;
      if (!backward(lk)) return true;
    }
    seatAt(k, x, y, r);
    return false;
  };
  const floor = hubNode.r + o.hubClearance;
  // Children before parents.
  const tiers = new Map<Part, number>(free.map((p) => [p, innerTiers(p)]));
  for (const p of [...free].sort((a, b) => tiers.get(a)! - tiers.get(b)!)) {
    const kids = kidsOf(p), room = roomFor(p);
    const s = !room && kids.every((k) => k.isLeaf)
      ? seater.behind(kids)
      : seater.front(kids.map((k) => ({ x: k.x, y: k.y, w: leavesOf(k).length })), tiers.get(p)!, room);
    const r = Math.hypot(s.x - fcx, s.y - fcy);
    seatAt(p, s.x, s.y, r);
    for (const lk of linksFrom.get(p.n) ?? []) if (backward(lk)) pushOut(lk);
    for (let at = r - o.nudge; at >= floor && doublesBack(p); at -= o.nudge) seatAt(p, s.x, s.y, at);
  }
  for (const p of free) { p.homeX = p.x; p.homeY = p.y; }

  const clearance = (p: Part): Part => ({ ...p, box: padBox(p.box, o.labelPad) });
  hub.x = fcx; hub.y = fcy;
  const padded = new Map<Part, Part>(outer.map((p) => [p, p.pinned ? p : clearance(p)]));

  // Pinned parts never move from here on, so their boxes are bucketed once; the free
  // ones are re-bucketed each time they are re-measured.
  const indexOf = new Map<Part, number>(outer.map((p, i) => [p, i]));
  const freeOrder = new Map<Part, number>(free.map((p, i) => [p, i]));
  let fixedGrid = new BoxGrid(1), freeGrid = new BoxGrid(1);
  const obbs = (all: boolean): void => {
    for (const p of all ? outer : free) {
      const q = padded.get(p)!;
      q.tilt = p.tilt;
      p.wb = worldBox(q, p.x, p.y);
      computeObb(q, p.x, p.y, p);
    }
    if (all) {
      const cell = gridCellFor(outer.map((p) => p.wb));
      fixedGrid = new BoxGrid(cell);
      freeGrid = new BoxGrid(cell);
      outer.forEach((p, i) => { if (p.pinned) fixedGrid.insert(i, p.wb); });
    }
    freeGrid.clear();
    for (const p of free) freeGrid.insert(indexOf.get(p)!, p.wb);
  };
  const fixedNear: number[] = [], freeNear: number[] = [];
  /** Parts whose boxes may touch `b`, as indices into `outer`. */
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
        const b = outer[j];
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
    return near(wb).some((j) => outer[j] !== p && boxesOverlap(wb, outer[j].wb) && obbOverlap(probe, outer[j]) !== null);
  };
  obbs(false);
  for (const p of free) {
    if (!clashes(p, p.x, p.y)) continue;
    const spot = ringSearch(p.x, p.y, o.searchRadius, (x, y) => !clashes(p, x, y));
    if (spot) { p.x = spot.x; p.y = spot.y; obbs(false); }
  }

  const keepOut: Box[] = [{ minX: fcx - hubNode.r - 8, minY: fcy - hubNode.r - 8, maxX: fcx + hubNode.r + 8, maxY: fcy + hubNode.r + 8 }];
  if (o.notchW > 0 && o.notchH > 0) keepOut.push({ minX: frame.x, minY: frame.y, maxX: L + o.notchW, maxY: T + o.notchH });

  // --- the nested branches, if any ---
  let misfits: Part[] = [];
  if (nests.length) {
    for (const p of outer) { p.n.x = p.x; p.n.y = p.y; p.wb = worldBox(p, p.x, p.y); computeObb(p, p.x, p.y, p); }
    misfits = nestBranches(nests, {
      hub, rect, keepOut, placed: outer.filter((p) => p !== hub), wires: wirePoints(result, hubNode, outerNodes, 8),
      seater, rowOf, lengthOf, laneGap: o.laneGap, chord: o.chord,
    }) as Part[];
    if (misfits.length) return { outcome: { ok: false, placed: outer.length, overlaps: 0, iterations }, cost: Infinity, misfits: misfits.map((p) => p.n) };
  }

  // --- write back (same contract as fill.ts) ---
  for (const p of parts) {
    if (p === hub) { p.n.x = fcx; p.n.y = fcy; p.n.tilt = undefined; continue; }
    p.n.x = p.x;
    p.n.y = p.y;
    // A leaf's label runs along its row, and so does a single-leaf parent's.
    const lane = !p.isLeaf && p.children.length === 1 && p.children[0].isLeaf;
    p.n.tilt = p.isLeaf || lane ? p.tilt : undefined;
  }
  result.cx = fcx;
  result.cy = fcy;

  // --- 5. the connectors ---
  // Each free label on its own, and each branch's labels together; a nested branch whole.
  const under = (p: Part): LayoutNode[] => (p.pinned ? [] : [p.n, ...p.children.flatMap(under)]);
  const branches = free.map(under).filter((g) => g.length > 1);
  const left = untangle(result, hubNode, {
    labels: new Map(parts.filter((p) => p !== hub).map((p) => [p.n, { box: p.box, tilt: p.tilt }])),
    groups: [...free.map((p) => [p.n]), ...branches, ...nests.map((p) => branchOf(p).map((k) => k.n))],
    bounds: rect,
    keepOut,
    step: o.nudge,
    graceful: true,
    sweeps: sweeps ?? (nodes.length > HUGE ? 1 : undefined),
  });
  for (const p of parts) {
    if (p === hub) continue;
    p.x = p.n.x; p.y = p.n.y;
    p.n.angle = Math.atan2(p.y - fcy, p.x - fcx);
  }
  drawCurves(result, hubNode, undefined, true);

  for (const p of parts) { p.wb = worldBox(p, p.x, p.y); computeObb(p, p.x, p.y, p); }
  const overlaps = countObbOverlaps(parts, OVERLAP_TOLERANCE);
  misfits = nests.filter((p) => branchOf(p).some((k) => left.nodes.has(k.n)));
  return { outcome: { ok: overlaps === 0, placed: nodes.length, overlaps, iterations }, cost: left.cost, misfits: misfits.map((p) => p.n) };
}
