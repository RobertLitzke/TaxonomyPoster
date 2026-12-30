// AviList source adapter — every bird family in the world, down from class Aves.
//
// AviList v2025 is the unified global checklist, and it knows exactly two ranks
// above the species that matter here: order and family. Everything between the
// class and the family (major clades, suborders, parvorders, superfamilies) is a
// curated outline in avilist/higher-taxa.json.
//
// Two committed files, so this source is offline and dep-free:
//   avilist/families.json     extracted from the AviList workbook (extract-avilist.py),
//                             with the extraction date
//   avilist/higher-taxa.json  the hand-kept outline that arranges those families
//
// The outline is checked against AviList on every build. A family it misses,
// repeats or invents, or one it files under the wrong order, is a hard error: a
// printed poster is the wrong place to discover a slip in a hand-kept tree.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'avilist');
const readJson = (name) => JSON.parse(readFileSync(join(DIR, name), 'utf8'));

const LADDER = [
  { id: 'class', label: 'Class' },
  { id: 'clade', label: 'Major clade' },
  { id: 'subclade', label: 'Subclade' },
  { id: 'order', label: 'Order' },
  { id: 'suborder', label: 'Suborder' },
  { id: 'infraorder', label: 'Infraorder' },
  { id: 'parvorder', label: 'Parvorder' },
  { id: 'superfamily', label: 'Superfamily' },
  { id: 'family', label: 'Family' },
];

const ROLES = {
  hub: 'class',
  leaf: 'family',
  colorRoots: ['clade', 'order', 'parvorder', 'superfamily'],
  blob: 'family',
  italic: [],
  linkWidth: { clade: 3.2, subclade: 2.6, order: 2.4, suborder: 2, infraorder: 2, parvorder: 2, superfamily: 1.8 },
};

/** AviList writes "Ducks, Swans, and Geese"; the poster's labels use an ampersand. */
function posterEnglish(english) {
  return english.replace(/,? and /g, ' & ');
}

/** The English label for a family; a dagger marks one with no living species. */
function familyLabel(f) {
  const name = posterEnglish(f.english);
  return f.extinct === f.species ? `${name} †` : name;
}

/** Walk the outline, yielding one source row per family, in outline order. */
function outlineRows(outline, byName) {
  const rows = [];
  const seen = new Set();
  const problems = [];

  const walk = (node, path, order) => {
    for (const child of node.children) {
      if (typeof child !== 'string') {
        const step = { rank: child.rank, name: child.name };
        if (child.common) step.common = child.common;
        walk(child, [...path, step], child.rank === 'order' ? child.name : order);
        continue;
      }
      const f = byName.get(child);
      if (!f) { problems.push(`${child}: not a family in AviList`); continue; }
      if (seen.has(child)) { problems.push(`${child}: listed twice`); continue; }
      seen.add(child);
      if (f.order !== order) problems.push(`${child}: outline says ${order}, AviList says ${f.order}`);
      rows.push({ path, leaf: { name: f.family, common: familyLabel(f), count: f.species } });
    }
  };
  walk(outline, [], null);

  for (const name of byName.keys()) {
    if (!seen.has(name)) problems.push(`${name}: missing from the outline`);
  }
  if (problems.length) {
    throw new Error(`higher-taxa.json disagrees with AviList:\n  ${problems.join('\n  ')}`);
  }
  return rows;
}

export function load() {
  const { families, extracted } = readJson('families.json');
  const rows = outlineRows(readJson('higher-taxa.json'), new Map(families.map((f) => [f.family, f])));
  return {
    ladder: LADDER,
    root: { name: 'Aves', rank: 'class', common: 'Birds' },
    roles: ROLES,
    unit: { one: 'family', many: 'families' },
    // The outline is arranged by relationship, which a count sort would scramble.
    keepOrder: true,
    meta: {
      source: 'AviList v2025; higher groups after Stiller et al. 2024 and Oliveros et al. 2019',
      sourceUrl: 'https://www.avilist.org/checklist/v2025/',
      retrieved: extracted,
    },
    rows,
  };
}
