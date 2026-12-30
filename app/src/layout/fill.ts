// Fill algorithm: reshape the radial layout to fill a crop frame without overlap.
//
// The hub is pinned at the frame center; every other node keeps its structural
// angle but is free to (a) move radially (per-branch "reach"), (b) rotate — but
// rotations are RIGID over the whole subtree and clamped to a static angular
// wedge, so sibling fans never interleave and connector lines never cross, and
// (c) tilt its leaf label toward the spoke to pack tighter. A short force-based
// relaxation removes overlaps and pulls everything inside the frame. Positions
// are mutated in place on the LayoutNodes (the source of truth for render/drag/
// export); the caller re-renders afterwards.

import type { LayoutNode, LayoutResult } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import {
  type Box, EPS, TWO_PI,
  boundaryDist, boxExtents, boxReach, clamp, computeObb, containPush, countObbOverlaps, forEachOverlap, measureBox,
  readingAngle, worldBox,
} from './geometry';
import { buildParts, findHub } from './tree';

export interface FillOptions {
  fillFactor: number;
  margin: number;
  maxIters: number;
  overlapTol: number;
  moveTol: number;
  kAnchor: number;
  kRep: number;
  kBound: number;
  maxStep: number;
  maxTilt: number; // radians; cap on |label reading angle| from horizontal
}

export interface FillOutcome {
  ok: boolean;
  placed: number;
  overlaps: number;
  iterations: number;
}

const DEFAULTS: FillOptions = {
  fillFactor: 1.0,
  margin: 8,
  maxIters: 400,
  overlapTol: 1,
  moveTol: 0.3,
  kAnchor: 0.05,
  kRep: 0.5,
  kBound: 0.8,
  maxStep: 8,
  maxTilt: Math.PI / 2,
};

// Fill seeding knobs (fractions of a per-node "ring step" = boundary / maxDepth).
const STAGGER_FRAC = 0.38;    // sibling fans alternate near/far so they tuck
const SIZE_REACH_FRAC = 0.55; // larger subtrees reach further out (more fan room)
const LEAF_STAGGER_FRAC = 0.5;// leaf labels alternate, scaled by family size
// Minimum clearance from a parent's outer edge to a child's inner edge. Enforced
// every iteration so flow is ALWAYS outward (child never sits inside its parent).
const MONO_GAP = 9;

interface P {
  n: LayoutNode;
  angle: number;
  rad: number;
  tilt: number;
  targetRad: number;
  pinned: boolean;
  isLeaf: boolean;
  box: Box;              // local, unrotated, relative to node center
  ext: Box;              // `box` rotated by `tilt` — the space this node reserves
  parent?: P;
  children: P[];
  subtree: P[];          // includes self
  leafCount: number;     // number of leaves under this node (1 for a leaf)
  depth: number;         // tree depth (hub = 0)
  wMin: number; wMax: number; // static angular wedge (absolute radians)
  fRad: number; fTan: number;
  wb: Box;               // world AABB for the current pass (broad phase + containment)
  ocx: number; ocy: number;   // OBB center (world)
  ux: number; uy: number;     // OBB primary axis (unit), = label tilt direction
  hx: number; hy: number;     // OBB half-extents along the two axes
}

/** Tile the full circle among the hub's children by midpoints (with wrap). */
function circularWedges(children: P[]): void {
  const sorted = [...children].sort((a, b) => a.angle - b.angle);
  const n = sorted.length;
  if (n === 1) { sorted[0].wMin = sorted[0].angle - Math.PI; sorted[0].wMax = sorted[0].angle + Math.PI; return; }
  for (let i = 0; i < n; i++) {
    const a = sorted[i].angle;
    const prev = i === 0 ? sorted[n - 1].angle - TWO_PI : sorted[i - 1].angle;
    const next = i === n - 1 ? sorted[0].angle + TWO_PI : sorted[i + 1].angle;
    sorted[i].wMin = (prev + a) / 2;
    sorted[i].wMax = (a + next) / 2;
  }
}

/** Tile a parent's wedge among its children by midpoints. */
function boundedWedges(parent: P, children: P[]): void {
  const sorted = [...children].sort((a, b) => a.angle - b.angle);
  const n = sorted.length;
  for (let i = 0; i < n; i++) {
    const a = sorted[i].angle;
    let lo = i === 0 ? parent.wMin : (sorted[i - 1].angle + a) / 2;
    let hi = i === n - 1 ? parent.wMax : (a + sorted[i + 1].angle) / 2;
    lo = Math.max(lo, parent.wMin);
    hi = Math.min(hi, parent.wMax);
    if (!(lo <= a && a <= hi)) { lo = a; hi = a; } // defensive: no rotation room
    sorted[i].wMin = lo;
    sorted[i].wMax = hi;
  }
}

export function fillFrame(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  opts: Partial<FillOptions> = {},
): FillOutcome {
  const o = { ...DEFAULTS, ...opts };
  const nodes = result.nodes;
  const hubNode = findHub(nodes);
  if (!hubNode || nodes.length <= 1) return { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 };

  const fcx = frame.x + frame.w / 2;
  const fcy = frame.y + frame.h / 2;
  const halfW = Math.max(1, frame.w / 2 - o.margin);
  const halfH = Math.max(1, frame.h / 2 - o.margin);
  const rect: Box = { minX: fcx - halfW, minY: fcy - halfH, maxX: fcx + halfW, maxY: fcy + halfH };

  const oldCx = result.cx, oldCy = result.cy;

  // --- build particles ---
  let maxRad = 0;
  for (const n of nodes) {
    maxRad = Math.max(maxRad, Math.hypot(n.x - oldCx, n.y - oldCy));
  }
  if (maxRad < EPS) return { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 };

  const pmap = buildParts<P>(nodes, (n) => ({
    n,
    angle: n.angle,
    rad: 0,
    tilt: 0,
    targetRad: 0,
    pinned: n === hubNode,
    isLeaf: !(n.node.children && n.node.children.length),
    box: measureBox(handles.nodeEls.get(n.id), n),
    ext: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    children: [],
    subtree: [],
    leafCount: 0,
    depth: n.depth,
    wMin: n.angle, wMax: n.angle,
    fRad: 0, fTan: 0,
    wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0,
  }));
  const collectSubtree = (p: P): P[] => {
    const out: P[] = [p];
    for (const c of p.children) for (const q of collectSubtree(c)) out.push(q);
    p.subtree = out;
    return out;
  };
  for (const n of nodes) { const p = pmap.get(n)!; if (!p.parent) collectSubtree(p); }
  for (const p of pmap.values()) p.leafCount = p.subtree.reduce((s, q) => s + (q.isLeaf ? 1 : 0), 0);
  let maxDepth = 1;
  for (const p of pmap.values()) maxDepth = Math.max(maxDepth, p.depth);

  // --- static angular wedges (BFS from hub) ---
  const hub = pmap.get(hubNode)!;
  hub.wMin = hub.angle - Math.PI; hub.wMax = hub.angle + Math.PI;
  circularWedges(hub.children);
  const queue: P[] = [...hub.children];
  while (queue.length) {
    const p = queue.shift()!;
    if (p.children.length) { boundedWedges(p, p.children); queue.push(...p.children); }
  }

  // --- leaf tilt + reserved extents ---
  // Tilt is fixed from here on, so each node's rotated box — the space it must
  // be given INSIDE the frame — can be computed once. `safeReach` is the radius
  // at which that whole box still fits; everything below caps radius with it
  // rather than with `boundaryDist`, which only ever kept the anchor inside and
  // let labels hang over the trim by most of their own length.
  for (const p of pmap.values()) {
    p.tilt = !p.pinned && p.isLeaf ? readingAngle(p.angle, o.maxTilt) : 0;
    p.ext = boxExtents(p);
  }
  const safeReach = (p: P): number => boxReach(p.angle, p.ext, rect, fcx, fcy);

  // --- seed radius ---
  // Radius is depth-driven (guarantees a monotonic base: parent ring < child
  // ring), then nudged per-sibling so fans of different sizes tuck at staggered
  // radii instead of piling onto one ring. A hard monotonic projection later
  // makes "always outward" exact regardless of what relaxation does.
  // Each node's place among its siblings, sorted by angle, and the biggest sibling.
  const sibIndex = new Map<P, number>();
  const sibMaxLeaf = new Map<P, number>();
  for (const par of pmap.values()) {
    if (!par.children.length) continue;
    const sibs = [...par.children].sort((a, b) => a.angle - b.angle);
    const maxLeaf = sibs.reduce((m, s) => Math.max(m, s.leafCount), 1);
    sibs.forEach((s, i) => { sibIndex.set(s, i); sibMaxLeaf.set(s, maxLeaf); });
  }
  for (const n of nodes) {
    const p = pmap.get(n)!;
    if (p.pinned) { p.rad = 0; continue; }
    // Ring spacing keys off the anchor boundary so rings stay even; only the cap
    // below is label-aware, so one long name shortens its own spoke, not the ring.
    const boundary = boundaryDist(p.angle, halfW, halfH);
    const ringStep = boundary / maxDepth;
    let target = o.fillFactor * (p.depth / maxDepth) * boundary;

    const idx = sibIndex.get(p) ?? -1;
    const maxSibLeaf = sibMaxLeaf.get(p) ?? 1;

    if (!p.isLeaf && p.parent) {
      // Internal (family/genus): alternate + push bigger subtrees further out so
      // their species fans get more radial room and sibling fans nest cleanly.
      const alt = (idx % 2) * STAGGER_FRAC * ringStep;
      const sizeFrac = p.leafCount / maxSibLeaf;
      target += alt + sizeFrac * SIZE_REACH_FRAC * ringStep;
    } else if (p.isLeaf && p.parent) {
      // Leaves: alternate label radius, more aggressively in bigger families.
      const heavy = Math.min(1, p.parent.children.length / 10);
      target += (idx % 2) * LEAF_STAGGER_FRAC * ringStep * heavy;
      // Ensure enough arc room that stacked sibling labels don't collide.
      const labelH = Math.max(EPS, p.box.maxY - p.box.minY);
      const windowW = Math.max(EPS, p.wMax - p.wMin);
      target = Math.max(target, 1.1 * labelH / windowW);
    }

    p.targetRad = Math.min(target, safeReach(p));
    p.rad = p.targetRad;
  }

  // --- relaxation ---
  const parts = [...pmap.values()];
  const free = parts.filter((p) => !p.pinned);
  const bfsOrder = [...hub.children];
  { const q = [...hub.children]; while (q.length) { const p = q.shift()!; for (const c of p.children) { bfsOrder.push(c); q.push(c); } } }

  let iterations = 0;
  let stuck = 0;
  let lastInside = false;

  for (let it = 0; it < o.maxIters; it++) {
    iterations = it + 1;
    const finalPhase = it > o.maxIters * 0.85;
    const kBound = finalPhase ? Math.max(o.kBound, 1.0) : o.kBound;

    for (const p of parts) {
      p.fRad = 0; p.fTan = 0;
      const cx = fcx + p.rad * Math.cos(p.angle);
      const cy = fcy + p.rad * Math.sin(p.angle);
      p.wb = worldBox(p, cx, cy);
      computeObb(p, cx, cy, p);
    }

    // anchor toward the seeded reach, annealed down so repulsion wins late
    const anneal = 1 - (it / o.maxIters) * 0.7;
    for (const p of free) p.fRad += o.kAnchor * anneal * (p.targetRad - p.rad);

    // repulsion (uniform grid broad phase, OBB narrow phase)
    let maxPen = 0;
    forEachOverlap(parts, (i, j, hit) => {
      const A = parts[i], B = parts[j];
      if (hit.pen > maxPen) maxPen = hit.pen;
      const aFree = !A.pinned, bFree = !B.pinned;
      const share = aFree && bFree ? 0.5 : 1;
      if (aFree) addForce(A, o.kRep * hit.px * share, o.kRep * hit.py * share);
      if (bFree) addForce(B, -o.kRep * hit.px * share, -o.kRep * hit.py * share);
    });

    // containment
    let maxOut = 0;
    for (const p of parts) {
      const { px, py } = containPush(p.wb, rect);
      const out = Math.max(Math.abs(px), Math.abs(py));
      if (out > maxOut) maxOut = out;
      if (!p.pinned) addForce(p, kBound * px, kBound * py);
    }

    // integrate radius
    let maxMove = 0;
    for (const p of free) {
      const before = p.rad;
      p.rad = Math.max(0, p.rad + clamp(p.fRad, -o.maxStep, o.maxStep));
      p.rad = Math.min(p.rad, safeReach(p));
      maxMove = Math.max(maxMove, Math.abs(p.rad - before));
    }

    // enforce strictly-outward flow (parent edge -> child edge), parent first
    projectMonotonic(bfsOrder, safeReach);

    // integrate angle as rigid, wedge-clamped subtree rotations (parent first)
    for (const p of bfsOrder) {
      if (p.rad < 1) continue;
      const maxAng = o.maxStep / Math.max(p.rad, 1);
      let d = clamp(p.fTan / p.rad, -maxAng, maxAng);
      let posClear = Infinity, negClear = Infinity;
      for (const s of p.subtree) {
        posClear = Math.min(posClear, s.wMax - s.angle);
        negClear = Math.min(negClear, s.angle - s.wMin);
      }
      d = clamp(d, -negClear, posClear);
      if (Math.abs(d) < EPS) continue;
      for (const s of p.subtree) s.angle += d;
      maxMove = Math.max(maxMove, Math.abs(d) * p.rad);
    }

    lastInside = maxOut <= 0.5;
    if (maxPen <= o.overlapTol && lastInside) break;
    if (maxMove < o.moveTol) { if (++stuck >= 6) break; } else stuck = 0;
  }

  // The last iteration rotates subtrees AFTER clamping radius, and a swept node
  // meets the frame edge at a different distance — so re-clamp before the final
  // outward pass. Both respect `safeReach`, so the written-back radii are
  // guaranteed monotonic AND keep every label box inside the frame.
  for (const p of free) p.rad = Math.min(p.rad, safeReach(p));
  projectMonotonic(bfsOrder, safeReach);

  // --- write back ---
  for (const p of parts) {
    if (p.pinned) { p.n.x = fcx; p.n.y = fcy; p.n.tilt = undefined; continue; }
    p.n.x = fcx + p.rad * Math.cos(p.angle);
    p.n.y = fcy + p.rad * Math.sin(p.angle);
    p.n.angle = p.angle;
    p.n.labelSide = Math.cos(p.angle) >= 0 ? 'right' : 'left';
    p.n.tilt = p.isLeaf ? p.tilt : undefined;
  }
  result.cx = fcx;
  result.cy = fcy;

  const overlaps = countOverlaps(parts, fcx, fcy, o.overlapTol);
  return { ok: overlaps === 0 && lastInside, placed: nodes.length, overlaps, iterations };
}

/**
 * Push every node outward until its inner edge clears its parent's outer edge
 * by MONO_GAP. Processed parent-before-child (bfsOrder), so a single sweep makes
 * radii monotonic down every branch: the layout always flows outward, and a
 * child can never bounce back inside its parent. Capped at `reachOf` — the
 * radius that still keeps the node's whole label box inside the frame — so this
 * pass can never be the thing that shoves a label over the trim.
 */
function projectMonotonic(bfsOrder: P[], reachOf: (p: P) => number): void {
  for (const p of bfsOrder) {
    const par = p.parent;
    if (!par) continue;
    const minR = par.rad + par.n.r + MONO_GAP + p.n.r;
    if (p.rad < minR) p.rad = Math.min(minR, reachOf(p));
  }
}

function addForce(p: P, px: number, py: number): void {
  const c = Math.cos(p.angle), s = Math.sin(p.angle);
  p.fRad += px * c + py * s;
  p.fTan += -px * s + py * c;
}

function countOverlaps(parts: P[], fcx: number, fcy: number, tol: number): number {
  for (const p of parts) {
    const cx = fcx + p.rad * Math.cos(p.angle);
    const cy = fcy + p.rad * Math.sin(p.angle);
    p.wb = worldBox(p, cx, cy);
    computeObb(p, cx, cy, p);
  }
  return countObbOverlaps(parts, tol);
}
