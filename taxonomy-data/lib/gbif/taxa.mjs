// GBIF Species API helpers.

import { gbifGet, gbifPage } from './client.mjs';

/** The GBIF Backbone Taxonomy — the default checklist everything resolves against. */
export const BACKBONE_KEY = 'd7dddbf4-2cf0-4f39-9b2a-bb099caae36c';

/** GBIF's rank ladder, coarse to fine. There is no subfamily or tribe tier. */
export const GBIF_LADDER = [
  { id: 'kingdom', label: 'Kingdom' },
  { id: 'phylum', label: 'Phylum' },
  { id: 'class', label: 'Class' },
  { id: 'order', label: 'Order' },
  { id: 'family', label: 'Family' },
  { id: 'genus', label: 'Genus' },
  { id: 'species', label: 'Species' },
];

/** Match ranks accepted as a species-level name: the species itself or an infraspecific taxon. */
export const SPECIES_LEVEL_RANKS = new Set(['SPECIES', 'SUBSPECIES', 'VARIETY', 'SUBVARIETY', 'FORM', 'SUBFORM']);

/** Resolve a scientific name to a backbone usage. */
export async function matchName(name) {
  return gbifGet('/species/match', { name, strict: false });
}

/**
 * The candidates behind a name GBIF would not settle ("Amphibia" is a class and
 * several genera). Asked for only on failure: `verbose` is part of the cache key.
 */
export async function matchAlternatives(name) {
  const res = await gbifGet('/species/match', { name, strict: false, verbose: true });
  return res.alternatives ?? [];
}

/** Full record for one taxon key (carries a single preferred `vernacularName`). */
export async function taxonById(key) {
  return gbifGet(`/species/${key}`);
}

/** Every vernacular name recorded for one taxon (all languages; filter downstream). */
export async function vernacularNamesFor(key) {
  const res = await gbifGet(`/species/${key}/vernacularNames`, { limit: 1000 });
  return res.results ?? [];
}

/** Name usages of `name` in one checklist dataset (any rank or status). */
export async function usagesInDataset(name, datasetKey) {
  const res = await gbifGet('/species', { name, datasetKey, limit: 100 });
  return res.results ?? [];
}

/**
 * Every accepted, extant descendant of `key` at one rank. `key` must be a
 * usage key from `datasetKey` itself: each checklist has its own keys.
 * One paged sweep yields names, ancestry and inline vernacular names together.
 *
 * GBIF's isExtinct=false returns only taxa explicitly flagged extant, and whole
 * groups (most insects) carry no flag. `keepUnflagged` takes those as well.
 */
export async function listDescendants(key, rank, { datasetKey = BACKBONE_KEY, keepUnflagged = false, onPage } = {}) {
  const rows = await gbifPage('/species/search', {
    highertaxonKey: key,
    rank: String(rank).toUpperCase(),
    status: 'ACCEPTED',
    datasetKey,
    ...(keepUnflagged ? {} : { isExtinct: false }),
  }, { limit: 1000, onPage });
  return keepUnflagged ? rows.filter((r) => r.extinct !== true) : rows;
}

/** Accepted descendants at one rank that carry no extinct flag either way. */
export async function countUnflagged(key, rank, { datasetKey = BACKBONE_KEY } = {}) {
  const count = async (extra) => (await gbifGet('/species/search', {
    highertaxonKey: key, rank: String(rank).toUpperCase(), status: 'ACCEPTED', datasetKey, limit: 0, ...extra,
  })).count ?? 0;
  const [all, extinct, extant] = await Promise.all([count({}), count({ isExtinct: true }), count({ isExtinct: false })]);
  return all - extinct - extant;
}
