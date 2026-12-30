// Curated-name-list source — resolve a committed list of scientific names
// through GBIF and build the hierarchy from what comes back.
//
// This is the entry point for poster subjects that are not a clade. "Trees of
// Washington" is the motivating case: tree is a growth habit, and GBIF has no
// habit field, so no query can express it. The species set is therefore
// hand-authored and reviewed, and GBIF supplies only the classification and the
// English names.
//
// Because the output ends up on something printed, matching is strict: only an
// exact match to a species (or infraspecific) name is accepted. Anything else is
// a hard error naming the substitution GBIF would have made, never a silent
// correction.

import { resolve } from 'node:path';
import { cacheStats, configure, retrievedDate } from '../gbif/client.mjs';
import { BACKBONE_KEY, GBIF_LADDER, SPECIES_LEVEL_RANKS, matchName, vernacularNamesFor } from '../gbif/taxa.mjs';
import { occurrenceCount } from '../gbif/occurrence.mjs';
import { pickEnglish } from '../gbif/vernacular.mjs';
import { regionMeta, resolveRegion } from '../gbif/regions.mjs';
import { loadOverrides } from '../gbif/overrides.mjs';
import { capitalize } from '../build-tree.mjs';
import { readNames } from '../names.mjs';
import { pkgRelative } from '../paths.mjs';
import { mapPool } from '../pool.mjs';
import { defaultRoles } from '../roles.mjs';

/** Requests in flight at once. The client still spaces their starts. */
const CONCURRENCY = 4;

/** Ranks we will consider as tiers, coarse to fine, excluding the leaf. */
const CANDIDATE_RANKS = GBIF_LADDER.map((r) => r.id).filter((id) => id !== 'species');

/** English name for a taxon key, or undefined. Cached like everything else. */
async function commonFor(key) {
  return pickEnglish(await vernacularNamesFor(key));
}

/** Why a match result is not acceptable, or null when it is. */
function matchProblem(name, m) {
  if (!m.usageKey || m.matchType === 'NONE') return `${name} — no match in the GBIF backbone`;
  if (m.matchType !== 'EXACT') {
    return `${name} — only a ${String(m.matchType).toLowerCase()} match (GBIF would substitute ` +
      `${String(m.rank).toLowerCase()} "${m.canonicalName}"); fix the spelling or use the accepted name`;
  }
  if (!SPECIES_LEVEL_RANKS.has(m.rank)) {
    return `${name} — GBIF resolves this to a ${String(m.rank).toLowerCase()}, not a species`;
  }
  if (m.status && m.status !== 'ACCEPTED') {
    return `${name} — GBIF calls this a ${String(m.status).toLowerCase()} of "${m.species ?? m.canonicalName}"; use the accepted name`;
  }
  return null;
}

export async function load(args) {
  configure({ refresh: args.refresh, offline: args.offline });
  if (!args.names) throw new Error('--source list needs --names <file>');

  const namesPath = resolve(args.names);
  const names = readNames(namesPath);
  if (!names.length) throw new Error(`${namesPath} contains no names`);

  const region = resolveRegion(args.region);
  const minOccurrences = args.minOccurrences || 1;
  const overrides = loadOverrides(args.datasetId);

  // 1. Resolve every name, strictly.
  let done = 0;
  const results = await mapPool(names, CONCURRENCY, async (name) => {
    const m = await matchName(name);
    process.stderr.write(`\r  matched ${++done}/${names.length}   `);
    return { input: name, m };
  });
  process.stderr.write('\n');
  const problems = results.map(({ input, m }) => matchProblem(input, m)).filter(Boolean);
  if (problems.length) {
    throw new Error(
      `${problems.length} of ${names.length} names in ${namesPath} did not resolve cleanly:\n` +
      problems.map((p) => `    ${p}`).join('\n'));
  }
  let matches = results;

  // 2. Optional regional evidence: one occurrence count per name, so the check
  //    never depends on how many other species the region holds.
  const warnings = [];
  if (region) {
    const counts = await mapPool(matches, CONCURRENCY,
      ({ m }) => occurrenceCount(m.speciesKey ?? m.usageKey, region.gadmGid));
    const before = matches.length;
    matches = matches.filter(({ input }, i) => {
      if (counts[i] >= minOccurrences) return true;
      warnings.push(`${input}: ${counts[i]} record(s) in ${region.label}, below ${minOccurrences} — dropped`);
      return false;
    });
    process.stderr.write(`  region: kept ${matches.length}/${before} in ${region.label}\n`);
    if (!matches.length) throw new Error(`Nothing in ${namesPath} is recorded in ${region.label}.`);
  }

  // 3. Keep only the tiers that actually branch. A rank where every species
  //    shares one value (Plantae, Tracheophyta) is a pass-through that adds a
  //    ring of nothing to the poster.
  const distinct = {};
  for (const rank of CANDIDATE_RANKS) {
    distinct[rank] = new Set(matches.map((x) => x.m[rank]).filter(Boolean));
  }
  const complete = (rank) => distinct[rank].size && matches.every((x) => x.m[rank]);
  const tiers = CANDIDATE_RANKS.filter((rank) =>
    complete(rank) && (distinct[rank].size > 1 || rank === 'genus'));

  // 4. English names for every distinct intermediate taxon and every leaf.
  const lookups = [];
  for (const rank of tiers) {
    if (rank === 'genus') continue; // genus circles show the scientific name
    for (const value of distinct[rank]) {
      const key = matches.find((x) => x.m[rank] === value)?.m[`${rank}Key`];
      if (key && !overrides.has(value)) lookups.push({ name: value, key });
    }
  }
  for (const { m } of matches) {
    const name = m.canonicalName ?? m.species;
    if (!overrides.has(name)) lookups.push({ name, key: m.usageKey });
  }
  const found = await mapPool(lookups, CONCURRENCY, ({ key }) => commonFor(key));
  const commons = new Map(overrides);
  lookups.forEach(({ name }, i) => { if (found[i] && !commons.has(name)) commons.set(name, found[i]); });

  // 5. Rows.
  const rows = matches.map(({ m }) => {
    const name = m.canonicalName ?? m.species;
    return {
      path: tiers.map((rank) => ({ rank, name: m[rank], common: commons.get(m[rank]) })),
      leaf: { name, rank: 'species', common: commons.get(name) },
    };
  });

  // 6. Root: a synthetic one when --root-name is given, else the deepest shared ancestor.
  let root;
  if (args.rootName) {
    root = { name: args.rootName, rank: args.rootRank ?? 'root' };
  } else {
    const shared = CANDIDATE_RANKS.filter((r) => distinct[r].size === 1 && complete(r));
    const rank = shared[shared.length - 1] ?? 'kingdom';
    const name = [...distinct[rank]][0];
    const key = matches[0].m[`${rank}Key`];
    root = { name, rank, common: overrides.get(name) ?? (key ? await commonFor(key) : undefined) };
  }

  const ladder = [
    { id: root.rank, label: capitalize(root.rank) },
    ...tiers.filter((t) => t !== root.rank).map((id) => ({ id, label: capitalize(id) })),
    { id: 'species', label: 'Species' },
  ];
  const inner = ladder.map((r) => r.id).filter((id) => id !== root.rank && id !== 'species');

  const stats = cacheStats();
  process.stderr.write(`  cache: ${stats.hits} hit, ${stats.misses} fetched\n`);

  return {
    ladder,
    root,
    roles: defaultRoles(root.rank, inner),
    meta: {
      source: 'Curated species list, classified against the GBIF Backbone Taxonomy',
      sourceUrl: `https://www.gbif.org/dataset/${BACKBONE_KEY}`,
      speciesList: pkgRelative(namesPath),
      region: regionMeta(region),
      minOccurrences: region ? minOccurrences : undefined,
      retrieved: retrievedDate(),
    },
    rows,
    notes: { warnings },
  };
}
