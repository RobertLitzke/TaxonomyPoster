// Drawn fill: the Perimeter fill, with small families nested in the open space inside the
// frame as a hand-tuned poster has them (about a third of the species on the author's
// Pacific Northwest birds stand clear of the edge).
//
//   1. Pick the branches to nest: whole small ones, always off a node much broader than
//      themselves, taken in tree order whenever the inside has fallen behind the edge.
//   2. Lay the rest out as Perimeter does, and set each picked branch down where the
//      space round it is widest (nest.ts).
//   3. Send branches that found no room, or whose connectors still cross something or
//      run through a label, back to the edge, and go again until the poster is no more
//      tangled than with every leaf on the edge. Then try more, one at a time.
//
// With nesting off this is the Perimeter fill.

import type { LayoutNode, LayoutResult } from '../types';
import type { PosterHandles } from '../render/svg';
import type { Frame } from '../interaction/frame';
import type { FillOutcome } from './fill';
import { clamp } from './geometry';
import { type Arranged, type PerimeterOptions, HUGE, PERIMETER_DEFAULTS, arrange } from './perimeter';
import { findHub } from './tree';

export interface DrawnOptions extends PerimeterOptions {
  /** Nest small families in open space; off, every leaf lines the edge. */
  nest: boolean;
  /** Share of the leaves to nest, at most. */
  nestShare: number;
  /** A branch is nested only if it has at most this many leaves, and its parent has at
   *  least `nestRatio` times as many. */
  nestMax: number;
  nestRatio: number;
}

const DRAWN_DEFAULTS: DrawnOptions = {
  ...PERIMETER_DEFAULTS,
  nest: true,
  nestShare: 0.35,
  nestMax: 10,
  nestRatio: 2.5,
};

/** Layouts tried, each with a short search for crossings, and single branches tried on top once the first choice has
 *  settled: fewer the more nodes there are, as each takes longer. */
/** What nesting may add to what is left tangled, in untangle.ts's weights: on a big
 *  poster at most two crossings or lines through a name, on a small one none. */
const slackFor = (nodes: number): number => clamp(nodes / 18, 5, 20);
const TRIAL_SWEEPS = 2;
const FULL_TRIES = 3;
const triesFor = (nodes: number): number => Math.round(clamp(1800 / nodes, 2, 12));
const extrasFor = (nodes: number): number => Math.round(clamp(3000 / nodes, 0, 20));

/** The branches to nest, in tree order, spread evenly through it. */
export function pickNested(nodes: LayoutNode[], share: number, most: number, ratio: number): LayoutNode[] {
  const kids = new Map<LayoutNode, LayoutNode[]>();
  for (const n of nodes) if (n.parent) kids.set(n.parent, [...(kids.get(n.parent) ?? []), n]);
  const size = new Map<LayoutNode, number>();
  for (const n of [...nodes].reverse()) size.set(n, kids.get(n)?.reduce((s, k) => s + size.get(k)!, 0) ?? 1);
  const out: LayoutNode[] = [];
  let inside = 0, seen = 0;
  const visit = (n: LayoutNode): void => {
    const broad = size.get(n)!;
    let taken = 0;
    for (const k of kids.get(n) ?? []) {
      const w = size.get(k)!;
      const small = kids.has(k) && w <= most && broad >= ratio * w;
      // Half of every branch stays on the edge, so that its node has somewhere to lead.
      if (small && inside + w / 2 <= share * (seen + w / 2) && taken + w <= broad / 2) {
        out.push(k);
        inside += w; taken += w; seen += w;
      } else if (kids.has(k) && w > 1 && !small) visit(k);
      else seen += w;
    }
  };
  const hub = findHub(nodes);
  if (hub) visit(hub);
  return out;
}

export function fillFrameDrawn(
  result: LayoutResult,
  handles: PosterHandles,
  frame: Frame,
  opts: Partial<DrawnOptions> = {},
): FillOutcome {
  const o = { ...DRAWN_DEFAULTS, ...opts };
  const lay = (nested: LayoutNode[], sweeps?: number): Arranged => arrange(result, handles, frame, o, nested, sweeps);
  // A sheet that full has no room to nest anything, and each try would take a minute.
  if (!o.nest || result.nodes.length > HUGE) return lay([]).outcome;
  const plain = lay([], TRIAL_SWEEPS);

  // Nesting may not leave the poster more tangled than it is with every leaf on the edge.
  const slack = slackFor(result.nodes.length);
  const fine = (got: Arranged, than: Arranged): boolean => got.cost <= than.cost + slack;
  const maxTries = triesFor(result.nodes.length);
  let best: LayoutNode[] = [], tries = 0;
  const attempt = (nested: LayoutNode[]): Arranged => {
    const got = lay(nested, TRIAL_SWEEPS);
    if (got.cost < Infinity) tries++;
    if (fine(got, plain)) best = nested;
    return got;
  };
  const first = pickNested(result.nodes, o.nestShare, o.nestMax, o.nestRatio);
  for (let nested = first; nested.length && best !== nested && tries < maxTries / 2;) {
    const got = attempt(nested);
    if (best === nested) break;
    // Half at a time, the biggest first: with those gone the rest may find room.
    const bad = got.misfits.length ? [...got.misfits].sort((a, b) => b.node.count - a.node.count) : nested.slice(-1);
    const out = new Set(bad.slice(0, Math.ceil(bad.length / 2)));
    nested = nested.filter((n) => !out.has(n));
  }

  // Then one at a time, as many more as will go in.
  const leaves = (list: LayoutNode[]): number => list.reduce((s, n) => s + n.node.count, 0);
  const order = new Map(result.nodes.map((n, i) => [n, i]));
  const limit = o.nestShare * (findHub(result.nodes)?.node.count ?? 0);
  const more = [...new Set([...first, ...pickNested(result.nodes, 1, o.nestMax, o.nestRatio)])];
  for (const n of more.slice(0, extrasFor(result.nodes.length))) {
    if (tries >= maxTries) break;
    if (best.includes(n) || leaves(best) + n.node.count > limit) continue;
    attempt([...best, n].sort((a, b) => order.get(a)! - order.get(b)!));
  }
  // The full search can come out differently from the trials, so it has the last word.
  const settled = lay([]);
  if (!best.length) return settled.outcome;
  for (let i = 0; i < FULL_TRIES && best.length; i++) {
    const got = lay(best);
    if (fine(got, settled)) return got.outcome;
    const out = new Set(got.misfits.length ? got.misfits : best.slice(-1));
    best = best.filter((n) => !out.has(n));
  }
  return lay([]).outcome;
}
