// Where a branch's label sits in front of its children, on the rim (`perimeter.ts`) and
// in a nested branch (`nest.ts`). In the hand-tuned poster no node is seated by
// rank: each is just far enough in front of its children to fan them out. So a small
// order runs a long spoke and branches late, and a big one splits close to the hub.

import { type Box, EPS, clamp } from './geometry';

export interface SeatOptions {
  /** The hub's centre, and the closest to it that any node may sit. */
  hx: number; hy: number;
  floor: number;
  /** What the labels stay inside. */
  rect: Box;
  /** Children are fanned no wider than this either side of their parent. */
  fanLimitDeg: number;
  /** Shortest chord to a child, plus this much per tier the node stands above its leaves. */
  chord: number;
  chordPerTier: number;
}

export interface Point { x: number; y: number; }
/** A leaf's row: its inner end, and the way it runs out from there. */
export interface Row extends Point { dirX: number; dirY: number; }

export interface Seater {
  /** Distance from the hub to the edge of `rect` along angle `a`. */
  rayLength(a: number): number;
  /** In front of `kids` (`w`: how many leaves each carries), `tiers` above its leaves.
   *  `room` is kept clear between the seat and the edge. */
  front(kids: (Point & { w: number })[], tiers: number, room?: number): Point;
  /** Back along `rows`, whichever way they run: for a parent of nothing but rows. */
  behind(rows: Row[]): Point;
}

export function makeSeater(o: SeatOptions): Seater {
  const { hx, hy, rect, chord } = o;
  const tanFan = Math.tan((o.fanLimitDeg * Math.PI) / 180);

  const rayLength = (a: number): number => {
    const dx = Math.cos(a), dy = Math.sin(a);
    const ts: number[] = [];
    if (dx > EPS) ts.push((rect.maxX - hx) / dx);
    if (dx < -EPS) ts.push((rect.minX - hx) / dx);
    if (dy > EPS) ts.push((rect.maxY - hy) / dy);
    if (dy < -EPS) ts.push((rect.minY - hy) / dy);
    return Math.min(...ts);
  };

  return {
    rayLength,
    front: (kids, tiers, room = 0) => {
      const total = kids.reduce((s, k) => s + k.w, 0);
      const mx = kids.reduce((s, k) => s + (k.x - hx) * k.w, 0) / total;
      const my = kids.reduce((s, k) => s + (k.y - hy) * k.w, 0) / total;
      const r = Math.hypot(mx, my) || 1;
      const ax = mx / r, ay = my / r;
      const along = kids.map((k) => (k.x - hx) * ax + (k.y - hy) * ay);
      const across = kids.map((k) => -(k.x - hx) * ay + (k.y - hy) * ax);
      const width = Math.max(...across) - Math.min(...across);
      const mid = (Math.max(...across) + Math.min(...across)) / 2;
      const stub = Math.max(chord + o.chordPerTier * tiers, width / (2 * tanFan));
      const reachable = room ? rayLength(Math.atan2(ay, ax)) - room : Infinity;
      const seat = Math.max(o.floor, Math.min(Math.min(...along) - stub, reachable));
      // Only a nudge: a wide fan that slid this far off its bearing would sweep its
      // children across the neighbouring branches.
      const side = clamp(mid, -seat * 0.2, seat * 0.2);
      return { x: hx + ax * seat - ay * side, y: hy + ay * seat + ax * side };
    },
    behind: (rows) => {
      const n = rows.length;
      const ux = rows.reduce((s, r) => s + r.dirX, 0) / n, uy = rows.reduce((s, r) => s + r.dirY, 0) / n;
      const u = Math.hypot(ux, uy) || 1;
      const ax = ux / u, ay = uy / u;
      const across = rows.map((r) => -r.x * ay + r.y * ax);
      const mid = (Math.max(...across) + Math.min(...across)) / 2;
      const width = Math.max(...across) - Math.min(...across);
      const back = Math.min(...rows.map((r) => r.x * ax + r.y * ay)) - Math.max(chord, width / (2 * tanFan));
      return { x: ax * back - ay * mid, y: ay * back + ax * mid };
    },
  };
}
