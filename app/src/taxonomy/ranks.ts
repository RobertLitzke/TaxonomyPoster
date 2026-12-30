// The rank ladder for the dataset currently loaded.
//
// Different sources hand us different ladders: the AOS bird checklist runs
// class -> order -> [superfamily] -> family -> [subfamily] -> genus -> species,
// while GBIF has no subfamily or superfamily tier at all and a whale poster
// roots at an *order* rather than a class. So nothing in the app may compare a
// rank against a literal string; it asks this module instead.
//
// INVARIANT: this is a module singleton, not a threaded parameter. The app is a
// single-document editor — one dataset is loaded at a time — and threading a
// Ladder through layout(), applyColoring(), renderPoster(), fillFrame*() and
// reconcileLayout() would be eight signature changes plus every call site for no
// gain. `setLadder` is called in boot() and again on every dataset switch,
// before anything reads a rank. A saved layout JSON records the ladder in
// `meta.dataset.ladder`, so loading it can restore the ladder it was built with.

import type { Rank, TaxonNode } from '../types';

export interface RankDef {
  id: string;
  label: string;
}

/** Which ranks play which structural role in the poster. */
export interface Ladder {
  /** Coarse to fine, e.g. [class, order, family, genus, species]. */
  ranks: RankDef[];
  index: Record<string, number>;
  /** The root/centre node's rank. */
  hub: string;
  /** The terminal rank — what the poster is a list *of*. */
  leaf: string;
  /** Ranks that claim their own hue; everything below fades from it. */
  colorRoots: string[];
  /** The rank whose subtree packs as one unit in the compact fill. */
  blob: string;
  /** Ranks written in italics, by taxonomic convention. */
  italic: string[];
  /** Connector width by target rank; anything unlisted gets the default. */
  linkWidth: Record<string, number>;
}

const BIRD_RANKS: RankDef[] = [
  { id: 'class', label: 'Class' },
  { id: 'order', label: 'Order' },
  { id: 'superfamily', label: 'Superfamily' },
  { id: 'family', label: 'Family' },
  { id: 'subfamily', label: 'Subfamily' },
  { id: 'genus', label: 'Genus' },
  { id: 'species', label: 'Species' },
];

/** The original bird ladder — also the fallback for pre-manifest saved layouts. */
export const BIRD_LADDER: Ladder = makeLadder({
  ranks: BIRD_RANKS,
  hub: 'class',
  leaf: 'species',
  colorRoots: ['order', 'superfamily'],
  blob: 'family',
  italic: ['genus', 'species'],
  linkWidth: { order: 3.2, family: 2 },
});

let current: Ladder = BIRD_LADDER;

/** Build a Ladder, filling in the derived index and defaulting missing roles. */
export function makeLadder(spec: Partial<Ladder> & { ranks: RankDef[] }): Ladder {
  const ranks = spec.ranks.length ? spec.ranks : BIRD_RANKS;
  const index: Record<string, number> = {};
  ranks.forEach((r, i) => { index[r.id] = i; });
  const ids = ranks.map((r) => r.id);
  const has = (id?: string): id is string => !!id && index[id] !== undefined;
  return {
    ranks,
    index,
    hub: has(spec.hub) ? spec.hub : ids[0],
    leaf: has(spec.leaf) ? spec.leaf : ids[ids.length - 1],
    colorRoots: (spec.colorRoots ?? []).filter(has),
    blob: has(spec.blob) ? spec.blob : (ids[ids.length - 2] ?? ids[ids.length - 1]),
    italic: (spec.italic ?? []).filter(has),
    linkWidth: spec.linkWidth ?? {},
  };
}

export function setLadder(next: Ladder): void {
  current = next;
}

export function ladder(): Ladder {
  return current;
}

/**
 * Position of a rank in the ladder. An unknown rank sorts to the very end, so a
 * depth filter keeps it rather than silently dropping it — that matters when an
 * old saved layout carries a tier (superfamily) the current dataset has no
 * concept of.
 */
export function rankIndex(rank: Rank): number {
  const i = current.index[rank];
  return i === undefined ? Number.POSITIVE_INFINITY : i;
}

export function isLeaf(rank: Rank): boolean {
  return rank === current.leaf;
}

/** Does this rank start a new colour branch? Falls back to "the first ring". */
export function isColorRoot(rank: Rank, depth?: number): boolean {
  if (current.colorRoots.length) return current.colorRoots.includes(rank);
  return depth === 1;
}

export function isItalic(rank: Rank): boolean {
  return current.italic.includes(rank);
}

export function linkWidthFor(rank: Rank, fallback: number): number {
  return current.linkWidth[rank] ?? fallback;
}

/** The rank directly above the leaf (genus, for a species poster), if any. */
export function parentOfLeafRank(): string | null {
  const i = current.index[current.leaf];
  return i > 0 ? current.ranks[i - 1].id : null;
}

/** Ranks offered in the "show detail down to" dropdown: everything below the hub. */
export function depthRanks(): RankDef[] {
  return current.ranks.filter((r) => r.id !== current.hub);
}

export function rankLabel(rank: Rank): string {
  return current.ranks.find((r) => r.id === rank)?.label ?? rank;
}

/** English plural of a rank word: "Family" -> "Families", "Species" stays,
 *  "Genus" -> "Genera" is not attempted (no ladder uses genus as its leaf). */
export function pluralLabel(word: string): string {
  if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
  if (/s$/i.test(word)) return word;
  return `${word}s`;
}

/** Is this taxon drawn as a leaf? Either it sits at the leaf rank, or the data
 *  stops above it (a genus with no species listed). */
export function isLeafNode(node: TaxonNode, leafRank: string = current.leaf): boolean {
  return node.rank === leafRank || !node.children?.length;
}

/**
 * Sanity check run at load. `Rank` is a bare string, so the compiler can no
 * longer catch a rank the ladder doesn't know about — without this a mismatched
 * ladder degrades silently into no-op comparisons and a subtly wrong poster.
 * Says nothing when the dataset and its ladder agree.
 */
export function assertLadderCovers(tree: TaxonNode): void {
  const counts = new Map<string, number>();
  const walk = (n: TaxonNode) => {
    counts.set(n.rank, (counts.get(n.rank) ?? 0) + 1);
    n.children?.forEach(walk);
  };
  walk(tree);
  const unknown = [...counts.keys()].filter((r) => current.index[r] === undefined);
  if (unknown.length) {
    console.warn(
      `[ranks] dataset uses ranks missing from its ladder: ${unknown.join(', ')}`
      + `\n  ladder: ${current.ranks.map((r) => r.id).join(' -> ')}`);
  }
}
