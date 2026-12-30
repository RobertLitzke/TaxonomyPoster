// Generic nested-tree builder. Source-agnostic: it knows nothing about birds,
// GBIF, or any particular checklist — it just folds a flat list of taxon paths
// into the nested node shape described in schema.md.
//
// Input rows come from a source module (lib/sources/*.mjs) in this shape:
//
//   { path: [{ rank, name, common? }, ...],          // ancestors, outermost first
//     leaf: { name, rank?, common?, status?, count? } }  // the terminal taxon
//
// Output node shape:
//   { name, rank, common?, children?, count, status? }

// A fixed locale, so the name tie-break gives the same order on every machine.
const collator = new Intl.Collator('en');

/**
 * @param {object[]} rows                Source rows (see above).
 * @param {object}   opts
 * @param {{id: string, label: string}[]} opts.ladder  Ordered rank ladder.
 * @param {{name: string, rank: string, common?: string}} opts.root  Root node spec.
 * @param {string}   [opts.leafRank]     Rank id for leaves (default: last ladder rung).
 * @param {boolean}  [opts.keepOrder]    Keep rows in source order instead of sorting by count.
 * @returns {{tree: object}}
 */
export function buildTree(rows, opts = {}) {
  const ladder = opts.ladder ?? [];
  const rootSpec = opts.root ?? { name: 'Life', rank: 'root' };
  const leafRank = opts.leafRank ?? ladder[ladder.length - 1]?.id ?? 'species';

  // Key order here decides key order in the emitted JSON — keep it stable.
  const root = { name: rootSpec.name, rank: rootSpec.rank, common: rootSpec.common, children: [] };

  const index = new Map(); // full path key -> node, for O(1) lookup while inserting

  for (const row of rows) {
    let parent = root;
    let key = '';
    for (const step of row.path ?? []) {
      key += `${key ? '|' : ''}${step.rank}:${step.name}`;
      let node = index.get(key);
      if (!node) {
        node = { name: step.name, rank: step.rank, common: step.common, children: [] };
        parent.children.push(node);
        index.set(key, node);
      } else if (node.common === undefined && step.common !== undefined) {
        // A later row may carry a common name the first one lacked.
        node.common = step.common;
      }
      parent = node;
    }
    const leaf = { name: row.leaf.name, rank: row.leaf.rank ?? leafRank };
    if (row.leaf.common) leaf.common = row.leaf.common;
    if (row.leaf.status && row.leaf.status.length) leaf.status = row.leaf.status;
    if (row.leaf.count) leaf.count = row.leaf.count;
    parent.children.push(leaf);
  }

  rollupCounts(root, leafRank);
  if (!opts.keepOrder) sortTree(root);
  cleanEmpty(root);

  return { tree: root };
}

// count = number of leaves at/under a node.
function rollupCounts(node, leafRank) {
  if (node.rank === leafRank || !node.children || node.children.length === 0) {
    node.count = node.count ?? 1;
    return node.count;
  }
  let sum = 0;
  for (const c of node.children) sum += rollupCounts(c, leafRank);
  node.count = sum;
  return sum;
}

// Sort children by leaf count (desc), then name — deterministic and layout-friendly.
function sortTree(node) {
  if (!node.children) return;
  node.children.sort((a, b) => (b.count - a.count) || collator.compare(a.name, b.name));
  for (const c of node.children) sortTree(c);
}

// Drop empty children arrays on leaves for a tidy JSON.
function cleanEmpty(node) {
  if (node.children && node.children.length === 0) { delete node.children; return; }
  if (node.children) for (const c of node.children) cleanEmpty(c);
}

/** Count nodes per rank id. Ranks absent from the tree report 0. */
export function treeStats(root, ladder = []) {
  const s = {};
  for (const r of ladder) s[r.id] = 0;
  const walk = (n) => {
    s[n.rank] = (s[n.rank] ?? 0) + 1;
    if (n.children) n.children.forEach(walk);
  };
  walk(root);
  return s;
}

const PLURALS = { genus: 'genera', species: 'species', class: 'classes', subclass: 'subclasses', superclass: 'superclasses' };

/** English plural for a rank id, for the CLI's stats line. */
export function pluralRank(id) {
  if (PLURALS[id]) return PLURALS[id];
  if (id.endsWith('y')) return `${id.slice(0, -1)}ies`;
  return `${id}s`;
}

export const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
