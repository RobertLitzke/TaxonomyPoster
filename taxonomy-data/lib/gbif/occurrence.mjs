// GBIF Occurrence API — used only to answer "which species are actually
// recorded in this region?", via counts rather than by downloading occurrences.
// The occurrence floor doubles as a quality filter: it drops vagrants, one-off
// plantings and misidentifications that would otherwise pad a regional poster
// with species nobody there would recognise.

import { gbifGet } from './client.mjs';

const FACET_PAGE = 1200;

/**
 * Every species of a clade recorded in a region, paging the speciesKey facet
 * so a large clade is never cut off at the facet limit.
 * @param {number|string} taxonKey  Backbone key of the clade.
 * @param {string} gadmGid          GADM id, e.g. 'USA.48_1' for Washington State.
 * @param {number} minCount         Minimum occurrence records per species.
 * @returns {Promise<Set<number>>}  Backbone speciesKeys present in the region.
 */
export async function speciesKeysInRegion(taxonKey, gadmGid, minCount = 1) {
  const keys = new Set();
  for (let offset = 0; ; offset += FACET_PAGE) {
    const res = await gbifGet('/occurrence/search', {
      taxonKey,
      gadmGid,
      facet: 'speciesKey',
      facetLimit: FACET_PAGE,
      facetOffset: offset || undefined, // omitted on the first page
      facetMincount: Math.max(1, minCount),
      limit: 0,
    });
    const counts = (res.facets ?? []).find((f) => f.field === 'SPECIES_KEY')?.counts ?? [];
    for (const c of counts) keys.add(Number(c.name));
    if (counts.length < FACET_PAGE) return keys;
  }
}

/** Number of occurrence records of one taxon (descendants included) in a region. */
export async function occurrenceCount(taxonKey, gadmGid) {
  const res = await gbifGet('/occurrence/search', { taxonKey, gadmGid, limit: 0 });
  return res.count ?? 0;
}
