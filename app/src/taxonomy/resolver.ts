import type { Rank, TaxonNode } from '../types';
import { isLeaf, isLeafNode, ladder, parentOfLeafRank, rankIndex } from './ranks';

export interface ResolveResult {
  tree: TaxonNode | null;
  matched: number;
  unmatched: string[];
}

/**
 * The key a leaf name is matched on, case-insensitively.
 *
 * For a species-level poster that is the binomial, with any trailing subspecies
 * token dropped so "Buteo jamaicensis calurus" still matches "Buteo
 * jamaicensis". Other leaf ranks (a family, on a world-mammals poster) are
 * single words, so there the whole name is the key.
 */
export function normalizeLeafName(name: string): string {
  const parts = name.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return '';
  if (ladder().leaf !== 'species') return parts.join(' ');
  if (parts.length < 2) return '';
  return `${parts[0]} ${parts[1]}`;
}

/** Prune the master tree to just the requested leaves; roll counts up from the
 *  leaves' own counts (so a family leaf keeps its species count). */
export function resolveSpecies(master: TaxonNode, names: string[]): ResolveResult {
  const wanted = new Map<string, string>();
  // Names that can't be a key at all — a lone word on a species poster — are
  // reported as unresolved rather than silently dropped.
  const unusable: string[] = [];
  for (const n of names) {
    const key = normalizeLeafName(n);
    if (key) wanted.set(key, n.trim());
    else if (n.trim()) unusable.push(`${n.trim()} (needs genus and species)`);
  }
  const matched = new Set<string>();

  const prune = (node: TaxonNode): TaxonNode | null => {
    if (isLeafNode(node)) {
      const key = normalizeLeafName(node.name);
      if (wanted.has(key)) { matched.add(key); return { ...node }; }
      return null;
    }
    const kids: TaxonNode[] = [];
    for (const c of node.children ?? []) {
      const kept = prune(c);
      if (kept) kids.push(kept);
    }
    if (!kids.length) return null;
    return { ...node, children: kids };
  };

  const tree = prune(master);
  if (tree) rollupCounts(tree);

  const unmatched = [...wanted.entries()]
    .filter(([k]) => !matched.has(k))
    .map(([, orig]) => orig);

  return { tree, matched: matched.size, unmatched: [...unusable, ...unmatched] };
}

/**
 * Fold each monotypic parent (a genus holding exactly one species) together with
 * its lone child into a single leaf showing the common name. The merged node
 * keeps the parent rank so it survives a genus-depth collapse. No-op at coarser
 * depths, where that tier isn't drawn anyway, and no-op for a dataset whose
 * leaves sit directly under the hub.
 */
export function foldMonotypicGenera(node: TaxonNode): TaxonNode {
  const parentRank = parentOfLeafRank();
  if (!parentRank || !node.children) return node;
  const kids = node.children.map(foldMonotypicGenera);
  if (node.rank === parentRank && kids.length === 1 && isLeaf(kids[0].rank)) {
    const sp = kids[0];
    return { name: sp.name, rank: parentRank, common: sp.common, count: leafCount(sp), status: sp.status };
  }
  return { ...node, children: kids };
}

/**
 * Consolidate redundant 1:1 nesting: when a non-leaf node has exactly one child
 * and that child is itself non-leaf (e.g. family Pelecanidae → genus Pelecanus,
 * the only genus), the more-specific child adds no branching information, so we
 * drop it and hoist its children up to the parent. Repeats down a chain. Never
 * touches the root, and never collapses when a node has more than one child (a
 * real branch) or when the single child is a leaf (we still want to see it).
 */
export function collapseSingleChildChains(node: TaxonNode): TaxonNode {
  if (!node.children || !node.children.length) return node;
  let kids = node.children.map(collapseSingleChildChains);
  while (node.rank !== ladder().hub && kids.length === 1 && kids[0].children && kids[0].children.length) {
    kids = kids[0].children;
  }
  return { ...node, children: kids };
}

/** Collapse a tree so nothing deeper than `deepest` rank is shown (counts kept). */
export function collapseToDepth(tree: TaxonNode, deepest: Rank): TaxonNode {
  const maxIdx = rankIndex(deepest);
  const walk = (node: TaxonNode): TaxonNode => {
    const kids = (node.children ?? []).filter((c) => rankIndex(c.rank) <= maxIdx);
    if (!kids.length) {
      const { children, ...leaf } = node;
      void children;
      return leaf;
    }
    return { ...node, children: kids.map(walk) };
  };
  return walk(tree);
}

/** A leaf's own count: 1 for a species, the data file's species count for a
 *  family leaf (world birds, world mammals). Missing or zero reads as 1. */
export function leafCount(node: TaxonNode): number {
  return node.count > 0 ? node.count : 1;
}

function rollupCounts(node: TaxonNode): number {
  if (isLeafNode(node)) { node.count = leafCount(node); return node.count; }
  let sum = 0;
  for (const c of node.children ?? []) sum += rollupCounts(c);
  node.count = sum;
  return sum;
}

/** Parse a preset/textarea name list (ignores blanks and # comments). */
export function parseSpeciesList(text: string): string[] {
  return text.split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));
}
