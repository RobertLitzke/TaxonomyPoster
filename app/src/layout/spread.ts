// Label sizes as render/svg.ts will set them, and the pass that uses them to move the
// labels of the hub-and-spoke layout apart. The rings place nodes by angle alone, so
// near the top and bottom, where neighbouring labels sit side by side, they overlap.

import type { LayoutNode, LayoutResult, TaxonNode } from '../types';
import { circleLabelText, fitCircleLabel, textWidth } from '../render/labels';

/** labels.ts estimates Caveat's width; the other poster fonts run wider. */
const WIDTH_SAFETY = 1.2;
/** Room for one leaf name, and the least that keeps two apart. */
const LEAF_PITCH = 17;
const LEAF_MIN_PITCH = 14;
/** Leaf names keep this far from the top and bottom of the page. */
const PAGE_MARGIN = 20;
const INNER_PASSES = 300;
/** Clear space kept between group labels. */
const INNER_GAP = 6;

/** Size of a group's label. */
export function groupLabel(node: TaxonNode, depth: number, textStyle: boolean): { w: number; h: number } {
  const text = circleLabelText(node.common, node.name);
  if (depth === 1 && !textStyle) return { w: textWidth(text.toUpperCase(), 17) * 1.5, h: 20 };
  const fit = fitCircleLabel(text);
  const fs = depth === 1 ? Math.max(fit.fontSize, 13) * 1.15 : Math.max(fit.fontSize, 12);
  return {
    w: Math.max(...fit.lines.map((l) => textWidth(l, fs))) * WIDTH_SAFETY,
    h: fit.lines.length * fs * 1.02 + 4,
  };
}

export function leafLabelLength(node: TaxonNode, bothNames: boolean): number {
  const text = bothNames ? circleLabelText(node.common, node.name) : node.common ?? node.name;
  return textWidth(text, 15) * WIDTH_SAFETY + 12;
}

interface Rect { n: LayoutNode; x0: number; x1: number; y0: number; y1: number }

const meets = (a: Rect, b: Rect): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const shift = (r: Rect, dx: number, dy: number): void => { r.x0 += dx; r.x1 += dx; r.y0 += dy; r.y1 += dy; r.n.x += dx; r.n.y += dy; };

/** The heights closest to `want` (least squares) that leave `pitch` between each and the
 *  next and stay between `top` and `bottom`. */
export function spaceOut(want: number[], pitch: number, top: number, bottom: number): number[] {
  const blocks: { sum: number; count: number }[] = [];
  want.forEach((y, i) => {
    let b = { sum: y - i * pitch, count: 1 };
    for (let last = blocks[blocks.length - 1]; last && last.sum / last.count > b.sum / b.count; last = blocks[blocks.length - 1]) {
      b = { sum: last.sum + b.sum, count: last.count + b.count };
      blocks.pop();
    }
    blocks.push(b);
  });
  const highest = bottom - (want.length - 1) * pitch;
  return blocks.flatMap((b) => Array<number>(b.count).fill(Math.max(top, Math.min(highest, b.sum / b.count)))).map((y, i) => y + i * pitch);
}

/** Move overlapping labels apart, groups first and then the leaves round them. The leaves
 *  on each side become one evenly spaced run in the order they fan out, so no connector
 *  has to cross its neighbour. Node angles stay as laid out. A tree with more leaves than
 *  the page has room for is left alone: it needs a fill. */
export function spreadLabels(result: LayoutResult, opts: { textStyle: boolean; bothNames: boolean }): void {
  const inner: Rect[] = [];
  const leaves: Rect[] = [];
  for (const n of result.nodes) {
    if (n.node.children?.length || n.depth === 0) {
      const label = n.depth === 0 ? { w: 0, h: 0 } : groupLabel(n.node, n.depth, opts.textStyle);
      const circle = opts.textStyle && n.depth ? 0 : 2 * n.r;
      const w = Math.max(label.w, circle) + INNER_GAP, h = Math.max(label.h, circle) + INNER_GAP;
      inner.push({ n, x0: n.x - w / 2, x1: n.x + w / 2, y0: n.y - h / 2, y1: n.y + h / 2 });
    } else {
      const w = n.r + leafLabelLength(n.node, opts.bothNames), h = LEAF_MIN_PITCH;
      const [back, fwd] = n.labelSide === 'left' ? [w, n.r] : [n.r, w];
      leaves.push({ n, x0: n.x - back, x1: n.x + fwd, y0: n.y - h / 2, y1: n.y + h / 2 });
    }
  }

  const top = PAGE_MARGIN, bottom = result.height - PAGE_MARGIN;
  const sides = (['left', 'right'] as const).map((side) => leaves.filter((r) => r.n.labelSide === side));
  if (sides.some((side) => (side.length - 1) * LEAF_MIN_PITCH > bottom - top)) return;

  for (let pass = 0, moved = true; moved && pass < INNER_PASSES; pass++) {
    moved = false;
    for (let i = 0; i < inner.length; i++) for (let j = i + 1; j < inner.length; j++) {
      const a = inner[i], b = inner[j];
      if (!meets(a, b)) continue;
      moved = true;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const across = ox < oy;
      const sign = (across ? b.n.x - a.n.x : b.n.y - a.n.y) >= 0 ? 1 : -1;
      const by = sign * ((across ? ox : oy) + 0.1);
      const shareB = a.n.depth === 0 ? 1 : 0.5;
      shift(a, across ? -by * (1 - shareB) : 0, across ? 0 : -by * (1 - shareB));
      shift(b, across ? by * shareB : 0, across ? 0 : by * shareB);
    }
  }

  for (const side of sides) {
    // Down the page: clockwise on the right, anticlockwise on the left.
    const down = (r: Rect): number => Math.atan2(Math.sin(r.n.angle), Math.abs(Math.cos(r.n.angle)));
    side.sort((a, b) => down(a) - down(b));
    const pitch = Math.min(LEAF_PITCH, (bottom - top) / Math.max(1, side.length - 1));
    spaceOut(side.map((r) => r.n.y), pitch, top, bottom).forEach((y, i) => shift(side[i], 0, y - side[i].n.y));
    for (const r of side) {
      for (let hit: Rect | undefined; (hit = inner.find((p) => meets(p, r)));) shift(r, r.n.labelSide === 'left' ? hit.x0 - r.x1 - 0.1 : hit.x1 - r.x0 + 0.1, 0);
    }
  }
}
