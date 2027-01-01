// Compact fill: an alternative to `fill.ts` that reshapes the radial layout into
// tight family "blobs" instead of rigid outward-only fans.
//
// The Classic algorithm (fill.ts) keeps each family in a STATIC angular wedge and
// forces strictly-monotonic outward radius, so a big/deep family has nowhere to go
// but a long radial "snake". Compact instead:
//   • stands a family's genera in a column beside it, in the order their species stack,
//   • seeds each family's species as a short, steeply-tilted stacked cluster hugging
//     the family node (not a full-radius fan),
//   • integrates in Cartesian (x, y) so a cluster can curl into a 2-D blob and dip to
//     lower radius / tuck behind a neighbour, and
//   • replaces the hard angular wedge clamp with a SOFT spring (a per-node
//     angular-neighbourhood spring that only mildly discourages a blob from drifting
//     into a neighbour's territory — the "minimize crossings" knob). The outward
//     rule stays hard: after every step a child is pushed back outside its parent.
//
// Positions are mutated in place on the LayoutNodes exactly like fill.ts, so the
// renderer/drag/export need no changes. Since svg.ts draws each connector as an
// independent bezier (no no-crossing rule), a tucked-behind child renders fine.

import type { LayoutNode, LayoutResult, Rank } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import { ladder, rankIndex } from '../taxonomy/ranks';
import type { FillOutcome } from './fill';
import {
  type Box, type Obb, EPS, TWO_PI,
  boundaryDist, boxExtents, boxReach, clamp, clampAnchor, computeObb, containPush, countObbOverlaps, forEachOverlap,
  measureBox, median, readingAngle, worldBox,
} from './geometry';
import { buildParts, findHub, leavesOf } from './tree';

export interface CompactOptions {
  fillFactor: number;
  margin: number;
  maxIters: number;     // cap on the gathering phase
  settleIters: number;  // cap on the settling phase that follows
  settleDecay: number;  // how much of each spring is left after one settling step
  overlapTol: number;
  moveTol: number;
  maxStep: number;
  maxTilt: number;      // radians; cap on |label reading angle|
  // repulsion + containment (shared behaviour with Classic)
  kRep: number;
  kBound: number;
  // backbone (hub → order → family)
  kBackbone: number;    // anchor toward seeded backbone position (annealed)
  monoGap: number;
  orderRingFrac: number;
  familyRingFrac: number;
  familySizePull: number; // pull big families inward to leave stack room
  minBackboneGap: number;
  // blob shape
  kCohesion: number;    // how firmly a blob's members hold their slots beside the family
  stackGapFrac: number; // row spacing as a fraction of label height
  columnGap: number;    // clear connector length either side of a column of genera
  blobGap: number;      // clearance from family edge to first stack row
  blobRadialFrac: number; // slight outward bow of the seeded stack
  // crossings
  kNeighborhood: number; // *** crossing-minimization knob: hold blob near home angle ***
}

export const COMPACT_DEFAULTS: CompactOptions = {
  fillFactor: 1.0,
  margin: 8,
  maxIters: 500,
  settleIters: 1500,
  settleDecay: 0.98,
  overlapTol: 1,
  moveTol: 0.3,
  maxStep: 8,
  maxTilt: Math.PI / 2,
  kRep: 0.5,
  kBound: 0.8,
  kBackbone: 0.04,
  monoGap: 9,
  orderRingFrac: 0.42,
  familyRingFrac: 0.72,
  familySizePull: 0.5,
  minBackboneGap: 24,
  kCohesion: 0.15,
  stackGapFrac: 1.15,
  columnGap: 8,
  blobGap: 8,
  blobRadialFrac: 0.15,
  kNeighborhood: 0.06,
};

interface CP extends Obb {
  n: LayoutNode;
  x: number; y: number;        // world position — the source of truth during relaxation
  rad: number; angle: number;  // derived from (x, y) at the top of each iteration
  tilt: number;
  slotX: number; slotY: number; // place in its blob, from the blob root
  seedX: number; seedY: number; // seeded backbone position (anchor target)
  seedRad: number;
  seedAngle: number;           // home angle for the neighbourhood spring
  pinned: boolean;
  isLeaf: boolean;
  isBackbone: boolean;         // hub / order / [superfamily] / family — anything that is its own blobRoot
  box: Box;
  ext: Box;                    // `box` rotated by `tilt` — the space this node reserves
  parent?: CP;
  children: CP[];
  blobRoot: CP;                // blob-rank node this one clusters around (self for the backbone)
  orderAnc?: CP;               // depth-1 order ancestor
  depth: number;
  fx: number; fy: number;      // Cartesian force accumulator
  wb: Box;                     // world AABB for the current pass
}

interface Blob { root: CP; leaves: CP[]; inter: CP[]; }

function wrapPi(a: number): number {
  return ((a + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
}

const sideOf = (angle: number): LayoutNode['labelSide'] => (Math.cos(angle) >= 0 ? 'right' : 'left');

export function fillFrameCompact(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  opts: Partial<CompactOptions> = {},
): FillOutcome {
  const o = { ...COMPACT_DEFAULTS, ...opts };
  const nodes = result.nodes;
  const hubNode = findHub(nodes);
  if (!hubNode || nodes.length <= 1) return { ok: true, placed: nodes.length, overlaps: 0, iterations: 0 };

  const fcx = frame.x + frame.w / 2;
  const fcy = frame.y + frame.h / 2;
  const halfW = Math.max(1, frame.w / 2 - o.margin);
  const halfH = Math.max(1, frame.h / 2 - o.margin);
  const rect: Box = { minX: fcx - halfW, minY: fcy - halfH, maxX: fcx + halfW, maxY: fcy + halfH };

  // --- build particles ---
  const pmap = buildParts<CP>(nodes, (n) => ({
    n,
    x: 0, y: 0, rad: 0, angle: n.angle, tilt: 0,
    slotX: 0, slotY: 0,
    seedX: 0, seedY: 0, seedRad: 0, seedAngle: n.angle,
    pinned: n === hubNode,
    isLeaf: !(n.node.children && n.node.children.length),
    isBackbone: false,                       // set below
    box: measureBox(handles.nodeEls.get(n.id), n),
    ext: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    children: [],
    blobRoot: undefined as unknown as CP, // set below
    depth: n.depth,
    fx: 0, fy: 0,
    wb: { minX: 0, minY: 0, maxX: 0, maxY: 0 },
    ocx: 0, ocy: 0, ux: 1, uy: 0, hx: 0, hy: 0,
  }));

  // blobRoot = the enclosing BLOB RANK node (usually the family — its species
  // cluster around it), found by rank rather than depth because the optional
  // superfamily tier puts families at depth 2 or 3 depending on the branch.
  // A blob-rank node or anything above it is its own root. A branch below the blob
  // rank with no blob-rank node above it (a genus folded straight onto an order)
  // clusters round its topmost node instead, so it still forms one blob.
  // isBackbone = "is its own blobRoot". orderAnc = the depth-1 ancestor.
  const blobRank = ladder().blob;
  const belowBlob = (r: Rank): boolean => rankIndex(r) > rankIndex(blobRank);
  const findBlobRoot = (p: CP): CP => {
    if (!belowBlob(p.n.rank)) return p;
    let top = p;
    let c: CP | undefined = p.parent;
    while (c && belowBlob(c.n.rank)) { top = c; c = c.parent; }
    return c && c.n.rank === blobRank ? c : top;
  };
  const findOrderAnc = (p: CP): CP | undefined => { let c: CP | undefined = p; while (c && c.depth > 1) c = c.parent; return c && c.depth === 1 ? c : undefined; };
  for (const p of pmap.values()) { p.blobRoot = findBlobRoot(p); p.orderAnc = findOrderAnc(p); p.isBackbone = p.blobRoot === p; }

  // Group each blob's leaf (species) and intermediate (genus/subfamily) members, in tree
  // order: the stack then runs the way the genera do and their connectors stay uncrossed.
  const blobs = new Map<CP, Blob>();
  for (const p of pmap.values()) {
    if (p.isBackbone) blobs.set(p, { root: p, leaves: [], inter: [] });
  }
  for (const p of pmap.values()) {
    if (p.blobRoot === p) continue;            // the family root itself
    const b = blobs.get(p.blobRoot);
    if (!b) continue;
    if (p.isLeaf) b.leaves.push(p); else b.inter.push(p);
  }

  // --- seeding ---
  const hub = pmap.get(hubNode)!;
  hub.x = fcx; hub.y = fcy; hub.seedX = fcx; hub.seedY = fcy; hub.rad = 0;

  // Orders (depth 1) on their ring.
  for (const p of pmap.values()) {
    if (p.depth !== 1) continue;
    const boundary = boundaryDist(p.angle, halfW, halfH);
    p.seedRad = o.fillFactor * o.orderRingFrac * boundary;
    p.seedX = fcx + p.seedRad * Math.cos(p.angle);
    p.seedY = fcy + p.seedRad * Math.sin(p.angle);
    p.x = p.seedX; p.y = p.seedY;
  }

  // Families / depth-2 backbone: radius pulled inward for big families so their
  // stack has outward room and the blob can tuck behind neighbours.
  for (const b of blobs.values()) {
    const fam = b.root;
    if (fam.depth === 0) continue;             // hub isn't a family
    const famAngle = fam.n.angle;
    const boundary = boundaryDist(famAngle, halfW, halfH);
    const heights = b.leaves.map((l) => l.box.maxY - l.box.minY);
    const rowGap = o.stackGapFrac * Math.max(EPS, median(heights) || 15);
    const m = b.leaves.length;
    const stackReach = m > 0 ? (m * rowGap) / 2 : 0;
    // A blob root can BE a first-ring node: the whale poster roots at an order,
    // so its families are the first ring. Those keep the ring radius seeded
    // above — re-seating them would pull them off it — but their species still
    // want stacking and a shared tilt, so fall through instead of skipping.
    // A first-ring node with no stack of its own (every order, on the bird
    // poster) has nothing left to do here.
    const onFirstRing = fam.depth <= 1;
    if (onFirstRing && b.leaves.length === 0) continue;

    // A grouping tier between the first ring and the blob rank — the passerine
    // superfamilies, say — carries no species stack of its own. Seat it on a ring
    // between the two; projectMono keeps its families outside it during relaxation.
    if (!onFirstRing && b.leaves.length === 0 && rankIndex(fam.n.rank) < rankIndex(blobRank)) {
      const rOrderS = fam.orderAnc ? fam.orderAnc.seedRad : o.fillFactor * o.orderRingFrac * boundary;
      const superRingFrac = (o.orderRingFrac + o.familyRingFrac) / 2;
      const rSuper = clamp(o.fillFactor * superRingFrac * boundary, rOrderS + o.minBackboneGap, boundary * 0.9);
      fam.seedRad = rSuper;
      fam.seedX = fcx + rSuper * Math.cos(famAngle);
      fam.seedY = fcy + rSuper * Math.sin(famAngle);
      fam.x = fam.seedX; fam.y = fam.seedY;
      continue;
    }

    if (!onFirstRing) {
      const rOrder = fam.orderAnc ? fam.orderAnc.seedRad : o.fillFactor * o.orderRingFrac * boundary;
      const rFam = clamp(
        o.fillFactor * o.familyRingFrac * boundary - o.familySizePull * stackReach,
        rOrder + o.minBackboneGap,
        boundary * 0.9,
      );
      fam.seedRad = rFam;
      fam.seedX = fcx + rFam * Math.cos(famAngle);
      fam.seedY = fcy + rFam * Math.sin(famAngle);
      fam.x = fam.seedX; fam.y = fam.seedY;
    }

    // Shared leaf tilt so the stack reads as one tilted list.
    const famTilt = readingAngle(famAngle, o.maxTilt);
    const ur = { x: Math.cos(famAngle), y: Math.sin(famAngle) };
    const ut = { x: -Math.sin(famAngle), y: Math.cos(famAngle) };
    const cap = boundary * 0.9;

    // The genera (and subfamilies) in a blob stand in columns between the family and the
    // species, each level with its own species, so their connectors fan out in order.
    const halfOut = (p: CP): number => (Math.abs(ur.x) * (p.box.maxX - p.box.minX) + Math.abs(ur.y) * (p.box.maxY - p.box.minY)) / 2;
    const columns = new Map<number, number>();
    for (const iv of b.inter) columns.set(iv.depth, Math.max(columns.get(iv.depth) ?? 0, halfOut(iv)));
    let edge = columns.size ? halfOut(fam) : fam.n.r;
    for (const [depth, half] of [...columns].sort((a, c) => a[0] - c[0])) {
      columns.set(depth, edge + o.columnGap + half);
      edge += o.columnGap + 2 * half;
    }
    if (columns.size) edge += o.columnGap;

    b.leaves.forEach((leaf, i) => {
      const row = i - (m - 1) / 2;
      let offR = edge + o.blobGap + o.blobRadialFrac * rowGap * Math.abs(row);
      let offT = rowGap * row;
      offR = clamp(offR, -cap, cap);
      offT = clamp(offT, -cap, cap);
      leaf.x = fam.x + ur.x * offR + ut.x * offT;
      leaf.y = fam.y + ur.y * offR + ut.y * offT;
      leaf.tilt = famTilt;
      leaf.seedX = leaf.x; leaf.seedY = leaf.y;
      leaf.seedAngle = Math.atan2(leaf.y - fcy, leaf.x - fcx);
    });

    b.inter.forEach((iv) => {
      const rows = leavesOf(iv);
      const offT = rows.reduce((t, l) => t + (l.x - fam.x) * ut.x + (l.y - fam.y) * ut.y, 0) / rows.length;
      const offR = columns.get(iv.depth)!;
      iv.x = fam.x + ur.x * offR + ut.x * offT; iv.y = fam.y + ur.y * offR + ut.y * offT;
      iv.seedX = iv.x; iv.seedY = iv.y;
      iv.seedAngle = Math.atan2(iv.y - fcy, iv.x - fcx);
    });
    for (const p of [...b.leaves, ...b.inter]) { p.slotX = p.x - fam.x; p.slotY = p.y - fam.y; }
  }

  // Backbone leaves (a species directly under an order → its own blob) keep a
  // spoke-aligned tilt. Tilt is fixed from here on, so each node's rotated box —
  // the space it must be given INSIDE the frame — is computed once here and used
  // to reserve room below, instead of only keeping the anchor inside.
  // So is the side its label runs to: the side the tilt points away from the hub.
  // Reading it off the final position instead would flip a name that had drifted
  // past the vertical into space nobody had reserved for it.
  for (const p of pmap.values()) {
    if (p.isLeaf && !p.pinned) {
      if (p.blobRoot === p) p.tilt = readingAngle(p.n.angle, o.maxTilt);
      const side = sideOf(p.blobRoot.n.angle);
      if (side !== p.n.labelSide) p.box = { ...p.box, minX: -p.box.maxX, maxX: -p.box.minX };
      p.n.labelSide = side;
    }
    p.ext = boxExtents(p);
    p.rad = Math.hypot(p.x - fcx, p.y - fcy);
    p.angle = Math.atan2(p.y - fcy, p.x - fcx);
  }

  // --- relaxation ---
  const parts = [...pmap.values()];
  const free = parts.filter((p) => !p.pinned);
  const warmEnd = Math.floor(o.maxIters * 0.15);

  // Parent-before-child order for the hard monotonic projection.
  const bfsOrder: CP[] = [];
  { const q = [...hub.children]; while (q.length) { const p = q.shift()!; bfsOrder.push(p); for (const c of p.children) q.push(c); } }

  // Hold a node where its whole label box still fits inside the frame, rather
  // than only its anchor — the difference is a label's own length of overhang.
  const clampInside = (p: CP): void => {
    const c = clampAnchor(p.x, p.y, p.ext, rect);
    p.x = c.x; p.y = c.y;
  };

  // Push every node outward until its inner edge clears its parent's outer edge by
  // monoGap. Parent-first, so a single sweep makes radii monotonic down every branch:
  // the tree ALWAYS flows outward — a blob's species can nestle tangentially behind a
  // neighbour, but can never bounce back inside their own parent. Capped at the reach
  // that keeps the label inside, so this pass can never shove one over the trim.
  const projectMono = (): void => {
    for (const p of bfsOrder) {
      const par = p.parent!;
      const parRad = Math.hypot(par.x - fcx, par.y - fcy);
      const rad = Math.hypot(p.x - fcx, p.y - fcy);
      const minR = parRad + par.n.r + o.monoGap + p.n.r;
      if (rad < minR - EPS) {
        const ang = Math.atan2(p.y - fcy, p.x - fcx);
        const nr = Math.min(minR, boxReach(ang, p.ext, rect, fcx, fcy));
        p.x = fcx + nr * Math.cos(ang);
        p.y = fcy + nr * Math.sin(ang);
      }
    }
  };

  // Blob size relative to the median blob — the crossing spring scales with it so
  // SMALL groups roam into the gaps behind big groups while big groups hold their
  // place. Orders (the backbone star) hold their angle firmly regardless.
  const blobLeafCount = new Map<CP, number>();
  for (const b of blobs.values()) blobLeafCount.set(b.root, b.leaves.length);
  const medSize = median([...blobLeafCount.values()].filter((k) => k > 0)) || 1;
  const neighborhoodK = (p: CP): number => {
    if (p.depth <= 1) return o.kNeighborhood * 2;
    const cnt = blobLeafCount.get(p.blobRoot) ?? 1;
    return o.kNeighborhood * clamp(cnt / medSize, 0.25, 2);
  };

  let iterations = 0;
  let stuck = 0;
  let lastInside = false;

  // Two phases. Gathering pulls each blob together until the springs and the
  // repulsion balance, which leaves names overlapping: a balance needs both sides
  // pushing. Settling then lets go of the springs a little at a time until nothing
  // overlaps, so a blob spreads only as far as its own names need.
  let hold = 1;
  let settling = false;
  let settleStart = o.maxIters;

  for (let it = 0; it < settleStart + o.settleIters; it++) {
    iterations = it + 1;
    if (!settling && it >= settleStart) settling = true;
    if (settling) hold *= o.settleDecay;
    const warmup = it < warmEnd;
    const finalPhase = settling || it > o.maxIters * 0.85;
    const kRep = o.kRep + (1 - o.kRep) * (1 - hold);
    const kBound = finalPhase ? Math.max(o.kBound, 1.0) : o.kBound;

    for (const p of parts) {
      p.fx = 0; p.fy = 0;
      p.rad = Math.hypot(p.x - fcx, p.y - fcy);
      p.angle = Math.atan2(p.y - fcy, p.x - fcx);
      p.wb = worldBox(p, p.x, p.y);
      computeObb(p, p.x, p.y, p);
    }

    // (a) family cohesion: hold each member to its slot beside the family.
    for (const b of blobs.values()) {
      const fam = b.root;
      const k = hold * o.kCohesion;
      for (const p of [...b.leaves, ...b.inter]) {
        p.fx += k * (fam.x + p.slotX - p.x);
        p.fy += k * (fam.y + p.slotY - p.y);
      }
    }

    // (b) soft angular-neighbourhood spring (the crossing knob, size-weighted) +
    // (c) RADIAL-only backbone anchor. Anchoring radius (not position) keeps the
    // frame filled while leaving each blob free to slide tangentially into gaps.
    const anneal = hold * (1 - Math.min(1, it / o.maxIters) * 0.7);
    for (const p of free) {
      const err = wrapPi(p.angle - p.seedAngle);
      const fTan = -hold * neighborhoodK(p) * err * p.rad;
      p.fx += fTan * -Math.sin(p.angle);
      p.fy += fTan * Math.cos(p.angle);
      if (p.isBackbone && p.seedRad > 0) {
        const fRad = o.kBackbone * anneal * (p.seedRad - p.rad);
        p.fx += fRad * Math.cos(p.angle);
        p.fy += fRad * Math.sin(p.angle);
      }
    }

    let maxPen = 0, maxOut = 0;
    if (!warmup) {
      // (d) repulsion — uniform grid broad phase, OBB SAT narrow phase.
      forEachOverlap(parts, (i, j, hit) => {
        const A = parts[i], B = parts[j];
        if (hit.pen > maxPen) maxPen = hit.pen;
        const aFree = !A.pinned, bFree = !B.pinned;
        const share = aFree && bFree ? 0.5 : 1;
        if (aFree) { A.fx += kRep * hit.px * share; A.fy += kRep * hit.py * share; }
        if (bFree) { B.fx -= kRep * hit.px * share; B.fy -= kRep * hit.py * share; }
      });

      // (e) containment — push AABBs back inside the frame.
      for (const p of parts) {
        const { px, py } = containPush(p.wb, rect);
        const out = Math.max(Math.abs(px), Math.abs(py));
        if (out > maxOut) maxOut = out;
        if (!p.pinned) { p.fx += kBound * px; p.fy += kBound * py; }
      }
    }

    // integrate (Cartesian), then hold the whole label box inside the frame.
    let maxMove = 0;
    for (const p of free) {
      const dx = clamp(p.fx, -o.maxStep, o.maxStep);
      const dy = clamp(p.fy, -o.maxStep, o.maxStep);
      const bx = p.x, by = p.y;
      p.x += dx; p.y += dy;
      clampInside(p);
      maxMove = Math.max(maxMove, Math.hypot(p.x - bx, p.y - by));
    }

    // enforce strictly-outward flow (parent edge → child edge), parent first
    projectMono();

    lastInside = maxOut <= 0.5;
    if (!warmup && maxPen <= o.overlapTol && lastInside) break;
    if (settling) continue;
    if (maxMove < o.moveTol) { if (++stuck >= 6) settleStart = it + 1; } else stuck = 0;
  }

  // final containment + outward pass so the written-back positions are guaranteed
  // monotonic AND keep every label box inside the frame (projectMono only ever
  // moves a node out as far as its own reach allows).
  for (const p of free) clampInside(p);
  projectMono();

  // --- write back (same contract as fill.ts) ---
  for (const p of parts) {
    if (p.pinned) { p.n.x = fcx; p.n.y = fcy; p.n.tilt = undefined; continue; }
    p.n.x = p.x;
    p.n.y = p.y;
    p.n.angle = Math.atan2(p.y - fcy, p.x - fcx);
    if (!p.isLeaf) p.n.labelSide = sideOf(p.n.angle);
    p.n.tilt = p.isLeaf ? p.tilt : undefined;
  }
  result.cx = fcx;
  result.cy = fcy;

  const overlaps = countOverlaps(parts, o.overlapTol);
  return { ok: overlaps === 0 && lastInside, placed: nodes.length, overlaps, iterations };
}

function countOverlaps(parts: CP[], tol: number): number {
  for (const p of parts) { p.wb = worldBox(p, p.x, p.y); computeObb(p, p.x, p.y, p); }
  return countObbOverlaps(parts, tol);
}
