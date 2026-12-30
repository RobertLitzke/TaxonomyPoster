// Drawn fill: the rules of a poster laid out by hand (the author's Pacific Northwest
// birds), measured from its saved layout and applied automatically. Perimeter lines
// every leaf along the frame; the hand layout spreads its labels evenly over the whole
// sheet instead, so that is what this does.
//
//   1. Sibling leaves form a comb: parallel rows two grid cells apart, their parent
//      just in front. Combs are atomic, and tree order is kept all the way round.
//   2. The frame becomes one loop (shared with Perimeter, rim.ts), and the hub moves
//      off-centre, away from its richest branch, to give it the room.
//   3. Combs go to one of two shelves, the frame edge or the interior, walking both
//      at once and always filling whichever has fallen behind. That is what keeps the
//      interior as full as the rim (about a third of the hand's leaves are inside).
//   4. Edge rows sit flush: the outer end of each label lands on a grid point on the
//      margin line, horizontal at the sides and fanning to steep at top and bottom.
//   5. Every node above the rim rows is seated from the leaves up, just far enough in
//      front of its children to fan them out. So a small order runs a long spoke and
//      branches late, a big one splits close to the hub, and nothing is seated by rank.
//   6. Interior combs go in next, the way they would by hand: into the gaps between
//      the curves that tree has actually drawn, beyond their parent, along the local
//      flow, with the inner end of each label on a grid point and the rows fanned a
//      little. The wires are obstacles, which is what keeps a stem out of a comb.
//   7. The subtrees that went wholly inside are seated the same way as in step 5.
//   8. The free labels relax against everything, and any still wedged is lifted clear.
//   9. untangle.ts nudges what is free to move until the connectors stop crossing and
//      stop running through labels, and curves.ts shapes the connectors.

import type { LayoutNode, LayoutResult } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import type { FillOutcome } from './fill';
import { drawCurves, wirePoints } from './curves';
import { untangle } from './untangle';
import {
  type Box, type Boxed, type Collider, type Obb, BoxGrid, EPS, boxesOverlap, clamp, computeObb, countObbOverlaps,
  gridCellFor, gridOf, labelTextLength, leafLabelOffset, measureBox, median, obbOverlap, padBox, readingAngle, worldBox,
} from './geometry';
import {
  type Spot, GAP_BY_PARTING, ROTATE_BUCKET, dirOf, fieldDir, frameLoop, pushOutward, rimWalk, ringSearch, usableRect,
} from './rim';
import { buildParts, findHub, innerTiers, leavesOf, partingDepth } from './tree';

export interface DrawnOptions {
  /** Snap grid; everything leaf-related lands on multiples of this. */
  grid: number;
  /** Frame edge to the outer end of the labels, in grid cells. */
  marginCells: number;
  cornerRadius: number;
  /** Width and height of a top-left cut-out for the title block; 0 for none. */
  notchW: number;
  notchH: number;
  /** Row pitch in grid cells for a one-line and a two-line label. */
  rowCells: number;
  rowCellsTall: number;
  /** Superellipse exponents of the direction fields: rim rows, interior rows. */
  fanPower: number;
  innerFanPower: number;
  /** Length of the interior shelf as a fraction of the rim. */
  innerShare: number;
  /** A branch goes inside only if it has at most this many leaves, and its parent
   *  has at least `pocketRatio` times as many. */
  pocketMax: number;
  pocketRatio: number;
  /** An interior comb's inner ends sit at least this much further out than its parent. */
  beyondParent: number;
  /** How far an interior comb leans off its radial: towards the local flow, and away
   *  from its nearest placed ancestor. */
  flowWeight: number;
  awayFromParent: number;
  /** Extra rim-gap weight per interior row waiting between two rim combs. */
  pocketGap: number;
  /** Degrees between neighbouring rows of an interior comb. */
  rowFanDeg: number;
  /** Shift of the hub away from its richest branch, as a fraction of frame width. */
  hubShift: number;
  /** No node sits closer than this to the hub's edge. */
  hubClearance: number;
  /** No interior comb sits closer than this to the hub's edge. */
  treeRoom: number;
  /** Children are fanned no wider than this either side of their parent. */
  fanLimitDeg: number;
  /** Shortest chord to a child, plus this much per tier the node stands above its leaves. */
  chord: number;
  chordPerTier: number;
  /** Clearance kept around labels. */
  labelPad: number;
  rowPad: number;
  /** Space between a single-leaf parent's label and its leaf, along the row. */
  laneGap: number;
  searchRadius: number;
  maxIters: number;
  /** Relaxation of the free labels: repulsion, pull home (fading), step cap. */
  kRep: number;
  kHome: number;
  maxStep: number;
  /** A child stays at least this much further from the hub than its parent. */
  tierGap: number;
  /** Leaf circles are hidden on the poster (the render option of the same name), so
   *  a leaf's label starts at the node rather than past its circle. */
  hideLeafCircles: boolean;
}

export const DRAWN_DEFAULTS: DrawnOptions = {
  grid: 12,
  marginCells: 3,
  cornerRadius: 48,
  notchW: 0,
  notchH: 0,
  rowCells: 2,
  rowCellsTall: 3,
  fanPower: 5,
  innerFanPower: 3,
  innerShare: 0.55,
  pocketMax: 10,
  pocketRatio: 2.5,
  beyondParent: 30,
  flowWeight: 0.4,
  awayFromParent: 0.3,
  pocketGap: 2,
  rowFanDeg: 3,
  hubShift: 0.04,
  hubClearance: 40,
  treeRoom: 150,
  fanLimitDeg: 55,
  chord: 44,
  chordPerTier: 42,
  labelPad: 4,
  rowPad: 5,
  laneGap: 22,
  searchRadius: 180,
  maxIters: 700,
  kRep: 0.5,
  kHome: 0.05,
  maxStep: 6,
  tierGap: 24,
  hideLeafCircles: true,
};

/** How far past its tree neighbours an interior comb may go when it fits nowhere else. */
const WEDGE_SLACK = 0.07;

/** A label box taller than this holds two lines (English and scientific names). */
const TWO_LINE_HEIGHT = 26;

/** An interior comb's inner ends lie on an arc bowing towards the hub, of radius
 *  half the comb's length plus this, and never tighter than `COMB_ARC_MIN`. */
const COMB_ARC_PAD = 40;
const COMB_ARC_MIN = 110;

/** Overlap the final count allows: row boxes are the font's line box, a good deal
 *  taller than the ink. */
const OVERLAP_TOLERANCE = 5;

const TAU = Math.PI * 2;

interface Part extends Obb {
  n: LayoutNode;
  x: number; y: number;
  homeX: number; homeY: number;
  tilt: number;
  box: Box;
  wb: Box;
  /** Exact length of the label text (measured for leaves only). */
  textLen: number;
  /** Row pitch this label takes. */
  pitch: number;
  pinned: boolean;
  isLeaf: boolean;
  /** Direction its row runs away from the hub, for leaves. */
  dirX: number; dirY: number;
  parent?: Part;
  children: Part[];
  fx: number; fy: number;
}

interface Comb {
  parent: Part;
  rows: Part[];
  /** The parent's label continues the row of its single leaf. */
  lane: boolean;
  shelf: 0 | 1;
}

interface RimSpot extends Spot { tilt: number; right: boolean; }

export function fillFrameDrawn(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  opts: Partial<DrawnOptions> = {},
): FillOutcome {
  const o = { ...DRAWN_DEFAULTS, ...opts };
  const nodes = result.nodes;
  const hubNode = findHub(nodes);
  if (!hubNode || nodes.length <= 1) return { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 };

  const G = o.grid;
  const snapX = (x: number): number => frame.x + Math.round((x - frame.x) / G) * G;
  const snapY = (y: number): number => frame.y + Math.round((y - frame.y) / G) * G;

  const fcx = frame.x + frame.w / 2;
  const fcy = frame.y + frame.h / 2;
  const inset = o.marginCells * G;
  const rect = usableRect(
    { minX: frame.x + inset, minY: frame.y + inset, maxX: snapX(frame.x + frame.w) - inset, maxY: snapY(frame.y + frame.h) - inset },
    fcx, fcy,
  );

  const makePart = (n: LayoutNode, box: Box, textLen: number, pinned: boolean): Part => ({
    n, x: fcx, y: fcy, homeX: fcx, homeY: fcy, tilt: 0, box,
    wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    textLen,
    pitch: (box.maxY - box.minY > TWO_LINE_HEIGHT ? o.rowCellsTall : o.rowCells) * G,
    pinned,
    isLeaf: !n.node.children?.length,
    dirX: 1, dirY: 0,
    children: [], fx: 0, fy: 0,
    ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0,
  });
  const pmap = buildParts<Part>(nodes, (n) => {
    const el = handles.nodeEls.get(n.id);
    const box = measureBox(el, n);
    const width = box.maxX - box.minX;
    return makePart(n, box, n.node.children?.length ? width : labelTextLength(el, width), n === hubNode);
  });
  const parts = [...pmap.values()];
  const hub = pmap.get(hubNode)!;
  const offsetOf = (p: Part): number => leafLabelOffset(p.n, o.hideLeafCircles);

  // --- 1. the combs, in tree order ---
  const combs: Comb[] = [];
  const visit = (p: Part): void => {
    let done = false;
    for (const c of p.children) {
      if (!c.isLeaf) { visit(c); continue; }
      if (done) continue;
      done = true;
      const rows = p.children.filter((k) => k.isLeaf);
      combs.push({ parent: p, rows, lane: p !== hub && p.children.length === 1, shelf: 0 });
    }
  };
  visit(hub);

  const laneLen = (c: Comb, p: Part): number => (c.lane ? o.laneGap + c.parent.box.maxX - c.parent.box.minX : 0) + p.textLen + offsetOf(p);
  const combOf = new Map<Part, Comb>();
  for (const c of combs) for (const r of c.rows) combOf.set(r, c);

  // --- 2. the rim, and the hub ---
  const { minX: L, minY: T, maxX: R, maxY: B } = rect;
  const nw = Math.round(o.notchW / G) * G, nh = Math.round(o.notchH / G) * G;
  const { loop, perimeter, index } = frameLoop(rect, nw, nh, o.cornerRadius, fcy);
  const at = (s: number): { x: number; y: number } => loop[index(s)];

  const hx = snapX(fcx - o.hubShift * frame.w), hy = snapY(fcy);
  hub.x = hx; hub.y = hy;
  result.cx = hx; result.cy = hy;

  const halfW = (R - L) / 2, halfH = (B - T) / 2;
  const fieldTilt = (x: number, y: number, power: number): { tilt: number; right: boolean } => {
    const { tilt, right } = fieldDir(x, y, fcx, fcy, halfW, halfH, power);
    return { tilt, right };
  };

  /** Where a row whose outer end is near loop sample `i` actually lands: on the
   *  nearest grid point, which the margin lines already pass through. */
  const spots = new Map<number, RimSpot>();
  const spotAt = (i: number): RimSpot => {
    let v = spots.get(i);
    if (!v) {
      const pt = loop[i];
      const { tilt, right } = fieldTilt(pt.x, pt.y, o.fanPower);
      v = { x: snapX(pt.x), y: snapY(pt.y), tilt, right, ...dirOf(tilt, right) };
      spots.set(i, v);
    }
    return v;
  };

  // --- 3. shelves: fill whichever has fallen behind ---
  // Whole small branches go inside, the way the hand layout does it: all of the rails,
  // all of the grebes, the turnstones under the sandpipers. Always a subtree off a node
  // much broader than itself, so its connector is short and leaves that node's fan.
  const shelves = (): void => {
    const interior = perimeter * o.innerShare;
    const combAt = new Map(combs.map((c) => [c.parent, c]));
    const rowsLen = (rows: Part[]): number => rows.reduce((s, r) => s + r.pitch, 0) + 2 * G;
    const inside = (p: Part): void => {
      const c = combAt.get(p);
      if (c) c.shelf = 1;
      p.children.forEach((k) => { if (!k.isLeaf) inside(k); });
    };
    let rim = 0, inner = 0;
    const assign = (n: Part): void => {
      const broad = leavesOf(n).length;
      let done = false;
      for (const k of n.children) {
        if (k.isLeaf && done) continue;
        const comb = k.isLeaf ? combAt.get(n)! : null;
        if (k.isLeaf) done = true;
        const rows = comb ? comb.rows : leavesOf(k);
        const w = rowsLen(rows);
        const fits = rows.length <= o.pocketMax && broad >= o.pocketRatio * rows.length;
        const behind = inner + w / interior / 2 < rim + w / perimeter / 2;
        if (fits && behind) {
          if (comb) comb.shelf = 1; else inside(k);
          inner += w / interior;
        } else if (comb) {
          rim += w / perimeter;
        } else {
          assign(k);
        }
      }
    };
    assign(hub);
  };
  shelves();

  // --- 4. the rim walk ---
  const rimRows = combs.filter((c) => c.shelf === 0).flatMap((c) => c.rows);
  const rimIndex = new Map<Part, number>(rimRows.map((p, i) => [p, i]));
  const gapWeight = rimRows.map((p, i) => {
    const prev = rimRows[(i + rimRows.length - 1) % rimRows.length];
    if (prev.parent === p.parent) return 0;
    return GAP_BY_PARTING[Math.min(partingDepth(prev, p), GAP_BY_PARTING.length - 1)];
  });

  // An interior comb needs room between the stems either side of it, and they spread
  // from the rim, so the rim opens up where one will go.
  let waiting = 0;
  for (const c of combs) {
    if (c.shelf === 1) { waiting += c.rows.length; continue; }
    gapWeight[rimIndex.get(c.rows[0])!] += waiting * o.pocketGap;
    waiting = 0;
  }
  gapWeight[0] += waiting * o.pocketGap;

  const rim = rimWalk<Part>({
    rows: rimRows,
    gapWeight,
    perimeter,
    index,
    spot: spotAt,
    reach: (a, b) => Math.min(laneLen(combOf.get(a)!, a), laneLen(combOf.get(b)!, b)),
    first: (last, b, squeeze) => Math.min(last.pitch, b.pitch) * squeeze * 0.5,
    need: (a, b, squeeze) => ((a.pitch + b.pitch) / 2) * squeeze - 0.01,
    maxSteps: 60,
    bisections: 24,
  });

  // Centre the richest first-ring branch due east, where the loop starts.
  const richest = hub.children.reduce((a, b) => (leavesOf(b).length > leavesOf(a).length ? b : a));
  const span = leavesOf(richest).filter((p) => rimIndex.has(p));
  const { centres, length: walked } = span.length
    ? rim.centred(rimIndex.get(span[0])!, rimIndex.get(span[span.length - 1])!, 4)
    : rim.centred(0, 0, 0);

  /** Put a leaf so its label's far end (or near end, for an interior row) is on a point. */
  const seatRow = (p: Part, x: number, y: number, tilt: number, right: boolean, end: 'outer' | 'inner'): void => {
    const { ux, uy } = dirOf(tilt, right);
    const half = (p.box.maxY - p.box.minY) / 2;
    const offset = offsetOf(p);
    const len = p.textLen + offset;
    p.tilt = tilt; p.dirX = ux; p.dirY = uy;
    p.box = right ? { minX: 0, maxX: len, minY: -half, maxY: half } : { minX: -len, maxX: 0, minY: -half, maxY: half };
    p.n.labelSide = right ? 'right' : 'left';
    p.n.flipped = false;
    // The text starts `offset` along the spoke from the node (svg.ts, radialOffset).
    const px = end === 'outer' ? x - ux * p.textLen : x, py = end === 'outer' ? y - uy * p.textLen : y;
    let nx = px, ny = py;
    for (let i = 0; i < 3; i++) {
      const r = Math.hypot(nx - hx, ny - hy) || 1;
      nx = px - (offset * (nx - hx)) / r;
      ny = py - (offset * (ny - hy)) / r;
    }
    p.x = p.homeX = nx; p.y = p.homeY = ny;
    p.pinned = true;
  };

  rimRows.forEach((p, i) => {
    const q = spotAt(index(centres[i]));
    seatRow(p, q.x, q.y, q.tilt, q.right, 'outer');
  });

  /** Measure `p` where it stands, its box grown by `pad`. */
  const refresh = (p: Part, pad = 0): void => {
    const q: Boxed = pad ? { box: padBox(p.box, pad), tilt: p.tilt } : p;
    p.wb = worldBox(q, p.x, p.y);
    computeObb(q, p.x, p.y, p);
  };

  // Laned parents continue their leaf's row, wherever that row ended up.
  const seatLane = (c: Comb): void => {
    const p = c.rows[0], par = c.parent;
    const back = o.laneGap + (par.box.maxX - par.box.minX) / 2;
    par.x = par.homeX = p.x - p.dirX * back;
    par.y = par.homeY = p.y - p.dirY * back;
    par.tilt = p.tilt;
    par.pinned = true;
  };
  for (const c of combs) if (c.lane && c.shelf === 0) seatLane(c);

  // --- 5. seats: just far enough in front of the children to fan them ---
  const rayLength = (a: number): number => {
    const dx = Math.cos(a), dy = Math.sin(a);
    const ts: number[] = [];
    if (dx > EPS) ts.push((R - hx) / dx);
    if (dx < -EPS) ts.push((L - hx) / dx);
    if (dy > EPS) ts.push((B - hy) / dy);
    if (dy < -EPS) ts.push((T - hy) / dy);
    return Math.min(...ts);
  };

  const tanFan = Math.tan((o.fanLimitDeg * Math.PI) / 180);
  const seatFor = (p: Part, kids: { x: number; y: number; w: number }[], room = 0): { x: number; y: number } => {
    const total = kids.reduce((s, k) => s + k.w, 0);
    const mx = kids.reduce((s, k) => s + (k.x - hx) * k.w, 0) / total;
    const my = kids.reduce((s, k) => s + (k.y - hy) * k.w, 0) / total;
    const r = Math.hypot(mx, my) || 1;
    const ax = mx / r, ay = my / r;
    const along = kids.map((k) => (k.x - hx) * ax + (k.y - hy) * ay);
    const across = kids.map((k) => -(k.x - hx) * ay + (k.y - hy) * ax);
    const width = Math.max(...across) - Math.min(...across);
    const mid = (Math.max(...across) + Math.min(...across)) / 2;
    const stub = Math.max(o.chord + o.chordPerTier * innerTiers(p), width / (2 * tanFan));
    const floor = hub.n.r + o.hubClearance;
    const reachable = room ? rayLength(Math.atan2(ay, ax)) - room : Infinity;
    const seat = Math.max(floor, Math.min(Math.min(...along) - stub, reachable));
    // Only a nudge: a wide fan that slid this far off its bearing would sweep its
    // children across the neighbouring branches.
    const side = clamp(mid, -seat * 0.2, seat * 0.2);
    return { x: hx + ax * seat - ay * side, y: hy + ay * seat + ax * side };
  };

  // The tree as far as the rim needs it.
  const live = new Set<Part>();
  for (const p of rimRows) for (let q: Part | undefined = p; q; q = q.parent) live.add(q);
  /** A parent of nothing but rows sits back along them, whichever way they run. */
  const seatBehind = (rows: Part[]): { x: number; y: number } => {
    const n = rows.length;
    const ux = rows.reduce((s, r) => s + r.dirX, 0) / n, uy = rows.reduce((s, r) => s + r.dirY, 0) / n;
    const u = Math.hypot(ux, uy) || 1;
    const ax = ux / u, ay = uy / u;
    const across = rows.map((r) => -r.x * ay + r.y * ax);
    const mid = (Math.max(...across) + Math.min(...across)) / 2;
    const width = Math.max(...across) - Math.min(...across);
    const back = Math.min(...rows.map((r) => r.x * ax + r.y * ay)) - Math.max(o.chord, width / (2 * tanFan));
    return { x: ax * back - ay * mid, y: ay * back + ax * mid };
  };
  // A node with a branch inside must leave that branch room beyond it, in front of the
  // rim rows. Otherwise the branch cannot be outward of its own parent.
  const rimDepth = (rimRows.length ? median(rimRows.map((r) => r.textLen)) : 0) + 2 * o.chord;
  const roomFor = (p: Part): number => {
    const inside = p.children.filter((k) => !live.has(k)).flatMap((k) => leavesOf(k));
    return inside.length ? rimDepth + o.beyondParent + o.chord + Math.max(...inside.map((r) => r.textLen)) : 0;
  };
  /** Seat every inner node of `list`, children before parents. */
  const seatUp = (list: Part[], kidsOf: (p: Part) => Part[]): void => {
    const tiers = new Map<Part, number>(list.map((p) => [p, p.isLeaf ? -1 : innerTiers(p)]));
    for (const p of [...list].sort((a, b) => tiers.get(a)! - tiers.get(b)!)) {
      if (p === hub || p.pinned || p.isLeaf) continue;
      const kids = kidsOf(p);
      const room = roomFor(p);
      const s = kids.every((k) => k.isLeaf) && !room
        ? seatBehind(kids)
        : seatFor(p, kids.map((k) => ({ x: k.x, y: k.y, w: leavesOf(k).length })), room);
      p.x = p.homeX = s.x;
      p.y = p.homeY = s.y;
    }
  };
  seatUp([...live], (p) => p.children.filter((k) => live.has(k)));
  const placed: Part[] = [...live].filter((p) => p !== hub);
  const obstacles: Part[] = [];
  if (nw > 0 && nh > 0) {
    // The title block: nothing may be placed over it.
    const notch = makePart(hubNode, { minX: frame.x, minY: frame.y, maxX: L + nw, maxY: T + nh }, 0, true);
    notch.x = 0; notch.y = 0;
    refresh(notch);
    obstacles.push(notch);
  }
  for (const p of placed) refresh(p, p.isLeaf ? o.rowPad : o.labelPad);

  // Everything placed so far, bucketed: interior combs must stay clear of all of it.
  const taken: Part[] = [...placed, ...obstacles];
  const takenGrid = gridOf(taken);
  const takenNear: number[] = [];
  const take = (p: Part): void => { takenGrid.insert(taken.length, p.wb); taken.push(p); };
  const hitsTaken = (a: Part): boolean => {
    for (const j of takenGrid.query(a.wb, takenNear)) {
      const b = taken[j];
      if (a !== b && boxesOverlap(a.wb, b.wb) && obbOverlap(a, b)) return true;
    }
    return false;
  };

  // The wires of that tree, bucketed so a label can ask what runs through it.
  for (const p of live) { p.n.x = p.x; p.n.y = p.y; p.n.tilt = p.tilt; }
  const liveNodes = new Set([...live].map((p) => p.n));
  drawCurves(result, hubNode, liveNodes);
  const CELL = 48;
  const wires = new Map<number, { x: number; y: number }[]>();
  const cellKey = (i: number, j: number): number => (i + 4096) * 8192 + j + 4096;
  const addWire = (q: { x: number; y: number }): void => {
    const k = cellKey(Math.floor(q.x / CELL), Math.floor(q.y / CELL));
    const list = wires.get(k);
    if (list) list.push(q); else wires.set(k, [q]);
  };
  wirePoints(result, hubNode, liveNodes, 10).forEach(addWire);
  /** Does any wire run through this oriented box? */
  const wired = (p: Part): boolean => {
    for (let i = Math.floor(p.wb.minX / CELL); i <= Math.floor(p.wb.maxX / CELL); i++) {
      for (let j = Math.floor(p.wb.minY / CELL); j <= Math.floor(p.wb.maxY / CELL); j++) {
        for (const q of wires.get(cellKey(i, j)) ?? []) {
          const dx = q.x - p.ocx, dy = q.y - p.ocy;
          if (Math.abs(dx * p.ux + dy * p.uy) <= p.hx && Math.abs(-dx * p.uy + dy * p.ux) <= p.hy) return true;
        }
      }
    }
    return false;
  };
  /** Would a straight run from (x, y) to its ancestor cross a wire before getting there? */
  const blocked = (x: number, y: number, to: Part): boolean => {
    const d = Math.hypot(to.x - x, to.y - y);
    for (let s = 12; s < d - o.chord; s += 8) {
      const qx = x + ((to.x - x) * s) / d, qy = y + ((to.y - y) * s) / d;
      for (const q of wires.get(cellKey(Math.floor(qx / CELL), Math.floor(qy / CELL))) ?? []) {
        if (Math.abs(q.x - qx) < 6 && Math.abs(q.y - qy) < 6) return true;
      }
    }
    return false;
  };

  const inside = (p: { wb: Box }): boolean => p.wb.minX >= frame.x + G && p.wb.maxX <= frame.x + frame.w - G && p.wb.minY >= frame.y + G && p.wb.maxY <= frame.y + frame.h - G;

  /** Lay a comb's rows out with their inner ends around (cx, cy). The hand's interior
   *  rows run on from their parent (median 10 degrees off that line, against 21 off any
   *  flow field), with the parent on the hub side: so the comb lies along its radial,
   *  and its parent is seated behind it afterwards. The flow and the nearest placed
   *  ancestor only lean on that. */
  const layComb = (c: Comb, cx: number, cy: number, from: Part): void => {
    const flow = fieldTilt(cx, cy, o.innerFanPower);
    const f = dirOf(flow.tilt, flow.right);
    const away = Math.hypot(cx - from.x, cy - from.y) || 1;
    const out = Math.hypot(cx - hx, cy - hy) || 1;
    const wx = (cx - hx) / out + o.flowWeight * f.ux + (o.awayFromParent * (cx - from.x)) / away;
    const wy = (cy - hy) / out + o.flowWeight * f.uy + (o.awayFromParent * (cy - from.y)) / away;
    const right = wx >= 0;
    const tilt = Math.round(readingAngle(Math.atan2(wy, wx), Math.PI / 2) / ROTATE_BUCKET) * ROTATE_BUCKET;
    const base = dirOf(tilt, right);
    const vx = -base.uy, vy = base.ux; // clockwise on screen
    const total = c.rows.reduce((s, r) => s + r.pitch, 0);
    const radius = Math.max(total / 2 + COMB_ARC_PAD, COMB_ARC_MIN);
    let t = -total / 2;
    c.rows.forEach((p, i) => {
      t += p.pitch / 2;
      const back = (t * t) / (2 * radius);
      const px = snapX(cx + vx * t - base.ux * back), py = snapY(cy + vy * t - base.uy * back);
      const mid = (c.rows.length - 1) / 2;
      const turn = ((i - mid) * o.rowFanDeg * Math.PI) / 180;
      const rowTilt = Math.round((tilt + turn) / ROTATE_BUCKET) * ROTATE_BUCKET;
      seatRow(p, px, py, rowTilt, right, 'inner');
      p.pinned = false;
      t += p.pitch / 2;
    });
  };

  // --- 6. the interior combs ---
  // An interior comb's bearing is its place in tree order: between the rim combs
  // before and after it, shared out when several fall in the same gap.
  const rimPos = new Map<Part, number>(rimRows.map((p, i) => [p, centres[i]]));
  const bearings = new Map<Comb, { mid: number; lo: number; hi: number }>();
  const angleAt = (t: number): number => { const q = at(t); return Math.atan2(q.y - hy, q.x - hx); };
  const onRim = combs.filter((c) => c.shelf === 0);
  for (let i = 0; onRim.length && i < combs.length; i++) {
    if (combs[i].shelf !== 1) continue;
    let j = i;
    while (j < combs.length && combs[j].shelf === 1) j++;
    const before = i > 0 ? combs[i - 1] : onRim[onRim.length - 1];
    const after = j < combs.length ? combs[j] : onRim[0];
    const sa = rimPos.get(before.rows[before.rows.length - 1])! - (i > 0 ? 0 : perimeter);
    const sb = rimPos.get(after.rows[0])! + (j < combs.length ? 0 : perimeter);
    // Angles run the same way as the loop, so unwrap the gap's far end past its near end.
    const lo = angleAt(sa);
    let hi = angleAt(sb);
    while (hi < lo) hi += TAU;
    for (let k = i; k < j; k++) {
      const q = at(sa + ((sb - sa) * (k - i + 1)) / (j - i + 1));
      let mid = Math.atan2(q.y - hy, q.x - hx);
      while (mid < lo) mid += TAU;
      bearings.set(combs[k], { mid, lo, hi });
    }
    i = j - 1;
  }

  const interior = combs.filter((c) => c.shelf === 1);
  let lastAngle = -Infinity;
  for (const c of interior) {
    const { mid, lo, hi } = bearings.get(c) ?? { mid: 0, lo: -Math.PI, hi: Math.PI };
    const nearest = lastAngle === -Infinity ? 0 : Math.round((lastAngle - mid) / TAU) * TAU;
    // Stays between the combs either side of it in tree order, and after the last one.
    const floor = Math.max(lo + nearest, lastAngle + 0.004);
    const ceil = hi + nearest;
    let best: { x: number; y: number; a: number; score: number } | null = null;
    let anchor = c.parent;
    while (!live.has(anchor)) anchor = anchor.parent!;
    const beyond = Math.hypot(anchor.x - hx, anchor.y - hy) + o.beyondParent;
    for (let pass = 0; pass < 3 && !best; pass++) {
      const slack = pass * WEDGE_SLACK;
      for (let k = 0; k <= 48; k++) {
        const a = mid + nearest + (((k + 1) >> 1) * (k % 2 ? 1 : -1) * 2 * Math.PI) / 180;
        if (a < floor - slack || a > ceil + slack) continue;
        const ray = rayLength(a);
        for (let r = ray - 30; r >= Math.max(hub.n.r + o.treeRoom, pass < 2 ? beyond : 0); r -= G) {
          const cx = hx + r * Math.cos(a), cy = hy + r * Math.sin(a);
          layComb(c, cx, cy, anchor);
          const clear = c.rows.every((p) => { refresh(p, o.rowPad); return inside(p) && !hitsTaken(p) && (pass === 2 || !wired(p)); });
          if (!clear) continue;
          if (pass < 2 && blocked(cx, cy, anchor)) continue;
          const score = r / ray - Math.abs(a - mid - nearest);
          if (!best || score > best.score) best = { x: cx, y: cy, a, score };
          break;
        }
      }
    }
    if (best) {
      layComb(c, best.x, best.y, anchor);
      lastAngle = best.a;
    } else {
      const a = mid + nearest, r = (rayLength(a) + hub.n.r + o.treeRoom) / 2;
      layComb(c, hx + r * Math.cos(a), hy + r * Math.sin(a), anchor);
    }
    for (const p of c.rows) {
      p.pinned = true;
      refresh(p, o.rowPad);
      take(p);
    }
    if (c.lane) { seatLane(c); refresh(c.parent, o.labelPad); take(c.parent); }
    // Later combs must stay out of this one's way to its parent too.
    const mx = c.rows.reduce((s, p) => s + p.x, 0) / c.rows.length, my = c.rows.reduce((s, p) => s + p.y, 0) / c.rows.length;
    const d = Math.hypot(anchor.x - mx, anchor.y - my);
    for (let s = 0; s < d; s += 10) addWire({ x: mx + ((anchor.x - mx) * s) / d, y: my + ((anchor.y - my) * s) / d });
  }

  // --- 7. what is left of the tree: subtrees that went wholly inside ---
  seatUp(parts.filter((p) => !live.has(p)), (p) => p.children);

  // --- 8. relax the free labels against everything ---
  const free = parts.filter((p) => !p.pinned);
  const pad = new Map<Part, Part>(parts.map((p) => [p, p.pinned ? p : { ...p, box: padBox(p.box, o.labelPad) }]));
  const everything = [...parts, ...obstacles];
  const indexOf = new Map<Part, number>(everything.map((p, i) => [p, i]));
  // Pinned parts and obstacles do not move while the free labels relax, so they are
  // measured and bucketed once (again after anything moves them: `pinnedMoved`).
  let pinnedMoved = true;
  let fixedGrid = new BoxGrid(1), freeGrid = new BoxGrid(1);
  const obbs = (): void => {
    const all = pinnedMoved;
    pinnedMoved = false;
    for (const p of all ? parts : free) {
      const q = pad.get(p)!;
      q.tilt = p.tilt;
      p.wb = worldBox(q, p.x, p.y);
      computeObb(q, p.x, p.y, p);
    }
    if (all) {
      const cell = gridCellFor(everything.map((p) => p.wb));
      fixedGrid = new BoxGrid(cell);
      freeGrid = new BoxGrid(cell);
      everything.forEach((p, i) => { if (p.pinned) fixedGrid.insert(i, p.wb); });
    }
    freeGrid.clear();
    for (const p of free) freeGrid.insert(indexOf.get(p)!, p.wb);
  };
  const fixedNear: number[] = [], freeNear: number[] = [];
  /** Indices into `everything` whose boxes may touch `b`, in order. */
  const near = (b: Box): number[] =>
    [...fixedGrid.query(b, fixedNear), ...freeGrid.query(b, freeNear)].sort((p, q) => p - q);

  let iterations = 0;
  for (let it = 0; it < o.maxIters; it++) {
    iterations = it + 1;
    obbs();
    let moved = 0;
    const home = o.kHome * (1 - 0.85 * (it / o.maxIters));
    for (const p of free) { p.fx = home * (p.homeX - p.x); p.fy = home * (p.homeY - p.y); }
    for (const a of free) {
      for (const j of near(a.wb)) {
        const b = everything[j];
        if (a === b || !boxesOverlap(a.wb, b.wb)) continue;
        const hit = obbOverlap(a, b);
        if (!hit) continue;
        moved = Math.max(moved, hit.pen);
        const share = b.pinned ? 1 : 0.5;
        a.fx += o.kRep * hit.px * share; a.fy += o.kRep * hit.py * share;
      }
    }
    pushOutward(free, hub, hx, hy, o.tierGap);
    for (const p of free) {
      p.x += clamp(p.fx, -o.maxStep, o.maxStep);
      p.y += clamp(p.fy, -o.maxStep, o.maxStep);
    }
    if (it > 40 && moved < 0.5) break;
  }

  // Forces only slide a label along the gap it is in, so lift any still wedged one
  // out to the nearest clear spot.
  const probe: Collider = { ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0, wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 } };
  const clashes = (p: Part, x: number, y: number): boolean => {
    const q = pad.get(p)!;
    computeObb(q, x, y, probe);
    probe.wb = worldBox(q, x, y);
    if (!inside(probe)) return true;
    return near(probe.wb).some((j) => everything[j] !== p && boxesOverlap(probe.wb, everything[j].wb) && obbOverlap(probe, everything[j]) !== null);
  };
  const lift = (p: Part): boolean => {
    const spot = ringSearch(p.x, p.y, o.searchRadius, (x, y) => !clashes(p, x, y));
    if (!spot) return false;
    p.x = spot.x; p.y = spot.y;
    obbs();
    return true;
  };
  obbs();
  for (const p of free) if (clashes(p, p.x, p.y)) lift(p);
  // Node centres go on the grid too, wherever that stays clear.
  for (const p of free) {
    const x = snapX(p.x), y = snapY(p.y);
    if (!clashes(p, x, y)) { p.x = x; p.y = y; obbs(); }
  }

  // --- write back (same contract as fill.ts) ---
  for (const p of parts) {
    if (p === hub) { p.n.x = hx; p.n.y = hy; p.n.tilt = undefined; continue; }
    p.n.x = p.x;
    p.n.y = p.y;
    p.n.angle = Math.atan2(p.y - hy, p.x - hx);
    const lane = !p.isLeaf && p.children.length === 1 && p.children[0].isLeaf && p.parent !== undefined;
    p.n.tilt = p.isLeaf || lane ? p.tilt : undefined;
    p.n.flipped = false;
  }

  // --- 9. take out what crossings and run-throughs are left ---
  // Whole inside branches, single combs of them, and any node free to move.
  const groups: LayoutNode[][] = [];
  const whole = (p: Part): LayoutNode[] => [p.n, ...p.children.flatMap(whole)];
  for (const p of parts) {
    if (p === hub || live.has(p)) continue;
    if (p.parent && live.has(p.parent)) groups.push(whole(p));
    if (!p.isLeaf && p.children.some((k) => k.isLeaf)) groups.push([p.n, ...p.children.filter((k) => k.isLeaf).map((k) => k.n)]);
  }
  for (const p of parts) if (p !== hub && !p.isLeaf && !p.pinned) groups.push([p.n]);
  untangle(result, hubNode, {
    labels: new Map(parts.filter((p) => p !== hub).map((p) => [p.n, { box: p.box, tilt: p.tilt }])),
    groups,
    bounds: { minX: frame.x + G, minY: frame.y + G, maxX: frame.x + frame.w - G, maxY: frame.y + frame.h - G },
    keepOut: [...obstacles.map((q) => q.box), { minX: hx - hubNode.r - 8, minY: hy - hubNode.r - 8, maxX: hx + hubNode.r + 8, maxY: hy + hubNode.r + 8 }],
    step: G,
  });
  for (const p of parts) { p.x = p.n.x; p.y = p.n.y; }
  pinnedMoved = true;
  // That search will trade a small overlap for a crossing, but overprinted text is
  // worse than either: any label still clearly on another gets lifted off it. This
  // is judged on the bare label boxes, without the padding the relaxation used.
  const bare: Collider[] = parts.map((p) => {
    const c: Collider = { ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0, wb: worldBox(p, p.x, p.y) };
    computeObb(p, p.x, p.y, c);
    return c;
  });
  const bareGrid = gridOf(bare);
  const bareNear: number[] = [];
  for (const p of free) {
    const i = indexOf.get(p)!;
    const real = bare[i];
    const stuck = bareGrid.query(real.wb, bareNear).some((j) => {
      if (j === i || parts[j] === hub || !boxesOverlap(real.wb, bare[j].wb)) return false;
      const hit = obbOverlap(real, bare[j]);
      return hit !== null && hit.pen > o.labelPad;
    });
    if (!stuck) continue;
    obbs();
    if (lift(p)) {
      bareGrid.remove(i, real.wb);
      real.wb = worldBox(p, p.x, p.y);
      computeObb(p, p.x, p.y, real);
      bareGrid.insert(i, real.wb);
    }
  }
  for (const p of parts) {
    if (p === hub) continue;
    p.n.x = p.x; p.n.y = p.y;
    p.n.angle = Math.atan2(p.y - hy, p.x - hx);
  }
  drawCurves(result, hubNode);

  for (const p of parts) { p.wb = worldBox(p, p.x, p.y); computeObb(p, p.x, p.y, p); }
  const overlaps = countObbOverlaps(parts, OVERLAP_TOLERANCE);
  const short = walked > perimeter * 1.02 ? 1 : 0;
  return { ok: overlaps === 0 && !short, placed: nodes.length, overlaps: overlaps + short, iterations };
}
