// The top-down tree: root at the top, one row per rank, every leaf on the bottom
// row with its name reading downward.
//
// The renderer draws connectors and labels relative to a centre: "outward" is away
// from (cx, cy). Putting that centre far above the page makes outward mean straight
// down everywhere, so the same connector and label code draws this layout. What it
// cannot share is marked by `flow: 'down'` on the result.
//
// Widths are settled bottom-up. A leaf takes one line of text; a group takes its
// children's width, or its own label's if that is wider. A group label is written
// across when it fits its group and downward when it doesn't, so no two labels in
// a row can meet.

import type { LayoutLink, LayoutNode, LayoutResult, TaxonNode } from '../types';
import { isColorRoot, rankIndex } from '../taxonomy/ranks';
import type { Palette } from '../render/palette';
import { circleLabelText, fitCircleLabel, textWidth } from '../render/labels';
import type { FillOutcome } from '../ui/controls';
import type { Frame } from '../interaction/frame';
import { applyColoring, nodeRadius, type LayoutConfig, type LayoutOptions } from './radial';

/** How far above the page the shared "centre" sits; far enough that outward is
 *  vertical to well under a tenth of a degree across the widest poster. */
const CENTRE_ABOVE = 1e7;
const DOWN = Math.PI / 2;

/** Room for one leaf name, across the text, and the least that keeps names apart. */
const LEAF_PITCH = 18;
const LEAF_MIN_PITCH = 14;
/** Extra gap between sibling groups, and between groups that own a hue. */
const GROUP_GAP = 8;
const BRANCH_GAP = 22;
/** Clear connector length between the labels of two rows. */
const ROW_GAP = 70;
const MARGIN = 60;
/** The rows spread out until the sheet is no wider than this for its height. */
const MAX_ASPECT = 2.2;
/** labels.ts estimates Caveat's width; the other poster fonts run wider. */
const WIDTH_SAFETY = 1.2;

export interface DownOptions extends LayoutOptions {
  hideLeafCircles?: boolean;
  /** Leaves carry both names, so they need more room below. */
  leafScientific?: boolean;
}

interface Item {
  node: TaxonNode;
  depth: number;
  row: number;
  children: Item[];
  /** Radius, then the label's size along and across the text. */
  r: number;
  labelW: number;
  labelH: number;
  width: number;
  x: number;
  vertical: boolean;
}

/** Size of a group's label as render/svg.ts will set it. */
function groupLabel(node: TaxonNode, depth: number, textStyle: boolean): { w: number; h: number } {
  const text = circleLabelText(node.common, node.name);
  if (depth === 1 && !textStyle) return { w: textWidth(text.toUpperCase(), 17) * 1.5, h: 20 };
  const fit = fitCircleLabel(text);
  const fs = depth === 1 ? Math.max(fit.fontSize, 13) * 1.15 : Math.max(fit.fontSize, 12);
  return {
    w: Math.max(...fit.lines.map((l) => textWidth(l, fs))) * WIDTH_SAFETY,
    h: fit.lines.length * fs * 1.02 + 4,
  };
}

function leafLabelLength(node: TaxonNode, bothNames: boolean): number {
  const text = bothNames ? circleLabelText(node.common, node.name) : node.common ?? node.name;
  return textWidth(text, 15) * WIDTH_SAFETY + 12;
}

/** Rank rows, coarse to fine, over the groups that are actually in the tree. */
function rankRows(root: TaxonNode): Map<string, number> {
  const ranks = new Set<string>();
  const walk = (n: TaxonNode) => { if (n.children?.length) { ranks.add(n.rank); n.children.forEach(walk); } };
  walk(root);
  const sorted = [...ranks].sort((a, b) => rankIndex(a) - rankIndex(b));
  return new Map(sorted.map((r, i) => [r, i]));
}

export function layoutDown(root: TaxonNode, palette: Palette, cfg: LayoutConfig, opts: DownOptions = {}): LayoutResult {
  const textStyle = !!opts.intermediateTextStyle;
  const rows = rankRows(root);
  let lastGroupRow = 0;

  const build = (node: TaxonNode, depth: number, parentRow: number): Item => {
    const isLeaf = !node.children?.length;
    // By rank, so families line up whatever tiers sit above them; always below the parent.
    const row = isLeaf ? -1 : depth === 0 ? 0 : Math.max(rows.get(node.rank) ?? 0, parentRow + 1);
    if (!isLeaf) lastGroupRow = Math.max(lastGroupRow, row);
    const r = nodeRadius(node, depth, cfg, textStyle);
    const label = isLeaf || depth === 0 ? { w: 0, h: 0 } : groupLabel(node, depth, textStyle);
    const children = (node.children ?? []).map((c) => build(c, depth + 1, row));
    const seq = opts.ringOrder;
    if (depth === 0 && seq?.length) {
      const at = (i: Item) => { const k = seq.indexOf(i.node.name); return k < 0 ? seq.length : k; };
      children.sort((a, b) => at(a) - at(b) || b.node.count - a.node.count);
    }
    return { node, depth, row, children, r, labelW: label.w, labelH: label.h, width: 0, x: 0, vertical: false };
  };
  const top = build(root, 0, -1);

  const leafPitch = (r: number) => (opts.hideLeafCircles ? LEAF_PITCH : Math.max(LEAF_PITCH, 2 * r + 3));
  /** A named circle must fit its column as well as its label does. */
  const inCircle = (it: Item) => !textStyle && it.depth >= 2;
  const gapAfter = (a: Item, b: Item): number => {
    if (!a.children.length && !b.children.length) return 0;
    return [a, b].some((i) => isColorRoot(i.node.rank, i.depth)) ? BRANCH_GAP : GROUP_GAP;
  };

  const measure = (it: Item): void => {
    if (!it.children.length) { it.width = leafPitch(it.r); return; }
    it.children.forEach(measure);
    const kids = it.children.reduce((s, c, i) => s + c.width + (i ? gapAfter(it.children[i - 1], c) : 0), 0);
    const circle = textStyle || it.depth === 0 ? 0 : 2 * it.r + 4;
    it.width = Math.max(kids, it.labelH, circle);
  };
  measure(top);

  const place = (it: Item, x0: number): void => {
    if (!it.children.length) { it.x = x0 + it.width / 2; return; }
    const kids = it.children.reduce((s, c, i) => s + c.width + (i ? gapAfter(it.children[i - 1], c) : 0), 0);
    let x = x0 + (it.width - kids) / 2;
    it.children.forEach((c, i) => {
      if (i) x += gapAfter(it.children[i - 1], c);
      place(c, x);
      x += c.width;
    });
    // Over the middle of the children, but never so far over that the label or
    // circle would leave the group's own column.
    const half = Math.max(it.labelH, inCircle(it) ? 2 * it.r : 0) / 2;
    const mid = (it.children[0].x + it.children[it.children.length - 1].x) / 2;
    it.x = Math.min(x0 + it.width - half, Math.max(x0 + half, mid));
    const room = 2 * Math.min(it.x - x0, x0 + it.width - it.x);
    it.vertical = it.depth > 0 && !inCircle(it) && it.labelW > room;
  };
  place(top, MARGIN);

  // Row heights: each row is as tall as its tallest label or circle.
  const above: number[] = new Array(lastGroupRow + 1).fill(0);
  const below: number[] = new Array(lastGroupRow + 1).fill(0);
  let leafLength = 0;
  const extents = (it: Item): void => {
    if (!it.children.length) { leafLength = Math.max(leafLength, leafLabelLength(it.node, !!opts.leafScientific) + (opts.hideLeafCircles ? 0 : 2 * it.r)); return; }
    const long = it.vertical ? it.labelW : it.labelH;
    // With circles on, a first-tier label stands above its circle instead of over it.
    const stacked = it.depth === 1 && !textStyle;
    const circle = it.depth === 0 || !textStyle ? it.r : 0;
    above[it.row] = Math.max(above[it.row], stacked ? circle + 9 + long : Math.max(circle, long / 2));
    below[it.row] = Math.max(below[it.row], stacked ? circle : Math.max(circle, long / 2));
    it.children.forEach(extents);
  };
  extents(top);

  const fixed = above.reduce((s, v) => s + v, 0) + below.reduce((s, v) => s + v, 0) + leafLength + 2 * MARGIN;
  const width = top.width + 2 * MARGIN;
  const gaps = lastGroupRow + 1;
  const rowGap = Math.max(ROW_GAP, (width / MAX_ASPECT - fixed) / gaps);
  const rowY: number[] = [];
  let y = MARGIN;
  for (let i = 0; i <= lastGroupRow; i++) { y += above[i]; rowY.push(y); y += below[i] + rowGap; }
  const leafY = y;
  const height = leafY + leafLength + MARGIN;

  const nodes: LayoutNode[] = [];
  const links: LayoutLink[] = [];
  const walk = (it: Item, parent?: LayoutNode): void => {
    const isLeaf = !it.children.length;
    const n: LayoutNode = {
      id: `${it.node.rank}:${it.node.name}:${it.depth}:${nodes.length}`,
      node: it.node,
      rank: it.node.rank,
      depth: it.depth,
      x: it.x,
      y: isLeaf ? leafY : rowY[it.row],
      r: it.r,
      // Coloring sorts branches by angle to find neighbours; left to right does here.
      angle: (it.x / width) * Math.PI * 2,
      hue: '', hueIndex: -1, color: '', stroke: '',
      parent,
      labelSide: 'right',
      ...(isLeaf || it.vertical ? { tilt: DOWN } : {}),
    };
    nodes.push(n);
    if (parent) links.push({ id: `link:${n.id}`, source: parent, target: n, color: '' });
    it.children.forEach((c) => walk(c, n));
  };
  walk(top);

  const result: LayoutResult = { nodes, links, width, height, cx: width / 2, cy: -CENTRE_ABOVE, flow: 'down' };
  applyColoring(result, palette, opts.color);
  return result;
}

/** A frame of the given ratio as wide as the tree, however tall that makes it:
 *  leaf names cannot be squeezed sideways, but the rows can always spread. */
export function frameForDown(ratioW: number, ratioH: number, result: LayoutResult): Frame {
  const w = result.width;
  return { ratioW, ratioH, x: 0, y: 0, w, h: (w * ratioH) / ratioW };
}

/** Fill for the top-down tree: stretch or squeeze the rows and columns to the frame.
 *  Hand-made moves keep their relative place. */
export function fillFrameDown(result: LayoutResult, frame: Frame, opts: DownOptions = {}): FillOutcome {
  const { nodes } = result;
  const leaves = nodes.filter((n) => !n.node.children?.length);
  const leafLength = Math.max(0, ...leaves.map((n) => leafLabelLength(n.node, !!opts.leafScientific) + (opts.hideLeafCircles ? 0 : 2 * n.r)));
  const xs = nodes.map((n) => n.x), ys = nodes.map((n) => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = Math.min(MARGIN, frame.w * 0.04, frame.h * 0.04);
  const hub = nodes.find((n) => !n.parent);

  const left = frame.x + pad + LEAF_PITCH / 2;
  const across = Math.max(1, frame.w - 2 * pad - LEAF_PITCH);
  const topY = frame.y + pad + (hub?.r ?? 0);
  const down = Math.max(1, frame.y + frame.h - pad - leafLength - topY);
  for (const n of nodes) {
    n.x = left + (maxX > minX ? (n.x - minX) / (maxX - minX) : 0.5) * across;
    n.y = topY + (maxY > minY ? (n.y - minY) / (maxY - minY) : 0) * down;
  }

  // Leaves on one row collide when the frame is too narrow for a line of text each.
  const row = [...leaves].sort((a, b) => a.x - b.x);
  let overlaps = 0;
  for (let i = 1; i < row.length; i++) {
    if (row[i].x - row[i - 1].x < LEAF_MIN_PITCH && Math.abs(row[i].y - row[i - 1].y) < leafLength) overlaps++;
  }
  return { ok: overlaps === 0, placed: nodes.length, overlaps, iterations: 1 };
}
