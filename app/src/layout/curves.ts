// Connector shapes measured off a poster laid out by hand (the author's Pacific
// Northwest birds, 358 hand-pulled curves). A connector there is not drawn on its own:
// it is one stretch of a branch, and the branch is what reads.
//
//   - Every node but the hub has one stem direction. All its children leave along it (their start
//     tangents agree to within ~5° while their chords spread 10–80°), so a family
//     leaves its parent as one stroke and only then fans out.
//   - The connector arriving at a node comes in along that same stem, so the curve
//     carries straight through the label (median 10° kink).
//   - A connector arriving at a leaf comes in along the label's baseline (median 4°).
//   - The stem is 0.35 of the way from the leaf-weighted centre of the children to the
//     outward radial: this reproduces the hand's start tangents to a median 6.5°.
//   - Handles are ~0.5 of the chord at the source and ~0.4 at the target, which is
//     what makes most of them gentle S-curves.
//
// The result lands on `link.curve`, exactly where a hand edit is stored, so the curves
// follow dragged nodes and can be pulled about afterwards.

import type { LayoutLink, LayoutNode, LayoutResult } from '../types';
import { hubAnchors, type LinkControls, pointToRel, ROTATE_BUCKET_DEG } from '../render/svg';
import { labelBaselineAngle } from './geometry';

const RADIAL_WEIGHT = 0.35;
const SOURCE_HANDLE = 0.5;
const TARGET_HANDLE = 0.4;
/** A spoke leaves the hub's rim more briefly than a branch leaves a node. */
const HUB_HANDLE = 0.34;
/** Handles shorten for a child that leaves well off the stem: a full-length handle
 *  there would swing out and back instead of turning. */
const SIDEWAYS_SHORTEN = 0.5;

interface Vec { x: number; y: number; }

const unit = (x: number, y: number): Vec => {
  const r = Math.hypot(x, y) || 1;
  return { x: x / r, y: y / r };
};

function leafCounts(result: LayoutResult): Map<LayoutNode, number> {
  const counts = new Map<LayoutNode, number>();
  // Pre-order, so walking backward sees every child before its parent.
  for (let i = result.nodes.length - 1; i >= 0; i--) {
    const n = result.nodes[i];
    const own = counts.get(n) ?? 1;
    counts.set(n, own);
    if (n.parent) counts.set(n.parent, (counts.get(n.parent) ?? 0) + own);
  }
  return counts;
}

/** The way a leaf's label runs, away from its parent. */
function baseline(n: LayoutNode, from: Vec): Vec {
  const a = labelBaselineAngle(n, ROTATE_BUCKET_DEG) ?? 0;
  const u = { x: Math.cos(a), y: Math.sin(a) };
  return u.x * (n.x - from.x) + u.y * (n.y - from.y) >= 0 ? u : { x: -u.x, y: -u.y };
}

export interface Shaper {
  /** The connector's cubic as things stand, or null when its ends coincide. */
  controls(lk: LayoutLink): LinkControls | null;
  /** Call after a first-ring node moves: the hub's anchors go by angle. */
  respread(): void;
  /** Run `work`, which moves nothing: what siblings share is then worked out once. */
  still(work: () => void): void;
}

/** Works out connectors from the nodes' current positions, so a search can move a node
 *  and reshape just the links it touches. With `live`, only the links among those nodes.
 *  With `peel`, siblings leave their shared stem from the outside in, so one further
 *  round never rides it past a nearer one and has to cross back. */
export function makeShaper(result: LayoutResult, hub: LayoutNode, live?: Set<LayoutNode>, peel = false): Shaper {
  const counts = leafCounts(result);
  const kids = new Map<LayoutNode, LayoutNode[]>();
  for (const n of result.nodes) {
    if (!n.parent || (live && !live.has(n))) continue;
    if (!kids.has(n.parent)) kids.set(n.parent, []);
    kids.get(n.parent)!.push(n);
  }
  const spokes = result.links.filter((lk) => lk.source === hub && (!live || live.has(lk.target)));
  let anchors = hubAnchors(hub, spokes);

  const stems = new Map<LayoutNode, Vec | null>();
  const fans = new Map<LayoutNode, { k: LayoutNode; turn: number; handle: number }[]>();
  let holding = false;

  /** A node's stem: the one direction it is entered and left by. */
  const stemOf = (n: LayoutNode): Vec | null => {
    if (!holding) return stemNow(n);
    let v = stems.get(n);
    if (v === undefined) { v = stemNow(n); stems.set(n, v); }
    return v;
  };
  const stemNow = (n: LayoutNode): Vec | null => {
    const ch = kids.get(n);
    if (!ch || n === hub) return null;
    let mx = 0, my = 0, total = 0;
    for (const c of ch) { const w = counts.get(c)!; mx += c.x * w; my += c.y * w; total += w; }
    const toKids = unit(mx / total - n.x, my / total - n.y);
    const radial = unit(n.x - hub.x, n.y - hub.y);
    return unit(
      RADIAL_WEIGHT * radial.x + (1 - RADIAL_WEIGHT) * toKids.x,
      RADIAL_WEIGHT * radial.y + (1 - RADIAL_WEIGHT) * toKids.y,
    );
  };

  /** Length of the source handle of a connector running (dx, dy) off a stem along `out`. */
  const sourceHandle = (out: Vec, dx: number, dy: number, len: number, share: number): number => {
    const dot = (out.x * dx + out.y * dy) / len;
    const off = Math.acos(Math.max(-1, Math.min(1, dot))) / (Math.PI / 2);
    return share * (1 - SIDEWAYS_SHORTEN * Math.min(1, off) ** 2) * len;
  };
  /** The shortest handle among siblings on `t`'s side of the stem and nearer to it. */
  const peeled = (s: LayoutNode, t: LayoutNode, out: Vec, own: number): number => {
    let fan = holding ? fans.get(s) : undefined;
    if (!fan) {
      // Each sibling's angle off the stem and the handle it would have by itself.
      fan = (kids.get(s) ?? []).map((k) => {
        const x = k.x - s.x, y = k.y - s.y, len = Math.hypot(x, y);
        return { k, turn: Math.atan2(out.x * y - out.y * x, out.x * x + out.y * y), handle: len >= 1 ? sourceHandle(out, x, y, len, SOURCE_HANDLE) : Infinity };
      });
      if (holding) fans.set(s, fan);
    }
    const mine = fan.find((f) => f.k === t)!.turn;
    let h = own;
    for (const { turn, handle } of fan) if (turn * mine > 0 && Math.abs(turn) < Math.abs(mine)) h = Math.min(h, handle);
    return h;
  };

  return {
    respread: () => { anchors = hubAnchors(hub, spokes); },
    still: (work) => {
      stems.clear(); fans.clear();
      holding = true;
      work();
      holding = false;
    },
    controls: (lk) => {
      const s = anchors.get(lk.id) ?? lk.source;
      const t = lk.target;
      const dx = t.x - s.x, dy = t.y - s.y;
      const len = Math.hypot(dx, dy);
      if (len < 1) return null;

      // The hub's anchors are evenly spaced, so a spoke may start well round from its
      // target: it leaves between the radial and the chord rather than arcing there.
      const radial = unit(s.x - hub.x, s.y - hub.y);
      const rim = lk.source === hub ? unit(radial.x + dx / len, radial.y + dy / len) : null;
      const out = rim ?? stemOf(lk.source) ?? unit(dx, dy);
      const into = stemOf(t) ?? baseline(t, s);

      let h0 = sourceHandle(out, dx, dy, len, rim ? HUB_HANDLE : SOURCE_HANDLE);
      if (peel && !rim) h0 = peeled(lk.source, t, out, h0);
      const h1 = TARGET_HANDLE * len;
      return {
        sx: s.x, sy: s.y,
        c1x: s.x + out.x * h0, c1y: s.y + out.y * h0,
        c2x: t.x - into.x * h1, c2y: t.y - into.y * h1,
        tx: t.x, ty: t.y,
      };
    },
  };
}

/** Give every connector its branch shape, replacing any curve it had. With `live`,
 *  only the links among those nodes, for a tree still being built. */
export function drawCurves(result: LayoutResult, hub: LayoutNode, live?: Set<LayoutNode>, peel = false): void {
  const shaper = makeShaper(result, hub, live, peel);
  for (const lk of result.links) {
    if (live && !live.has(lk.target)) continue;
    const k = shaper.controls(lk);
    if (!k) { lk.curve = undefined; continue; }
    const dx = k.tx - k.sx, dy = k.ty - k.sy;
    lk.curve = { c1: pointToRel(k.c1x, k.c1y, k.sx, k.sy, dx, dy), c2: pointToRel(k.c2x, k.c2y, k.sx, k.sy, dx, dy) };
  }
}

/** The point at `t` along a connector's cubic, written into `out`. */
export function cubicAt(k: LinkControls, t: number, out: { x: number; y: number }): void {
  const m = 1 - t;
  const a = m * m * m, b = 3 * m * m * t, c = 3 * m * t * t, d = t * t * t;
  out.x = a * k.sx + b * k.c1x + c * k.c2x + d * k.tx;
  out.y = a * k.sy + b * k.c1y + c * k.c2y + d * k.ty;
}

/** Points roughly `step` apart along the links among `live` nodes. */
export function wirePoints(result: LayoutResult, hub: LayoutNode, live: Set<LayoutNode>, step: number): { x: number; y: number }[] {
  const shaper = makeShaper(result, hub, live, true);
  const out: { x: number; y: number }[] = [];
  for (const lk of result.links) {
    if (!live.has(lk.target)) continue;
    const k = shaper.controls(lk);
    if (!k) continue;
    const n = Math.max(2, Math.ceil(Math.hypot(k.tx - k.sx, k.ty - k.sy) * 1.3 / step));
    for (let i = 0; i <= n; i++) {
      const q = { x: 0, y: 0 };
      cubicAt(k, i / n, q);
      out.push(q);
    }
  }
  return out;
}

/** How far a connector comes back towards `hub` after having been further out: 0 for one
 *  that only ever flows outward. */
export function retreat(k: LinkControls, hub: { x: number; y: number }, samples: number): number {
  const q = { x: 0, y: 0 };
  let far = 0, lost = 0;
  for (let i = 0; i <= samples; i++) {
    cubicAt(k, i / samples, q);
    const r = Math.hypot(q.x - hub.x, q.y - hub.y);
    if (r > far) far = r; else if (far - r > lost) lost = far - r;
  }
  return lost;
}

/** Less retreat than this does not show. */
export const RETREAT_SLACK = 3;
