// GBIF source adapter — build a taxonomy from any clade in the GBIF backbone
// (or any other GBIF checklist, via --dataset-key).
//
// One paged /species/search sweep at rank=SPECIES gives us the whole leaf set
// with its ancestry and inline English names, so the species pass is a handful
// of requests regardless of clade size. Intermediate common names ("pine family",
// "beaked whales") come from one extra sweep per intermediate rank.
//
// Two filters matter a great deal here and are on by default:
//   status=ACCEPTED   drops synonyms and doubtful names
//   isExtinct=false   drops the fossil record, which otherwise dominates.
//                     Cetacea returns 695 species without it and 95 with it.
//                     It also drops species GBIF never flagged, which is most
//                     insects; --keep-unflagged drops only known-extinct ones.
//
// --taxon is always resolved in the backbone first. With --dataset-key the same
// name is then looked up in that checklist, because every checklist has its own
// usage keys. The region facet speaks backbone keys, so it is compared against
// each record's `nubKey` there.

import { cacheStats, configure, retrievedDate } from '../gbif/client.mjs';
import {
  BACKBONE_KEY, GBIF_LADDER, countUnflagged, listDescendants, matchAlternatives, matchName, taxonById, usagesInDataset,
} from '../gbif/taxa.mjs';
import { speciesKeysInRegion } from '../gbif/occurrence.mjs';
import { pickEnglish } from '../gbif/vernacular.mjs';
import { regionMeta, resolveRegion } from '../gbif/regions.mjs';
import { loadOverrides } from '../gbif/overrides.mjs';
import { defaultRoles } from '../roles.mjs';
import { capitalize } from '../build-tree.mjs';

const LADDER_IDS = GBIF_LADDER.map((r) => r.id);
const SPECIES_IDX = LADDER_IDS.indexOf('species');

/** Genus vernaculars in GBIF are sparse and frequently misleading, and the
 *  poster shows genera by their scientific name anyway — so we don't ask. */
const NO_VERNACULAR_RANKS = new Set(['genus']);

/** Resolve --taxon (a name or a numeric key) to a backbone usage. */
async function resolveTaxon(spec) {
  if (/^\d+$/.test(String(spec))) {
    const t = await taxonById(spec);
    return { key: Number(spec), name: t.canonicalName ?? t.scientificName, rank: String(t.rank).toLowerCase(), record: t };
  }
  const m = await matchName(spec);
  if (!m.usageKey || m.matchType === 'NONE') {
    const options = (await matchAlternatives(spec))
      .filter((a) => a.canonicalName === spec && a.status === 'ACCEPTED')
      .map((a) => `\n  ${a.usageKey}  ${a.scientificName} (${String(a.rank).toLowerCase()})`);
    throw new Error(options.length
      ? `--taxon "${spec}" is ambiguous in the GBIF backbone. Pass the numeric key instead:${options.join('')}`
      : `--taxon "${spec}" did not match anything in the GBIF backbone. ` +
        'It has no superfamilies, subfamilies or tribes; for those, use --source list.');
  }
  if (m.matchType !== 'EXACT') {
    throw new Error(`--taxon "${spec}" only matched ${String(m.matchType).toLowerCase()} (GBIF suggested "${m.canonicalName}"). Pass the exact name or its numeric key.`);
  }
  const record = await taxonById(m.usageKey);
  return { key: m.usageKey, name: m.canonicalName, rank: String(m.rank).toLowerCase(), record };
}

/**
 * Ladder ranks strictly between the root and species. A root whose own rank is
 * not on GBIF's ladder (a suborder, a tribe, an unranked clade) starts below
 * the deepest ladder rank in its classification.
 */
function intermediateRanks(root) {
  const idx = LADDER_IDS.indexOf(root.rank);
  if (idx >= SPECIES_IDX) throw new Error(`--taxon ${root.name} is a ${root.rank}; pick a taxon above species.`);
  if (idx >= 0) return LADDER_IDS.slice(idx + 1, SPECIES_IDX);
  const above = LADDER_IDS.slice(0, SPECIES_IDX).filter((r) => root.record?.[r]);
  const deepest = above[above.length - 1];
  return LADDER_IDS.slice(deepest ? LADDER_IDS.indexOf(deepest) + 1 : 0, SPECIES_IDX);
}

/** The usage key of the root inside a non-backbone checklist. */
async function keyInDataset(root, datasetKey) {
  const usages = await usagesInDataset(root.name, datasetKey);
  const accepted = usages.filter((u) => u.taxonomicStatus === 'ACCEPTED' && !u.synonym);
  const hit = accepted.find((u) => u.nubKey === root.key)
    ?? accepted.find((u) => String(u.rank).toLowerCase() === root.rank);
  if (!hit) throw new Error(`--taxon ${root.name} has no accepted usage in dataset ${datasetKey}.`);
  return hit.key;
}

/** English names for intermediate taxa, keyed by scientific name. */
async function intermediateCommonNames(rootKey, ranks, datasetKey, keepUnflagged) {
  const byName = new Map();
  const sweeps = await Promise.all(ranks
    .filter((rank) => !NO_VERNACULAR_RANKS.has(rank))
    .map((rank) => listDescendants(rootKey, rank, { datasetKey, keepUnflagged })));
  for (const rows of sweeps) {
    for (const r of rows) {
      const name = r.canonicalName ?? r.scientificName;
      if (!name || byName.has(name)) continue;
      const common = pickEnglish(r.vernacularNames);
      if (common) byName.set(name, common);
    }
  }
  return byName;
}

/**
 * Build a SourceResult from a GBIF clade.
 * @param {object} args  Parsed CLI args (see build-taxonomy.mjs).
 */
export async function load(args) {
  configure({ refresh: args.refresh, offline: args.offline });
  const datasetKey = args.datasetKey ?? BACKBONE_KEY;
  const backbone = datasetKey === BACKBONE_KEY;
  const minOccurrences = args.minOccurrences || 1;
  const keepUnflagged = !!args.keepUnflagged;

  if (!args.taxon) throw new Error('--source gbif needs --taxon (e.g. --taxon Cetacea)');
  const root = await resolveTaxon(args.taxon);
  const region = resolveRegion(args.region);
  const ranks = intermediateRanks(root);
  const searchKey = backbone ? root.key : await keyInDataset(root, datasetKey);

  process.stderr.write(`  GBIF: ${root.name} (${root.rank}, key ${searchKey})${region ? ` in ${region.label}` : ''}\n`);

  // The three lookups are independent; run them side by side.
  const [species, keep, commons] = await Promise.all([
    listDescendants(searchKey, 'species', {
      datasetKey,
      keepUnflagged,
      onPage: (n, total) => process.stderr.write(`\r  species: ${n}/${total}   `),
    }),
    region ? speciesKeysInRegion(root.key, region.gadmGid, minOccurrences) : null,
    intermediateCommonNames(searchKey, ranks, datasetKey, keepUnflagged),
  ]);
  process.stderr.write('\n');

  if (region) {
    process.stderr.write(`  region facet: ${keep.size} species recorded in ${region.label} (min ${minOccurrences} occurrences)\n`);
    if (!keep.size) throw new Error(`No species of ${root.name} recorded in ${region.label} — check the region id.`);
  }
  const inRegion = (r) => (backbone ? keep.has(r.key) || keep.has(r.speciesKey) : keep.has(r.nubKey));

  const overrides = loadOverrides(args.datasetId);
  const rows = [];
  const warnings = [];
  let skippedIncomplete = 0;
  let skippedRegion = 0;
  const seen = new Set();

  for (const r of species) {
    const name = r.canonicalName ?? r.species;
    if (!name) { skippedIncomplete++; continue; }
    if (keep && !inRegion(r)) { skippedRegion++; continue; }
    if (seen.has(name)) continue;
    seen.add(name);

    // The search result carries each ancestor as a plain rank-named field.
    const path = [];
    let incomplete = false;
    for (const rank of ranks) {
      const value = r[rank];
      if (!value) { incomplete = true; break; }
      path.push({ rank, name: value, common: overrides.get(value) ?? commons.get(value) });
    }
    if (incomplete) { skippedIncomplete++; continue; }

    rows.push({
      path,
      leaf: { name, rank: 'species', common: overrides.get(name) ?? pickEnglish(r.vernacularNames) },
    });
  }

  if (!keepUnflagged) {
    // Advice only, so a cache without these counts (--offline) must not fail the build.
    const unflagged = await countUnflagged(searchKey, 'species', { datasetKey }).catch(() => 0);
    if (unflagged > 0) {
      warnings.push(`${unflagged} species under ${root.name} have no extinct flag in GBIF and were left out` +
        `${region ? ' before the region filter' : ''}; --keep-unflagged includes them`);
    }
  }

  if (!rows.length) {
    throw new Error(`No usable species found under ${root.name}` +
      (backbone ? '.' : ` in dataset ${datasetKey} (this checklist may not flag extinct taxa; try --keep-unflagged).`));
  }
  if (skippedRegion) warnings.push(`${skippedRegion} species dropped as not recorded in ${region.label}`);

  const stats = cacheStats();
  process.stderr.write(`  cache: ${stats.hits} hit, ${stats.misses} fetched\n`);

  const rootCommon = overrides.get(root.name)
    ?? pickEnglish(root.record?.vernacularNames)
    ?? root.record?.vernacularName;

  const ladder = [
    { id: root.rank, label: capitalize(root.rank) },
    ...GBIF_LADDER.filter((r) => ranks.includes(r.id) || r.id === 'species'),
  ];

  return {
    ladder,
    root: { name: root.name, rank: root.rank, common: rootCommon },
    roles: defaultRoles(root.rank, ranks),
    meta: {
      source: backbone ? 'GBIF Backbone Taxonomy' : `GBIF checklist ${datasetKey}`,
      sourceUrl: `https://www.gbif.org/dataset/${datasetKey}`,
      region: regionMeta(region),
      minOccurrences: region ? minOccurrences : undefined,
      retrieved: retrievedDate(),
    },
    rows,
    notes: { skippedIncomplete, warnings },
  };
}
