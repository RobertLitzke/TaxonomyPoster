// The rim walk behind the Perimeter and Drawn fills: the frame as one closed loop, the direction field that turns label rows round it, the walk that spaces
// rows along it, and the small relaxation helpers both finish with.

import { ROTATE_BUCKET_DEG } from '../render/svg';
import { type Box, EPS, readingAngle } from './geometry';

/** Spare-length weight between neighbouring rows, by the depth at which their
 *  branches part: no gap inside a parent, the widest across the hub. */
export const GAP_BY_PARTING = [6, 4, 2.5, 1.5, 1];

/** How many rows back the walk checks a new row's clearance. */
export const LOOK_BACK = 4;

/** Spacing of the samples round the loop. */
export const LOOP_STEP = 2;

/** Label rotations snap to this many radians, as svg.ts draws them. */
export const ROTATE_BUCKET = (ROTATE_BUCKET_DEG * Math.PI) / 180;

export interface LoopPoint { x: number; y: number; nx: number; ny: number; }

/** Where a row lands on the loop and which way it runs: `ux, uy` point from its
 *  pivot out towards the frame. */
export interface Spot { x: number; y: number; ux: number; uy: number; }

/** Polyline through `corners` with each corner rounded by a quadratic curve. */
export function roundedLoop(corners: { x: number; y: number }[], radius: number): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  const n = corners.length;
  for (let i = 0; i < n; i++) {
    const v = corners[i], a = corners[(i + n - 1) % n], b = corners[(i + 1) % n];
    const la = Math.hypot(a.x - v.x, a.y - v.y), lb = Math.hypot(b.x - v.x, b.y - v.y);
    // A corner sitting on its neighbour (a frame no wider than its margins) has no
    // direction to round towards.
    if (la < EPS || lb < EPS) { out.push({ x: v.x, y: v.y }); continue; }
    const r = Math.min(radius, la / 2, lb / 2);
    const p0 = { x: v.x + ((a.x - v.x) / la) * r, y: v.y + ((a.y - v.y) / la) * r };
    const p1 = { x: v.x + ((b.x - v.x) / lb) * r, y: v.y + ((b.y - v.y) / lb) * r };
    for (let k = 0; k <= 12; k++) {
      const t = k / 12, m = 1 - t;
      out.push({ x: m * m * p0.x + 2 * m * t * v.x + t * t * p1.x, y: m * m * p0.y + 2 * m * t * v.y + t * t * p1.y });
    }
  }
  return out;
}

/** Evenly-spaced samples round a closed clockwise polyline, each with its outward
 *  normal, starting at the sample nearest (startX, startY). */
export function resampleLoop(poly: { x: number; y: number }[], step: number, startX: number, startY: number): LoopPoint[] {
  const pts: { x: number; y: number }[] = [];
  let carry = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let d = carry;
    while (d < len) {
      pts.push({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
      d += step;
    }
    carry = d - len;
  }
  if (!pts.length) pts.push({ x: startX, y: startY });
  const n = pts.length;
  const samples = pts.map((p, i) => {
    const prev = pts[(i + n - 3) % n], next = pts[(i + 3) % n];
    const dx = next.x - prev.x, dy = next.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    return { x: p.x, y: p.y, nx: dy / len, ny: -dx / len }; // clockwise on screen: outward is to the left
  });
  let start = 0, best = Infinity;
  samples.forEach((p, i) => {
    const d = Math.hypot(p.x - startX, p.y - startY);
    if (d < best) { best = d; start = i; }
  });
  return [...samples.slice(start), ...samples.slice(0, start)];
}

/** `rect` widened to at least 2 units on each axis, about the frame centre, so a frame
 *  no bigger than its margins still yields a loop instead of NaN. */
export function usableRect(rect: Box, cx: number, cy: number): Box {
  const r = { ...rect };
  if (!(r.maxX - r.minX >= 2)) { r.minX = cx - 1; r.maxX = cx + 1; }
  if (!(r.maxY - r.minY >= 2)) { r.minY = cy - 1; r.maxY = cy + 1; }
  return r;
}

export interface FrameLoop {
  loop: LoopPoint[];
  /** Length round the loop. */
  perimeter: number;
  /** Index of the sample at loop position `s` (any real; wraps). */
  index(s: number): number;
}

/** The frame as one clockwise loop starting due east of the centre: a rounded
 *  rectangle, notched at the top left when the title block needs the corner. */
export function frameLoop(rect: Box, notchW: number, notchH: number, cornerRadius: number, cy: number): FrameLoop {
  const { minX: L, minY: T, maxX: R, maxY: B } = rect;
  const notched = notchW > 0 && notchH > 0 && notchW < R - L && notchH < B - T;
  const corners = notched
    ? [{ x: R, y: B }, { x: L, y: B }, { x: L, y: T + notchH }, { x: L + notchW, y: T + notchH }, { x: L + notchW, y: T }, { x: R, y: T }]
    : [{ x: R, y: B }, { x: L, y: B }, { x: L, y: T }, { x: R, y: T }];
  const loop = resampleLoop(roundedLoop(corners, cornerRadius), LOOP_STEP, R, cy);
  const perimeter = loop.length * LOOP_STEP;
  return {
    loop,
    perimeter,
    index: (s) => Math.floor((((s % perimeter) + perimeter) % perimeter) / LOOP_STEP) % loop.length,
  };
}

/**
 * The direction field rows follow: the gradient of a superellipse of exponent `power`
 * centred on (cx, cy), snapped to the rotation buckets. Higher powers keep rows square
 * to the edge for longer and turn them later. `right` says which way the label reads.
 */
export function fieldDir(
  x: number, y: number, cx: number, cy: number, halfW: number, halfH: number, power: number,
): { tilt: number; right: boolean; ux: number; uy: number } {
  const u = Math.abs(x - cx) / halfW, v = Math.abs(y - cy) / halfH;
  const dx = (Math.sign(x - cx) * u ** (power - 1)) / halfW;
  const dy = (Math.sign(y - cy) * v ** (power - 1)) / halfH;
  const tilt = Math.round(readingAngle(Math.atan2(dy, dx), Math.PI / 2) / ROTATE_BUCKET) * ROTATE_BUCKET;
  const right = dx >= 0;
  return { tilt, right, ...dirOf(tilt, right) };
}

/** How fast rows at the top and bottom turn with distance along the edge, and how late
 *  rows at the sides do. */
const LEAN_ALONG = 1.1;
const LEAN_SIDE = 5;

/**
 * The direction field of a hand-tuned sheet: rows at the sides stay flat, and rows along
 * the top and bottom lean outward in proportion to how far along the edge they are, by up
 * to `lean` * 45 degrees at the corners. Distances are measured from (cx, cy), the hub,
 * to each side of `rect`, so only the rows right above and below the hub stand upright.
 */
export function leanDir(x: number, y: number, cx: number, cy: number, rect: Box, lean: number): ReturnType<typeof fieldDir> {
  const u = Math.abs(x - cx) / (x < cx ? cx - rect.minX : rect.maxX - cx);
  const v = Math.abs(y - cy) / (y < cy ? cy - rect.minY : rect.maxY - cy);
  // On a side edge (u = 1) the lean counts in full however little of it the top gets.
  const across = Math.max(lean * u ** LEAN_ALONG, u ** 24);
  const dx = Math.sign(x - cx) * across, dy = Math.sign(y - cy) * v ** LEAN_SIDE;
  const tilt = Math.round(readingAngle(Math.atan2(dy, dx), Math.PI / 2) / ROTATE_BUCKET) * ROTATE_BUCKET;
  const right = dx >= 0;
  return { tilt, right, ...dirOf(tilt, right) };
}

/** Unit vector a label at `tilt` runs along, pointing from its pivot to its far end. */
export function dirOf(tilt: number, right: boolean): { ux: number; uy: number } {
  const sign = right ? 1 : -1;
  return { ux: sign * Math.cos(tilt), uy: sign * Math.sin(tilt) };
}

/** Clear distance between two rows at spots `fa` and `fb`, each `reach` long: the
 *  lesser of the gap at their outer ends and at their inner ends. On a straight run
 *  the two match; where the direction field turns they do not, and it is the inner
 *  ends that collide. Signed, because rows that have crossed outright are as far
 *  apart at the inner end as ones that never met. */
export function rowClearance(fa: Spot, fb: Spot, reach: number): number {
  const mx = fa.ux + fb.ux, my = fa.uy + fb.uy;
  const ml = Math.hypot(mx, my) || 1;
  const across = (x: number, y: number): number => (-my * x + mx * y) / ml;
  const outer = across(fb.x - fa.x, fb.y - fa.y);
  const inner = across(fb.x - reach * fb.ux - fa.x + reach * fa.ux, fb.y - reach * fb.uy - fa.y + reach * fa.uy);
  return outer * inner <= 0 ? 0 : Math.min(Math.abs(outer), Math.abs(inner));
}

export interface RimWalkSpec<T> {
  /** The rows, in walking order. */
  rows: T[];
  /** Spare-length weight before each row (row 0's is the closing gap). */
  gapWeight: number[];
  /** Loop length the walk has to spend. */
  perimeter: number;
  /** Loop sample index of position `s`: the walk only ever looks at samples. */
  index(s: number): number;
  /** The spot for loop sample `i`. */
  spot(i: number): Spot;
  /** How far the shorter of two rows reaches in from the loop. */
  reach(a: T, b: T): number;
  /** The first step tried between consecutive rows. */
  first(last: T, b: T, squeeze: number): number;
  /** Clearance two rows need between them. */
  need(a: T, b: T, squeeze: number): number;
  /** Give up stepping after this many times `first`. */
  maxSteps: number;
  /** Bisection steps when solving for the spare length. */
  bisections: number;
}

export interface RimWalk {
  /** Row centres along the loop, and the total length the walk used. */
  walk(start: number, spare: number, squeeze: number): { centres: number[]; length: number };
  /** Spare length per unit of gap weight that spends exactly the loop, or the squeeze
   *  on row spacing when even no gaps at all overrun it. */
  solveSpare(start: number): { spare: number; squeeze: number };
  /** Solve, then shift the start so rows `firstOf..lastOf` are centred on the loop's
   *  start, `rounds` times; returns the final walk. */
  centred(firstOf: number, lastOf: number, rounds: number): { centres: number[]; length: number };
}

/** The walk round the loop: one row each, in order, every row stepped on until it
 *  clears the last `LOOK_BACK` rows, with spare length shared out as gaps. */
export function rimWalk<T>(spec: RimWalkSpec<T>): RimWalk {
  const { rows, gapWeight, perimeter } = spec;
  const spots = new Map<number, Spot>();
  const spotOf = (i: number): Spot => {
    let v = spots.get(i);
    if (!v) { v = spec.spot(i); spots.set(i, v); }
    return v;
  };

  /** Shortest step on from `from` that clears row `b` of the rows already placed.
   *  It looks back past the row before: in a corner a long label slips by a short
   *  neighbour and meets the next long one. */
  const stepTo = (b: T, placed: { p: T; s: number; spot: Spot }[], from: number, squeeze: number): number => {
    const last = placed[placed.length - 1];
    const first = spec.first(last.p, b, squeeze);
    const back = Math.max(0, placed.length - LOOK_BACK);
    // Whether a step clears depends only on the loop sample it lands on, so a step
    // landing on the sample that just failed is skipped without re-testing.
    let failed = -1;
    const clear = (step: number): boolean => {
      const i = spec.index(from + step);
      if (i === failed) return false;
      const fb = spotOf(i);
      for (let k = back; k < placed.length; k++) {
        const { p: a, spot: fa } = placed[k];
        if (!(rowClearance(fa, fb, spec.reach(a, b)) >= spec.need(a, b, squeeze))) { failed = i; return false; }
      }
      return true;
    };
    let step = first;
    while (step < first * spec.maxSteps && !clear(step)) step += 1;
    return step;
  };

  /** The walk, or null as soon as it is certain to run past `limit`. */
  const walkTo = (start: number, spare: number, squeeze: number, limit: number): { centres: number[]; length: number } | null => {
    let s = start;
    const placed: { p: T; s: number; spot: Spot }[] = [];
    const centres: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i];
      if (i > 0) {
        // Clearance is measured from past the gap: in a corner the field keeps
        // turning, so a row that clears here may not clear a gap's width further on.
        const from = s + spare * gapWeight[i];
        s = from + stepTo(p, placed, from, squeeze);
        // Steps and gaps are never negative, so the walk can only get longer.
        if (s - start > limit) return null;
      }
      placed.push({ p, s, spot: spotOf(spec.index(s)) });
      centres.push(s);
    }
    const closing = rows.length ? spare * gapWeight[0] + stepTo(rows[0], placed, s, squeeze) : 0;
    return { centres, length: s + closing - start };
  };
  const walk = (start: number, spare: number, squeeze: number): { centres: number[]; length: number } =>
    walkTo(start, spare, squeeze, Infinity)!;
  const overruns = (start: number, spare: number): boolean => {
    const w = walkTo(start, spare, 1, perimeter);
    return !w || w.length > perimeter;
  };

  const solveSpare = (start: number): { spare: number; squeeze: number } => {
    const bare = walk(start, 0, 1).length;
    if (bare >= perimeter) return { spare: 0, squeeze: perimeter / bare };
    let lo = 0, hi = perimeter / Math.max(EPS, gapWeight.reduce((a, b) => a + b, 0));
    for (let i = 0; i < spec.bisections; i++) {
      const mid = (lo + hi) / 2;
      if (overruns(start, mid)) hi = mid; else lo = mid;
    }
    return { spare: lo, squeeze: 1 };
  };

  const centred = (firstOf: number, lastOf: number, rounds: number): { centres: number[]; length: number } => {
    let start = 0, spare = 0, squeeze = 1;
    for (let i = 0; i < rounds; i++) {
      ({ spare, squeeze } = solveSpare(start));
      const { centres } = walk(start, spare, squeeze);
      start -= (centres[firstOf] + centres[lastOf]) / 2;
    }
    ({ spare, squeeze } = solveSpare(start));
    return walk(start, spare, squeeze);
  };

  return { walk, solveSpare, centred };
}

/** What the relaxation helpers below need of a particle. */
export interface Mover { x: number; y: number; fx: number; fy: number; pinned: boolean; parent?: Mover; }

/** Share of the shortfall a child is pushed out by, and its parent pulled in by. */
const OUTWARD_CHILD = 0.15;
const OUTWARD_PARENT = 0.05;

/** A child stays at least `gap` further from (cx, cy) than its parent, so the tree only
 *  ever flows outward: add the forces that restore that to `free`. */
export function pushOutward(free: Mover[], hub: Mover, cx: number, cy: number, gap: number): void {
  for (const p of free) {
    const par = p.parent;
    if (!par || par === hub) continue;
    const rp = Math.hypot(p.x - cx, p.y - cy) || 1;
    const rq = Math.hypot(par.x - cx, par.y - cy);
    const short = rq + gap - rp;
    if (short <= 0) continue;
    const ux = (p.x - cx) / rp, uy = (p.y - cy) / rp;
    p.fx += OUTWARD_CHILD * short * ux; p.fy += OUTWARD_CHILD * short * uy;
    if (!par.pinned) { par.fx -= OUTWARD_PARENT * short * ux; par.fy -= OUTWARD_PARENT * short * uy; }
  }
}

/** Nearest point to (x, y) that `ok` accepts, trying rings 6 units apart out to
 *  `radius`, 16 directions each; null when none does. */
export function ringSearch(x: number, y: number, radius: number, ok: (x: number, y: number) => boolean): { x: number; y: number } | null {
  for (let r = 6; r <= radius; r += 6) {
    for (let a = 0; a < 16; a++) {
      const qx = x + r * Math.cos((a * Math.PI) / 8), qy = y + r * Math.sin((a * Math.PI) / 8);
      if (ok(qx, qy)) return { x: qx, y: qy };
    }
  }
  return null;
}
