// Tree plumbing shared by the layouts and fills: ordering siblings, finding the hub,
// building a particle per node with parent/children links, and the small walks the
// rim-based fills ask of it.

import type { LayoutNode, TaxonNode } from '../types';

/** The node every fill pins: the root of the layout. */
export function findHub(nodes: LayoutNode[]): LayoutNode | undefined {
  return nodes.find((n) => n.depth === 0 || !n.parent);
}

/** The minimum a fill's particle carries for the tree helpers below. */
export interface TreePart<T> { n: LayoutNode; parent?: T; children: T[]; }

/** One particle per node (in `nodes` order), linked to its parent and children. */
export function buildParts<T extends TreePart<T>>(nodes: LayoutNode[], make: (n: LayoutNode) => T): Map<LayoutNode, T> {
  const pmap = new Map<LayoutNode, T>();
  for (const n of nodes) pmap.set(n, make(n));
  for (const n of nodes) {
    if (!n.parent) continue;
    const p = pmap.get(n)!, par = pmap.get(n.parent);
    if (par) { p.parent = par; par.children.push(p); }
  }
  return pmap;
}

interface Leafy<T> { isLeaf: boolean; children: T[]; parent?: T; }

/** The leaves under `p`, in tree order (`p` itself when it is one). */
export function leavesOf<T extends Leafy<T>>(p: T): T[] {
  return p.isLeaf ? [p] : p.children.flatMap((c) => leavesOf(c));
}

/** Tiers of inner nodes below `p`: 0 for a leaf and for a parent of only leaves. */
export function innerTiers<T extends Leafy<T>>(p: T): number {
  return p.children.reduce((h, c) => (c.isLeaf ? h : Math.max(h, innerTiers(c) + 1)), 0);
}

/** Depth at which two nodes' branches part: 0 means only the hub joins them. */
export function partingDepth<T extends Leafy<T>>(a: T, b: T): number {
  const up = (p: T): T[] => { const out: T[] = []; for (let c: T | undefined = p; c; c = c.parent) out.push(c); return out.reverse(); };
  const pa = up(a), pb = up(b);
  let d = 0;
  while (d + 1 < pa.length && d + 1 < pb.length && pa[d + 1] === pb[d + 1]) d++;
  return d;
}

/** Siblings in the order `sequence` names them, the rest after them as they were. */
export function inSequence(taxa: TaxonNode[], sequence: string[] = []): TaxonNode[] {
  const at = (t: TaxonNode): number => { const i = sequence.indexOf(t.name); return i < 0 ? sequence.length : i; };
  return [...taxa].sort((a, b) => at(a) - at(b));
}

/** Siblings for a fan: those with no members of their own go in the middle, where their
 *  connectors run straight out instead of round the groups on either side. */
export function singlesInMiddle(taxa: TaxonNode[]): TaxonNode[] {
  const groups = taxa.filter((t) => t.children?.length), singles = taxa.filter((t) => !t.children?.length);
  if (!groups.length || !singles.length) return taxa;
  const half = groups.reduce((s, t) => s + t.count, 0) / 2;
  let before = 0, at = 0;
  while (at < groups.length && before + groups[at].count / 2 < half) before += groups[at++].count;
  return [...groups.slice(0, at), ...singles, ...groups.slice(at)];
}
