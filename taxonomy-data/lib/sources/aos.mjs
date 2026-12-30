// AOS/NACC source adapter — American Ornithological Society "Check-list of North
// and Middle American Birds", exported as CSV with subspecies suppressed.
//
// CSV columns (subspecies=no export):
//   id, rank, common_name, french_name, order, family, subfamily, genus,
//   species (binomial), annotation, status_accidental, status_hawaiian,
//   status_introduced, status_nonbreeding, status_extinct, status_misplaced
//
// English names come from two committed lookups that the checklist itself does
// not carry: family names extracted from AviList v2025, order names curated by
// hand. Superfamilies are a curated tier (AviList/AOS have none) — see
// aos/family-superfamily.json.

import { readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseCsv } from '../csv.mjs';
import { binomialKey, readNames } from '../names.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const readJson = (name) => JSON.parse(readFileSync(join(here, 'aos', name), 'utf8'));
const FAMILY_NAMES = readJson('family-names.json');
const ORDER_NAMES = readJson('order-names.json');
const FAMILY_SUPERFAMILY = readJson('family-superfamily.json');

const STATUS_FLAGS = {
  accidental: 'status_accidental',
  hawaiian: 'status_hawaiian',
  introduced: 'status_introduced',
  nonbreeding: 'status_nonbreeding',
  extinct: 'status_extinct',
  misplaced: 'status_misplaced',
};

export const LADDER = [
  { id: 'class', label: 'Class' },
  { id: 'order', label: 'Order' },
  { id: 'superfamily', label: 'Superfamily' },
  { id: 'family', label: 'Family' },
  { id: 'subfamily', label: 'Subfamily' },
  { id: 'genus', label: 'Genus' },
  { id: 'species', label: 'Species' },
];

export const ROLES = {
  hub: 'class',
  leaf: 'species',
  colorRoots: ['order', 'superfamily'],
  blob: 'family',
  italic: ['genus', 'species'],
  linkWidth: { order: 3.2, family: 2 },
};

function rowStatuses(row) {
  const out = [];
  for (const [name, col] of Object.entries(STATUS_FLAGS)) {
    if (row[col] && String(row[col]).trim()) out.push(name);
  }
  return out;
}

/**
 * @param {object}   opts
 * @param {string}   opts.input       Path to the AOS checklist CSV.
 * @param {string[]} [opts.exclude]   Status names to drop (e.g. ['accidental','extinct']).
 * @param {boolean}  [opts.subfamily] Include the subfamily rank when present (default true).
 * @param {string}   [opts.names]     Name-list file; keep only these species (matched by binomial).
 * @returns {Promise<object>} SourceResult
 */
export async function load(opts = {}) {
  const exclude = new Set(opts.exclude ?? []);
  const includeSubfamily = opts.subfamily !== false;
  const rows = parseCsv(readFileSync(opts.input, 'utf8'));

  // Optional species filter, applied to rows before the tree is built, so
  // counts and sort order come out right without a second pass.
  let wanted = null;
  const matched = new Set();
  if (opts.names) {
    wanted = new Map();
    for (const n of readNames(opts.names)) {
      const key = binomialKey(n);
      if (key) wanted.set(key, n);
    }
  }

  const out = [];
  let skippedStatus = 0;
  let skippedIncomplete = 0;

  for (const row of rows) {
    if (row.rank && row.rank !== 'species') continue;
    const order = (row.order || '').trim();
    const family = (row.family || '').trim();
    const genus = (row.genus || '').trim();
    const sci = (row.species || '').trim();
    if (!order || !family || !genus || !sci) { skippedIncomplete++; continue; }
    if (wanted) {
      const key = binomialKey(sci);
      if (!wanted.has(key)) continue;
      matched.add(key);
    }

    const statuses = rowStatuses(row);
    if (statuses.some((s) => exclude.has(s))) { skippedStatus++; continue; }

    const path = [{ rank: 'order', name: order, common: ORDER_NAMES[order] }];
    // Superfamily sits between order and family for families that have a
    // widely-accepted one (curated; the checklist has no such column).
    const superfamily = FAMILY_SUPERFAMILY[family] || '';
    if (superfamily) path.push({ rank: 'superfamily', name: superfamily, common: undefined });
    path.push({ rank: 'family', name: family, common: FAMILY_NAMES[family] });
    const subfamily = includeSubfamily ? (row.subfamily || '').trim() : '';
    if (subfamily) path.push({ rank: 'subfamily', name: subfamily, common: undefined });
    path.push({ rank: 'genus', name: genus, common: undefined });

    const leaf = { name: sci, rank: 'species' };
    if (row.common_name && row.common_name.trim()) leaf.common = row.common_name.trim();
    if (statuses.length) leaf.status = statuses;

    out.push({ path, leaf });
  }

  let filter;
  if (wanted) {
    if (!out.length) throw new Error(`--names ${opts.names}: no species in the checklist matched.`);
    const unmatched = [...wanted].filter(([key]) => !matched.has(key)).map(([, original]) => original);
    filter = { matched: matched.size, total: wanted.size, unmatched };
  }

  return {
    ladder: LADDER,
    root: { name: 'Aves', rank: 'class', common: 'Birds' },
    roles: ROLES,
    meta: {
      source: 'American Ornithological Society — NACC checklist',
      sourceUrl: 'https://checklist.americanornithology.org/',
      // The CSV's download date: rebuilding from the same file reproduces it.
      retrieved: statSync(opts.input).mtime.toISOString().slice(0, 10),
    },
    rows: out,
    // The NACC checklist covers all of North & Middle America; the app prunes it
    // to a user's species list at render time, so it is a master tree, not a
    // finished poster set. A --names filter turns it into a finished set.
    masterTree: !wanted,
    notes: { skippedStatus, skippedIncomplete, filter },
  };
}
