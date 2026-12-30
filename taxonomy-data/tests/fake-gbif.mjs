// Stands in for api.gbif.org. Preloaded into the CLI with --import, it answers from the
// small backbone below; any other request fails, so a test can never reach the network.
//
// FAKE_GBIF_LOG=<file> records each request. FAKE_GBIF_FAIL=<n> makes the first n fail
// with a 503. FAKE_GBIF_PAGE=<n> caps a search page, to exercise paging.
import { appendFileSync } from 'node:fs';

const eng = (...names) => names.map((vernacularName) => ({ vernacularName, language: 'eng' }));
const higher = {
  Testalia: { key: 1, rank: 'ORDER', kingdom: 'Animalia', phylum: 'Chordata', class: 'Mammalia', order: 'Testalia', vernacularNames: eng('Test Animals') },
  Alphidae: { key: 11, rank: 'FAMILY', order: 'Testalia', family: 'Alphidae', vernacularNames: eng('alpha family') },
  Betidae: { key: 12, rank: 'FAMILY', order: 'Testalia', family: 'Betidae' },
};
const sp = (key, name, family, extinct, count, vernacularNames) => ({
  key, speciesKey: key, nubKey: key, canonicalName: name, species: name, scientificName: `${name} L.`,
  rank: 'SPECIES', kingdom: 'Animalia', phylum: 'Chordata', class: 'Mammalia', order: 'Testalia', family,
  genus: name.split(' ')[0], extinct, count, vernacularNames,
});
export const SPECIES = [
  sp(101, 'Alpha prima', 'Alphidae', false, 500, eng('First Alpha', 'First Alpha', 'Old Alpha')),
  sp(102, 'Alpha secunda', 'Alphidae', false, 50, eng('SECOND ALPHA')),
  sp(103, 'Beta unica', 'Betidae', false, 5, [{ vernacularName: 'Bêta', language: 'fra' }]),
  sp(104, 'Beta ignota', 'Betidae', undefined, 40, eng('Unflagged Beta')), // no extinct flag
  sp(105, 'Beta fossilis', 'Betidae', true, 0, []),
  { ...sp(106, 'Gamma vaga', undefined, false, 40, []), family: undefined }, // no family
];
const keyOf = (r) => ({ kingdomKey: 9001, phylumKey: 9002, classKey: 9003, orderKey: 1, familyKey: higher[r.family]?.key, genusKey: 9100 + r.key });
const exact = (r, extra) => ({ usageKey: r.key, matchType: 'EXACT', status: 'ACCEPTED', ...r, ...keyOf(r), ...extra });

function answer(path, q) {
  if (path === '/species/match') {
    const name = q.get('name');
    if (higher[name]) return exact({ ...higher[name], canonicalName: name });
    const s = SPECIES.find((x) => x.canonicalName === name);
    if (s) return exact(s);
    if (name === 'Alpha vetus') return exact(SPECIES[0], { canonicalName: name, status: 'SYNONYM' });
    if (name === 'Alpha primma') return exact(SPECIES[0], { matchType: 'FUZZY' });
    if (name === 'Doublia') {
      return { matchType: 'NONE', ...(q.get('verbose') ? { alternatives: [
        { usageKey: 71, canonicalName: name, scientificName: 'Doublia', rank: 'CLASS', status: 'ACCEPTED' },
        { usageKey: 72, canonicalName: name, scientificName: 'Doublia Smith', rank: 'GENUS', status: 'SYNONYM' },
      ] } : {}) };
    }
    return { matchType: 'NONE' };
  }
  if (path === '/species/search') {
    const flag = q.get('isExtinct');
    const pool = q.get('rank') === 'SPECIES' ? SPECIES
      : Object.entries(higher).map(([canonicalName, h]) => ({ ...h, canonicalName, extinct: false })).filter((h) => h.rank === q.get('rank'));
    const all = pool.filter((r) => flag === null || r.extinct === (flag === 'true'));
    const offset = Number(q.get('offset') ?? 0);
    const size = Math.min(Number(q.get('limit') ?? 20), Number(process.env.FAKE_GBIF_PAGE ?? 1e9));
    // Real pages are as long as asked; a short one here advances by `limit`, so re-slice by page number.
    const page = Number(q.get('limit')) ? offset / Number(q.get('limit')) : 0;
    const results = all.slice(page * size, (page + 1) * size);
    return { count: all.length, results, endOfRecords: (page + 1) * size >= all.length };
  }
  if (path === '/occurrence/search') {
    if (q.get('facet')) {
      const min = Number(q.get('facetMincount'));
      return { facets: [{ field: 'SPECIES_KEY', counts: SPECIES.filter((s) => s.count >= min).map((s) => ({ name: String(s.key), count: s.count })) }] };
    }
    return { count: SPECIES.find((s) => s.key === Number(q.get('taxonKey')))?.count ?? 0 };
  }
  const byKey = path.match(/^\/species\/(\d+)(\/vernacularNames)?$/);
  if (byKey) {
    const all = [...SPECIES, ...Object.entries(higher).map(([canonicalName, h]) => ({ ...h, canonicalName }))];
    const hit = all.find((r) => r.key === Number(byKey[1]));
    if (byKey[2]) return { results: hit?.vernacularNames ?? [] };
    if (hit) return hit;
  }
  return null;
}

let failures = Number(process.env.FAKE_GBIF_FAIL ?? 0);
globalThis.fetch = async (input) => {
  const url = new URL(String(input));
  if (process.env.FAKE_GBIF_LOG) appendFileSync(process.env.FAKE_GBIF_LOG, `${url}\n`);
  if (failures-- > 0) return new Response('busy', { status: 503, headers: { 'retry-after': '0.01' } });
  const body = url.origin === 'https://api.gbif.org' ? answer(url.pathname.replace('/v1', ''), url.searchParams) : null;
  return body ? Response.json(body) : new Response('not in the fake', { status: 404, statusText: 'Not in the fake' });
};
