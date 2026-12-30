import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { allLeafNames, parseDataset } from '../../src/taxonomy/dataset';
import { assertLadderCovers, BIRD_LADDER, isColorRoot, ladder, makeLadder, parentOfLeafRank, pluralLabel, rankIndex, setLadder } from '../../src/taxonomy/ranks';
import {
  collapseSingleChildChains, collapseToDepth, foldMonotypicGenera, leafCount, normalizeLeafName, parseSpeciesList, resolveSpecies,
} from '../../src/taxonomy/resolver';
import type { TaxonNode } from '../../src/types';
import { fixtureFile, fixtureTree, LADDER, SPECIES_COUNT } from '../fixture';

const entry = { id: 'fictia', label: 'Fictia', file: 'x.json' };
const find = (t: TaxonNode, name: string): TaxonNode | undefined => (t.name === name ? t : t.children?.map((c) => find(c, name)).find(Boolean));

beforeEach(() => setLadder(parseDataset(fixtureFile(), entry).ladder));
afterEach(() => setLadder(BIRD_LADDER));

describe('species lists', () => {
  it('ignores comments and blank lines', () => {
    expect(parseSpeciesList('# a\r\n\n  Prima speciesa \n')).toEqual(['Prima speciesa']);
  });
  it('matches on the binomial, whatever the case or subspecies', () => {
    expect(normalizeLeafName(' PRIMA  speciesA minor')).toBe('prima speciesa');
    expect(normalizeLeafName('Prima')).toBe('');
  });
  it('matches whole names where leaves are not species', () => {
    setLadder(makeLadder({ ranks: LADDER.slice(0, 3) }));
    expect(normalizeLeafName('Primidae')).toBe('primidae');
  });
});

describe('resolveSpecies', () => {
  it('keeps only the asked-for leaves and recounts', () => {
    const r = resolveSpecies(fixtureTree(), ['prima speciesa', 'Prima speciesb', 'Sola speciesa', 'Nihil nullum', 'Prima']);
    expect(r.matched).toBe(3);
    expect(r.tree!.count).toBe(3);
    expect(r.tree!.children!.map((c) => c.name)).toEqual(['Primales', 'Mediales']);
    expect(r.unmatched).toEqual(['Prima (needs genus and species)', 'Nihil nullum']);
  });
  it('leaves the master tree untouched', () => {
    const master = fixtureTree();
    resolveSpecies(master, ['Prima speciesa']);
    expect(master).toEqual(fixtureTree());
  });
  it('returns no tree when nothing matches', () => {
    expect(resolveSpecies(fixtureTree(), ['Nihil nullum']).tree).toBeNull();
  });
  it('keeps a family leaf\'s own species count', () => {
    setLadder(makeLadder({ ranks: LADDER.slice(0, 3) }));
    const master: TaxonNode = { name: 'R', rank: 'class', count: 0, children: [{ name: 'Fam', rank: 'family', count: 40 }, { name: 'Gam', rank: 'family', count: 0 }] };
    expect(resolveSpecies(master, ['Fam', 'Gam']).tree!.count).toBe(41);
    expect(leafCount({ name: 'x', rank: 'family', count: 0 })).toBe(1);
  });
});

describe('simplifying the tree', () => {
  it('folds a one-species genus into its species', () => {
    const t = foldMonotypicGenera(fixtureTree());
    const fam = find(t, 'Primidae')!;
    expect(fam.children!.map((c) => c.name)).toEqual(['Prima', 'Secunda', 'Tertia speciesa']);
    expect(fam.children![2]).toMatchObject({ rank: 'genus', common: 'Tertia number 1' });
    expect(allLeafNames(t, 'species')).toHaveLength(SPECIES_COUNT);
  });
  it('drops a lone genus between a family and its species, never the root', () => {
    const t = collapseSingleChildChains(fixtureTree());
    expect(find(t, 'Media')).toBeUndefined();
    expect(find(t, 'Medidae')!.children).toHaveLength(7);
    const only = collapseSingleChildChains({ ...fixtureTree(), children: fixtureTree().children!.slice(0, 1) });
    expect(only.children![0].name).toBe('Primales');
  });
  it('cuts at a rank and keeps the counts', () => {
    const t = collapseToDepth(fixtureTree(), 'family');
    expect(find(t, 'Primidae')).toMatchObject({ count: 11 });
    expect(find(t, 'Primidae')!.children).toBeUndefined();
    expect(t.count).toBe(SPECIES_COUNT);
  });
});

describe('parseDataset', () => {
  it('takes titles, unit and ladder from the file', () => {
    const ds = parseDataset(fixtureFile(), entry);
    expect(ds.title).toMatchObject({ title: 'Fiction', source: 'Made up', show: false, corner: 'bottom-left' });
    expect(ds.ladder.colorRoots).toEqual(['order']);
    expect(ds.defaultDepth).toBe('species');
  });
  it('lets the manifest override one role without restating the rest', () => {
    const ds = parseDataset(fixtureFile(), { ...entry, title: { title: 'Mine' }, meta: { roles: { colorRoots: ['family'] } }, ringOrder: ['Ultimales'] });
    expect(ds.title.title).toBe('Mine');
    expect(ds.ladder.colorRoots).toEqual(['family']);
    expect(ds.ladder.blob).toBe('family');
    expect(ds.ringOrder).toEqual(['Ultimales']);
  });
  it('reads a bare tree as a bird checklist', () => {
    expect(parseDataset(fixtureTree(), entry).ladder.ranks).toEqual(BIRD_LADDER.ranks);
  });
});

describe('ladders', () => {
  it('ignores roles that name unknown ranks', () => {
    const l = makeLadder({ ranks: LADDER.slice(0, 3), leaf: 'species', colorRoots: ['tribe'], blob: 'nope' });
    expect([l.leaf, l.blob, l.colorRoots]).toEqual(['family', 'order', []]);
    setLadder(l);
    expect(isColorRoot('order', 1)).toBe(true);
  });
  it('sorts unknown ranks last and warns about them', () => {
    expect(rankIndex('tribe')).toBe(Infinity);
    expect(parentOfLeafRank()).toBe('genus');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    assertLadderCovers(fixtureTree());
    expect(warn).not.toHaveBeenCalled();
    assertLadderCovers({ name: 'x', rank: 'tribe', count: 1 });
    expect(warn.mock.calls[0][0]).toContain('tribe');
    warn.mockRestore();
    expect(ladder().hub).toBe('class');
  });
  it('makes plurals', () => {
    expect(['Family', 'Species', 'Order'].map(pluralLabel)).toEqual(['Families', 'Species', 'Orders']);
  });
});
