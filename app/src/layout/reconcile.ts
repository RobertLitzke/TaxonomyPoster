// Editing a loaded layout against the master taxonomy: splicing in the
// superfamily tier for old saves, and reconciling the poster's species against a
// new target list. Both mutate the LayoutResult in place and never move a node
// that was already placed; only brand-new nodes get positions and colors.

import type { Frame } from '../interaction/frame';
import type { LayoutLink, LayoutNode, LayoutResult, TaxonNode } from '../types';
import { circleLabelText, fitCircleLabel } from '../render/labels';
import { shade, SPLICED_TINT, tint } from '../render/palette';
import { isLeaf as isLeafRank, ladder, parentOfLeafRank } from '../taxonomy/ranks';
import { collapseSingleChildChains, foldMonotypicGenera, leafCount, normalizeLeafName, resolveSpecies } from '../taxonomy/resolver';
import { childrenMap, recomputeDepths } from '../util/layout-tree';

/** Which side of its spoke a new node's label reads on. */
function sideFor(angle: number): 'left' | 'right' {
  return Math.cos(angle) >= 0 ? 'right' : 'left';
}

/**
 * Splice the superfamily tier into a loaded layout for saves made before it
 * existed. For every family still parented directly to an order, insert a new
 * superfamily node (per the current `master` taxonomy's family→superfamily
 * grouping) as an intermediate parent — WITHOUT moving any already-saved node.
 * Only the brand-new superfamily nodes get computed positions. Idempotent: a
 * family already under a superfamily is skipped, so re-running never doubles up.
 * Returns the number of superfamily nodes inserted. */
export function insertSuperfamilies(result: LayoutResult, master: TaxonNode): number {
  // Learn family → superfamily from the current master taxonomy.
  const famToSuper = new Map<string, string>();
  const learn = (n: TaxonNode): void => {
    if (n.rank === 'superfamily') {
      for (const c of n.children ?? []) if (c.rank === 'family') famToSuper.set(c.name, n.name);
    }
    n.children?.forEach(learn);
  };
  learn(master);
  if (!famToSuper.size) return 0;

  // Group qualifying families by (order node, superfamily). A family qualifies
  // only while still parented directly to an order — that's the old-save signal.
  const groups = new Map<string, { order: LayoutNode; sfName: string; families: LayoutNode[] }>();
  for (const n of result.nodes) {
    if (n.rank !== 'family') continue;
    const sfName = famToSuper.get(n.node.name);
    if (!sfName) continue;
    const order = n.parent;
    if (!order || order.rank !== 'order') continue;
    const key = `${order.id}||${sfName}`;
    let g = groups.get(key);
    if (!g) { g = { order, sfName, families: [] }; groups.set(key, g); }
    g.families.push(n);
  }
  if (!groups.size) return 0;

  const { cx, cy } = result;
  for (const { order, sfName, families } of groups.values()) {
    const familyTaxa = families.map((f) => f.node);
    const count = familyTaxa.reduce((s, t) => s + (t.count ?? 0), 0);
    const sfTaxon: TaxonNode = { name: sfName, rank: 'superfamily', count, children: familyTaxa };

    // Position the new node between the order and the centroid of its families.
    let sx = 0, sy = 0;
    for (const f of families) { sx += f.x; sy += f.y; }
    const x = order.x + 0.45 * (sx / families.length - order.x);
    const y = order.y + 0.45 * (sy / families.length - order.y);
    const angle = Math.atan2(y - cy, x - cx);
    const fit = fitCircleLabel(circleLabelText(undefined, sfName));

    const sfNode: LayoutNode = {
      id: `superfamily:${sfName}:${order.node.name}`,
      node: sfTaxon,
      rank: 'superfamily',
      depth: order.depth + 1,
      x, y, r: Math.max(12, fit.radius), angle,
      hue: order.color,
      hueIndex: order.hueIndex,
      hueShift: 0,
      lightJog: 0,
      color: tint(order.color, SPLICED_TINT),   // faint tint of the order hue for the tier
      stroke: order.stroke,
      parent: order,
      labelSide: sideFor(angle),
    };

    // Move the family taxa under the superfamily in the order's children list.
    const oKids = order.node.children ?? [];
    const famSet = new Set(familyTaxa);
    order.node.children = [...oKids.filter((c) => !famSet.has(c)), sfTaxon];

    // Re-parent family layout nodes + re-source their incoming links onto the
    // superfamily (keeping each link's color/curve); add the order→superfamily link.
    for (const f of families) {
      f.parent = sfNode;
      for (const lk of result.links) if (lk.target === f && lk.source === order) lk.source = sfNode;
    }
    result.nodes.push(sfNode);
    result.links.push({ id: `link:${sfNode.id}`, source: order, target: sfNode, color: shade(order.color, 0.05) });
  }

  // Family-and-below depths shifted by one; recompute from parent chains.
  recomputeDepths(result);
  return groups.size;
}

/** What {@link reconcileLayout} changed, for a status readout. */
export interface ReconcileResult {
  added: number;
  removed: number;
  /** Target names not found in the master taxonomy (misspellings, non-birds). */
  notFound: string[];
  addedNames: string[];
  removedNames: string[];
}

// Leaf-name matching is the resolver's `normalizeLeafName` — one definition, so
// layout leaves and target names can never drift apart.

/**
 * Reconcile a loaded layout against a target species list. Species leaves not in
 * the list are removed (and any ancestor left with no children is pruned away
 * too); species in the list but missing from the layout are added — each wired to
 * the correct taxonomic ancestors (created from the master taxonomy when they
 * aren't already in the layout and a fresh render of the list would show them) and
 * parked in a tidy stack just OUTSIDE `frame`, ready to drag into place. Every already-placed node keeps its position and
 * color untouched; only brand-new nodes get positions/colors (inherited from
 * their branch). Mutates `result` in place and returns what changed.
 *
 * `foldMonotypic` mirrors the "Fold single-species genera" control so added birds
 * match the rest of the poster: when on, a genus with exactly one bird in the
 * target list is shown as a single leaf (rank 'genus', named with the binomial),
 * and adding a second bird to a genus that is currently a folded leaf unfolds it
 * (inserts a real genus node on that leaf's spoke) instead of duplicating it.
 */
export function reconcileLayout(
  result: LayoutResult,
  master: TaxonNode,
  targetNames: string[],
  frame?: Frame | null,
  foldMonotypic = true,
): ReconcileResult {
  // The ladder decides what a species and a genus are here: on a world-mammals
  // poster the leaves are families and there is no fold tier at all.
  const leafRank = ladder().leaf;
  const parentRank = parentOfLeafRank();
  const canFold = foldMonotypic && parentRank !== null;

  const target = new Map<string, string>();
  // A one-word name can't be matched to a leaf; report it rather than drop it.
  const unusable: string[] = [];
  for (const n of targetNames) {
    const k = normalizeLeafName(n);
    if (k) target.set(k, n.trim());
    else if (n.trim()) unusable.push(`${n.trim()} (needs genus and species)`);
  }
  // The genus of a binomial leaf name. Only meaningful for species-level ladders;
  // elsewhere a leaf name is a single word and is its own group.
  const genusOf = (name: string): string =>
    (leafRank === 'species' ? name.trim().split(/\s+/)[0] : name.trim()) || name;

  // Master leaf → ancestor chain (first ring … leaf, skipping the hub).
  const chainByKey = new Map<string, TaxonNode[]>();
  const walkMaster = (n: TaxonNode, path: TaxonNode[]): void => {
    const p = n.rank === ladder().hub ? path : [...path, n];
    if (isLeafRank(n.rank) || !n.children?.length) {
      const k = normalizeLeafName(n.name); if (k) chainByKey.set(k, p); return;
    }
    for (const c of n.children ?? []) walkMaster(c, p);
  };
  walkMaster(master, []);

  // How many target birds fall in each genus — drives the fold-vs-unfold choice
  // (matches foldMonotypicGenera, which folds a genus with one *selected* species).
  const genusInChain = (chain: TaxonNode[], key: string): string => {
    const g = parentRank ? chain.find((t) => t.rank === parentRank) : undefined;
    return g ? g.name : genusOf(key);
  };
  const targetGenusCount = new Map<string, number>();
  for (const [k] of target) {
    const chain = chainByKey.get(k);
    if (!chain) continue;
    const g = genusInChain(chain, k);
    targetGenusCount.set(g, (targetGenusCount.get(g) ?? 0) + 1);
  }

  // Outgoing links by source, kept in step with every edit below so leaf tests
  // and child lookups never scan the whole link list.
  let out = childrenMap(result.links);
  const addLink = (lk: LayoutLink): void => {
    result.links.push(lk);
    const list = out.get(lk.source);
    if (list) list.push(lk); else out.set(lk.source, [lk]);
  };
  const moveLinkSource = (lk: LayoutLink, to: LayoutNode): void => {
    const from = out.get(lk.source);
    if (from) { const i = from.indexOf(lk); if (i >= 0) from.splice(i, 1); }
    lk.source = to;
    const list = out.get(to);
    if (list) list.push(lk); else out.set(to, [lk]);
  };

  // A leaf is a positioned node with no outgoing links — a species, including a
  // folded monotypic genus (rank 'genus' but named with a binomial).
  const isLeaf = (n: LayoutNode): boolean => n.depth > 0 && !(out.get(n)?.length);
  const currentKeys = new Set<string>();
  for (const n of result.nodes) if (isLeaf(n)) { const k = normalizeLeafName(n.node.name); if (k) currentKeys.add(k); }

  // ---- Remove species not in the target, pruning newly-childless ancestors. ----
  // Removals are collected and the node/link lists filtered once at the end.
  const removedNames: string[] = [];
  const removed = new Set<LayoutNode>();
  const removeNode = (n: LayoutNode): void => {
    removed.add(n);
    out.delete(n);
    const parent = n.parent;
    if (parent) {
      const siblings = out.get(parent);
      if (siblings) {
        const i = siblings.findIndex((l) => l.target === n);
        if (i >= 0) siblings.splice(i, 1);
      }
      const kids = parent.node.children;
      if (kids) { const i = kids.indexOf(n.node); if (i >= 0) kids.splice(i, 1); }
      if (parent.depth !== 0 && !(out.get(parent)?.length)) removeNode(parent);
    }
  };
  for (const n of [...result.nodes]) {
    // An ancestor pruned on an earlier pass is not a species to report.
    if (removed.has(n) || !isLeaf(n)) continue;
    const k = normalizeLeafName(n.node.name);
    if (k && !target.has(k)) { removedNames.push(n.node.common || n.node.name); removeNode(n); }
  }
  if (removed.size) {
    result.links = result.links.filter((l) => !removed.has(l.source) && !removed.has(l.target));
    result.nodes = result.nodes.filter((x) => !removed.has(x));
  }

  // ---- Add missing species. ----
  const hub = result.nodes.find((n) => n.depth === 0) ?? result.nodes[0];
  const { cx, cy } = result;
  const parkNodes: LayoutNode[] = [];   // brand-new nodes to park outside the frame
  const notFound: string[] = [...unusable];
  const addedNames: string[] = [];

  // Existing structure: above-genus ancestors by `rank|name`, plus the two shapes
  // a genus can take — an unfolded node (has children) or a folded leaf.
  const index = new Map<string, LayoutNode>();
  const genusNodeByName = new Map<string, LayoutNode>();
  const foldedLeafByGenus = new Map<string, LayoutNode>();
  for (const n of result.nodes) {
    index.set(`${n.rank}|${n.node.name}`, n);
    if (n.rank === parentRank) {
      if (isLeaf(n)) foldedLeafByGenus.set(genusOf(n.node.name), n);
      else genusNodeByName.set(n.node.name, n);
    }
  }

  /** Create + wire a new node under `parent` (park it for later positioning). */
  const makeNode = (taxon: TaxonNode, parent: LayoutNode, leaf: boolean): LayoutNode => {
    const ln: LayoutNode = {
      id: `${taxon.rank}:${taxon.name}:reconciled`,
      node: taxon, rank: taxon.rank, depth: parent.depth + 1,
      x: 0, y: 0, r: leaf ? 8 : 12, angle: 0,
      hue: parent.hue, hueIndex: parent.hueIndex, hueShift: parent.hueShift ?? 0, lightJog: parent.lightJog ?? 0,
      color: tint(parent.color, leaf ? 0.5 : 0.32), stroke: parent.stroke,
      parent, labelSide: 'right',
    };
    result.nodes.push(ln);
    parkNodes.push(ln);
    (parent.node.children = parent.node.children ?? []).push(taxon);
    addLink({ id: `link:${ln.id}`, source: parent, target: ln, color: shade(parent.hue || parent.color, 0.05) });
    return ln;
  };

  const childrenOf = (n: LayoutNode): LayoutNode[] => (out.get(n) ?? []).map((l) => l.target);

  /** Deepest ancestor (order…subfamily) already in the layout; the hub otherwise.
   *  Genus/species are handled separately, so this stops above the genus. */
  const findAnchor = (chain: TaxonNode[]): LayoutNode => {
    let anchor = hub;
    for (const t of chain) {
      if (t.rank === parentRank || isLeafRank(t.rank)) continue;
      const e = index.get(`${t.rank}|${t.name}`);
      if (e) anchor = e;
    }
    return anchor;
  };

  // The groups a fresh render of the target list would show above each species. A group
  // with one subgroup absorbs it there, so a missing ancestor is often missing on purpose.
  const shownAbove = new Map<string, Set<string>>();
  const { tree } = resolveSpecies(master, targetNames);
  const walkShown = (n: TaxonNode, path: string[]): void => {
    if (!n.children?.length) { const k = normalizeLeafName(n.name); if (k) shownAbove.set(k, new Set(path)); return; }
    for (const c of n.children) walkShown(c, [...path, `${n.rank}|${n.name}`]);
  };
  if (tree) walkShown(collapseSingleChildChains(foldMonotypic ? foldMonotypicGenera(tree) : tree), []);
  // Ranks this poster draws: one it has nowhere (a save from before the data had
  // subfamilies) is not started for the sake of a new species.
  const ranksDrawn = new Set([ladder().blob, ...result.nodes.map((n) => n.rank)]);
  const created = new Set<LayoutNode>();

  /** The group a new genus or species belongs under, making the missing ones between
   *  `anchor` and the genus. The first ring is made whenever the whole branch is new. */
  const ensureGroups = (anchor: LayoutNode, chain: TaxonNode[], shown: Set<string> | undefined): LayoutNode => {
    let parent = anchor;
    const from = chain.findIndex((t) => index.get(`${t.rank}|${t.name}`) === anchor) + 1;
    chain.slice(from).forEach((t, i) => {
      if (t.rank === parentRank || isLeafRank(t.rank)) return;
      const key = `${t.rank}|${t.name}`;
      const firstRing = anchor === hub && i === 0;
      if (!firstRing && !(shown?.has(key) && ranksDrawn.has(t.rank))) return;
      parent = makeNode({ name: t.name, rank: t.rank, common: t.common, count: 0, children: [] }, parent, false);
      index.set(key, parent);
      created.add(parent);
    });
    return parent;
  };

  const addSpeciesLeaf = (parent: LayoutNode, sEntry: TaxonNode): void => {
    makeNode({ name: sEntry.name, rank: leafRank, common: sEntry.common, count: leafCount(sEntry), children: [] }, parent, true);
  };

  for (const [k, orig] of target) {
    if (currentKeys.has(k)) continue;
    const chain = chainByKey.get(k);
    if (!chain) { notFound.push(orig); continue; }
    const sEntry = chain.find((t) => isLeafRank(t.rank)) ?? chain[chain.length - 1];
    const genusName = genusInChain(chain, k);

    // A) Genus is already an unfolded node → hang the species on it.
    const gNode = genusNodeByName.get(genusName);
    if (gNode) { addSpeciesLeaf(gNode, sEntry); currentKeys.add(k); addedNames.push(orig); continue; }

    // B) Genus is currently a folded leaf → unfold it: insert a real genus node on
    //    that leaf's spoke and demote the leaf to a species child (keeping its spot).
    const folded = foldedLeafByGenus.get(genusName);
    if (folded) {
      const fp = folded.parent ?? hub;
      const gx = fp.x + 0.45 * (folded.x - fp.x);
      const gy = fp.y + 0.45 * (folded.y - fp.y);
      const angle = Math.atan2(gy - cy, gx - cx);
      const gTaxon: TaxonNode = { name: genusName, rank: parentRank ?? leafRank, count: 0, children: [] };
      const gn: LayoutNode = {
        id: `${parentRank}:${genusName}:reconciled`, node: gTaxon, rank: parentRank ?? leafRank, depth: fp.depth + 1,
        x: gx, y: gy, r: 12, angle,
        hue: fp.hue, hueIndex: fp.hueIndex, hueShift: fp.hueShift ?? 0, lightJog: fp.lightJog ?? 0,
        color: tint(fp.color, 0.32), stroke: fp.stroke, parent: fp,
        labelSide: sideFor(angle),
      };
      result.nodes.push(gn);
      const fk = fp.node.children;
      if (fk) { const i = fk.indexOf(folded.node); if (i >= 0) fk.splice(i, 1); }
      (fp.node.children = fp.node.children ?? []).push(gTaxon);
      addLink({ id: `link:${gn.id}`, source: fp, target: gn, color: shade(fp.hue || fp.color, 0.05) });
      folded.rank = leafRank; folded.node.rank = leafRank; folded.parent = gn;
      gTaxon.children!.push(folded.node);
      for (const lk of result.links) if (lk.target === folded) moveLinkSource(lk, gn);
      genusNodeByName.set(genusName, gn);
      foldedLeafByGenus.delete(genusName);
      addSpeciesLeaf(gn, sEntry);
      currentKeys.add(k); addedNames.push(orig); continue;
    }

    // C) Neither — attach at the deepest existing ancestor, matching how it already
    //    holds its birds so added birds inherit the poster's fold/collapse choices.
    const anchor = findAnchor(chain);
    const bareSpecies = childrenOf(anchor).filter((c) => isLeafRank(c.rank));
    const directGenera = new Set(bareSpecies.map((c) => genusOf(c.node.name)));
    if (bareSpecies.length && (directGenera.size === 0 || directGenera.has(genusName))) {
      // The ancestor's genus is collapsed (birds hang straight off it, e.g. loons
      // under Gaviiformes) — add this one the same flat way.
      addSpeciesLeaf(anchor, sEntry);
    } else {
      const shown = shownAbove.get(k);
      const parent = ensureGroups(anchor, chain, shown);
      if (canFold && (targetGenusCount.get(genusName) ?? 0) === 1) {
        // Sole species in its genus - a single folded leaf at the genus rank,
        // named with the binomial.
        makeNode({ name: sEntry.name, rank: parentRank as string, common: sEntry.common, count: leafCount(sEntry), children: [] }, parent, true);
      } else if (parentRank && !(created.has(parent) && !shown?.has(`${parentRank}|${genusName}`))) {
        const gn = makeNode({ name: genusName, rank: parentRank, count: 0, children: [] }, parent, false);
        genusNodeByName.set(genusName, gn);
        addSpeciesLeaf(gn, sEntry);
      } else {
        addSpeciesLeaf(parent, sEntry);
      }
    }
    currentKeys.add(k); addedNames.push(orig);
  }

  // ---- Fold single-species genera the edits left redundant. ----
  // When folding is on, a genus node reduced to a single bird (e.g. a removal took
  // its only sibling) is dropped and that bird is reconnected straight to the
  // grandparent — the automated form of the Delete-key pass-through. The bird's
  // position is untouched; only the redundant genus circle goes. Skipped when
  // folding is off, where a genus node around a lone species is the wanted shape.
  if (canFold) {
    for (const g of [...result.nodes]) {
      if (g.rank !== parentRank) continue;
      // A fold only touches its own genus and the parent's list, so the map
      // still answers correctly for every other genus.
      const kids = (out.get(g) ?? []).map((l) => l.target);
      if (kids.length !== 1) continue;                 // 0 kids can't happen (pruned); >1 stays a genus
      const child = kids[0];
      const parent = g.parent;
      if (!parent) continue;
      const gToChild = result.links.find((l) => l.source === g && l.target === child);
      const color = gToChild ? gToChild.color : shade(parent.hue || parent.color, 0.05);
      result.links = result.links.filter((l) => l.target !== g && l.source !== g);
      result.links.push({ id: `link:${child.id}`, source: parent, target: child, color });
      result.nodes = result.nodes.filter((n) => n !== g);
      child.parent = parent;                           // position (child.x/child.y) left as-is
      const pk = parent.node.children;
      if (pk) { const i = pk.indexOf(g.node); if (i >= 0) pk.splice(i, 1, child.node); else pk.push(child.node); }
    }
  }

  // Roll species counts up the whole tree so new intermediates get real counts
  // (existing radii aren't recomputed, so this never moves an already-placed node).
  out = childrenMap(result.links);
  const rollup = (ln: LayoutNode): number => {
    const kids = (out.get(ln) ?? []).map((l) => l.target);
    if (!kids.length) { ln.node.count = leafCount(ln.node); return ln.node.count; }
    let s = 0; for (const c of kids) s += rollup(c);
    ln.node.count = s; return s;
  };
  rollup(hub);

  // Park the brand-new nodes in a column stack just past the frame's right edge.
  const box = frame
    ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
    : { x: 0, y: 0, w: result.width, h: result.height };
  const startX = box.x + box.w + 40;
  const rowGap = 26, colGap = 210;
  const rows = Math.max(6, Math.floor(box.h / rowGap));
  parkNodes.forEach((n, i) => {
    const col = Math.floor(i / rows), row = i % rows;
    n.x = startX + col * colGap;
    n.y = box.y + 20 + row * rowGap;
    n.angle = Math.atan2(n.y - cy, n.x - cx);
    n.labelSide = sideFor(n.angle);
  });

  // Depths shifted for any new subtree; recompute all from parent chains.
  recomputeDepths(result);

  return { added: addedNames.length, removed: removedNames.length, notFound, addedNames, removedNames };
}
