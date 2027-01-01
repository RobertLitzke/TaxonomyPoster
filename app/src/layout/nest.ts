// Small branches set down whole in the open space inside the frame, for the Drawn fill.
// A nested branch is a block: its leaves are parallel rows, fanned a little, with the
// branch's own nodes seated behind them as on the rim (seats.ts). The block goes
// wherever it is furthest from everything already placed, as long as it lies outward of
// the node it hangs from and a straight run back to that node is clear.

import type { LayoutNode } from '../types';
import {
  type Box, type Obb, boxesOverlap, clamp, computeObb, gridCellFor, BoxGrid, obbOverlap, padBox, readingAngle, worldBox,
} from './geometry';
import { ROTATE_BUCKET, dirOf } from './rim';
import type { Seater } from './seats';
import { innerTiers, leavesOf } from './tree';

export interface NestPart extends Obb {
  n: LayoutNode;
  x: number; y: number;
  tilt: number;
  box: Box;
  wb: Box;
  isLeaf: boolean;
  dirX: number; dirY: number;
  parent?: NestPart;
  children: NestPart[];
}

export interface NestInput {
  hub: { x: number; y: number };
  /** Blocks stay inside this, and out of `keepOut`. */
  rect: Box;
  keepOut: Box[];
  placed: NestPart[];
  /** Points along the connectors already drawn. */
  wires: { x: number; y: number }[];
  seater: Seater;
  rowOf(p: NestPart): number;
  /** Length of a leaf's row, from its node. */
  lengthOf(p: NestPart): number;
  laneGap: number;
  /** Least distance from the node a block hangs from to its nearest label. */
  chord: number;
}

/** Degrees between neighbouring rows, and the extra gap where two rows' parents differ. */
const ROW_FAN = (3 * Math.PI) / 180;
const PARENT_GAP = 0.6;
/** Inner ends lie on an arc bowing towards the hub, of radius half the block's height plus this. */
const ARC_PAD = 70;
/** How far rows turn from the radial towards the line from the node they hang from. */
const AWAY = 0.5;
/** Rows are laid flatter than that line, so few stand upright. */
const FLATTEN = 0.7;
/** Clear space wanted round a block; the widest that fits anywhere wins. */
const CLEARANCES = [4, 8, 14, 22, 32, 44, 58, 74, 92, 115, 140, 170];
/** Candidate spots are this far apart. */
const SPOT = 20;
/** A block sits within this angle of the line from the hub through the node it hangs from,
 *  or of that node's outermost children if they reach further round. */
const SPREAD = Math.PI / 7;
const CELL = 48;

/** All the nodes of the branch under `p`, itself first. */
export function branchOf<T extends { children: T[] }>(p: T): T[] {
  return [p, ...p.children.flatMap((c) => branchOf(c))];
}

/** Places each branch in turn; returns the ones that fit nowhere. */
export function nestBranches(roots: NestPart[], input: NestInput): NestPart[] {
  const { hub, rect, seater } = input;
  const taken = [...input.placed];
  const grid = new BoxGrid(gridCellFor(taken.map((p) => p.wb)));
  taken.forEach((p, i) => grid.insert(i, p.wb));
  const points = new Map<number, { x: number; y: number }[]>();
  const key = (x: number, y: number): number => (Math.floor(x / CELL) + 4096) * 8192 + Math.floor(y / CELL) + 4096;
  const addPoint = (q: { x: number; y: number }): void => {
    const list = points.get(key(q.x, q.y));
    if (list) list.push(q); else points.set(key(q.x, q.y), [q]);
  };
  input.wires.forEach(addPoint);

  const lay = (root: NestPart, leaves: NestPart[], inner: NestPart[], cx: number, cy: number): void => {
    const from = root.parent!;
    const out = Math.hypot(cx - hub.x, cy - hub.y) || 1, off = Math.hypot(cx - from.x, cy - from.y) || 1;
    const wx = (cx - hub.x) / out + (AWAY * (cx - from.x)) / off;
    const wy = ((cy - hub.y) / out + (AWAY * (cy - from.y)) / off) * FLATTEN;
    const right = wx >= 0;
    const tilt = readingAngle(Math.atan2(wy, wx), Math.PI / 2);
    const base = dirOf(tilt, right);
    // Rows run clockwise in tree order, as they do round the rim.
    const ats: number[] = [];
    let t = 0;
    leaves.forEach((p, i) => {
      const prev = leaves[i - 1];
      if (prev) t += (input.rowOf(prev) + input.rowOf(p)) / 2 * (prev.parent === p.parent ? 1 : 1 + PARENT_GAP);
      ats.push(t);
    });
    const radius = t / 2 + ARC_PAD;
    leaves.forEach((p, i) => {
      const v = ats[i] - t / 2;
      const back = (v * v) / (2 * radius);
      p.tilt = Math.round((tilt + (i - (leaves.length - 1) / 2) * ROW_FAN) / ROTATE_BUCKET) * ROTATE_BUCKET;
      const d = dirOf(p.tilt, right);
      p.dirX = d.ux; p.dirY = d.uy;
      p.x = cx - base.uy * v - base.ux * back;
      p.y = cy + base.ux * v - base.uy * back;
      const half = (p.box.maxY - p.box.minY) / 2, len = input.lengthOf(p);
      p.box = right ? { minX: 0, maxX: len, minY: -half, maxY: half } : { minX: -len, maxX: 0, minY: -half, maxY: half };
      p.n.labelSide = right ? 'right' : 'left';
    });
    for (const p of inner) {
      if (p.children.length === 1 && p.children[0].isLeaf) {
        const k = p.children[0], back = input.laneGap + (p.box.maxX - p.box.minX) / 2;
        p.x = k.x - k.dirX * back; p.y = k.y - k.dirY * back; p.tilt = k.tilt;
        continue;
      }
      const s = p.children.every((k) => k.isLeaf) ? seater.behind(p.children)
        : seater.front(p.children.map((k) => ({ x: k.x, y: k.y, w: leavesOf(k).length })), innerTiers(p));
      p.x = s.x; p.y = s.y; p.tilt = 0;
    }
  };

  const near: number[] = [];
  /** Is there `gap` clear all round this label? */
  const clear = (p: NestPart, gap: number): boolean => {
    const q = { box: padBox(p.box, gap), tilt: p.tilt };
    const bare = worldBox(p, p.x, p.y);
    if (bare.minX < rect.minX || bare.maxX > rect.maxX || bare.minY < rect.minY || bare.maxY > rect.maxY) return false;
    p.wb = worldBox(q, p.x, p.y);
    if (input.keepOut.some((b) => boxesOverlap(p.wb, b))) return false;
    computeObb(q, p.x, p.y, p);
    for (const j of grid.query(p.wb, near)) if (boxesOverlap(p.wb, taken[j].wb) && obbOverlap(p, taken[j])) return false;
    for (let x = Math.floor(p.wb.minX / CELL); x <= Math.floor(p.wb.maxX / CELL); x++) {
      for (let y = Math.floor(p.wb.minY / CELL); y <= Math.floor(p.wb.maxY / CELL); y++) {
        for (const w of points.get((x + 4096) * 8192 + y + 4096) ?? []) {
          const dx = w.x - p.ocx, dy = w.y - p.ocy;
          if (Math.abs(dx * p.ux + dy * p.uy) <= p.hx && Math.abs(-dx * p.uy + dy * p.ux) <= p.hy) return false;
        }
      }
    }
    return true;
  };
  /** Would a straight run between the two meet a connector or a label on the way? The
   *  first stretch is left out: siblings share their stem there. */
  const blocked = (a: NestPart, to: NestPart, gap: number): boolean => {
    const d = Math.hypot(to.x - a.x, to.y - a.y);
    for (let s = 12; s < d - input.chord; s += 8) {
      const x = a.x + ((to.x - a.x) * s) / d, y = a.y + ((to.y - a.y) * s) / d;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        for (const w of points.get(key(x + i * gap, y + j * gap)) ?? []) if (Math.hypot(w.x - x, w.y - y) < gap) return true;
      }
      const dot = { minX: x - 2, minY: y - 2, maxX: x + 2, maxY: y + 2 };
      for (const j of grid.query(dot, near)) {
        const b = taken[j];
        if (b === to) continue;
        const dx = x - b.ocx, dy = y - b.ocy;
        if (Math.abs(dx * b.ux + dy * b.uy) <= b.hx && Math.abs(-dx * b.uy + dy * b.ux) <= b.hy) return true;
      }
    }
    return false;
  };

  const turn = (a: number): number => Math.atan2(Math.sin(a), Math.cos(a));
  const misfits: NestPart[] = [];
  for (const root of roots) {
    const from = root.parent!;
    const block = branchOf(root), leaves = leavesOf(root);
    const inner = block.filter((p) => !p.isLeaf).sort((a, b) => innerTiers(a) - innerTiers(b));
    const atHub = !from.parent;
    const fromR = Math.hypot(from.x - hub.x, from.y - hub.y), fromA = Math.atan2(from.y - hub.y, from.x - hub.x);
    const sides = from.children.filter((k) => taken.includes(k)).map((k) => turn(Math.atan2(k.y - hub.y, k.x - hub.x) - fromA));
    const lo = atHub ? -Infinity : Math.min(-SPREAD, ...sides), hi = atHub ? Infinity : Math.max(SPREAD, ...sides);
    let best = -1, at: { x: number; y: number } | null = null, atTie = Infinity;
    for (let cx = rect.minX; cx <= rect.maxX; cx += SPOT) {
      for (let cy = rect.minY; cy <= rect.maxY; cy += SPOT) {
        const r = Math.hypot(cx - hub.x, cy - hub.y);
        if (r < fromR + input.chord) continue;
        const a = turn(Math.atan2(cy - hub.y, cx - hub.x) - fromA);
        if (a < lo || a > hi) continue;
        // Level with the best so far, the shorter connector wins.
        const tie = Math.hypot(cx - from.x, cy - from.y);
        const need = tie < atTie ? Math.max(best, 0) : best + 1;
        if (need >= CLEARANCES.length) continue;
        lay(root, leaves, inner, cx, cy);
        if (!block.every((p) => clear(p, CLEARANCES[need]))) continue;
        const rootR = Math.hypot(root.x - hub.x, root.y - hub.y);
        if (rootR < fromR + input.chord || Math.hypot(root.x - from.x, root.y - from.y) < input.chord) continue;
        if (blocked(root, from, clamp(CLEARANCES[need] / 2, 4, 14))) continue;
        let level = need;
        while (level + 1 < CLEARANCES.length && block.every((p) => clear(p, CLEARANCES[level + 1]))) level++;
        best = level; at = { x: cx, y: cy }; atTie = tie;
      }
    }
    if (!at) { misfits.push(root); continue; }
    lay(root, leaves, inner, at.x, at.y);
    for (const p of block) {
      p.wb = worldBox(p, p.x, p.y);
      computeObb(p, p.x, p.y, p);
      grid.insert(taken.length, p.wb);
      taken.push(p);
      // Later blocks stay out of the way of this one's connectors.
      const q = p.parent!, d = Math.hypot(q.x - p.x, q.y - p.y);
      for (let s = 0; s < d; s += 8) addPoint({ x: p.x + ((q.x - p.x) * s) / d, y: p.y + ((q.y - p.y) * s) / d });
    }
  }
  return misfits;
}
