// A made-up clade that covers the shapes the app treats specially: families with many
// genera, a genus alone in its family, and genera with a single species.
import type { TaxonNode } from '../src/types';

const GENERA: Record<string, Record<string, Record<string, number>>> = {
  Primales: { Primidae: { Prima: 6, Secunda: 4, Tertia: 1 }, Quartidae: { Quarta: 5, Quinta: 3 } },
  Mediales: { Medidae: { Media: 7 }, Solidae: { Sola: 1 }, Parvidae: { Parva: 2, Pusilla: 2 } },
  Ultimales: { Ultimidae: { Ultima: 4, Finis: 3, Coda: 1 }, Extremidae: { Extrema: 5 } },
};

const group = (name: string, rank: string, children: TaxonNode[], common?: string): TaxonNode => ({
  name, rank, ...(common ? { common } : {}), children, count: children.reduce((s, c) => s + c.count, 0),
});

export function fixtureTree(): TaxonNode {
  return group('Fictia', 'class', Object.entries(GENERA).map(([order, families]) =>
    group(order, 'order', Object.entries(families).map(([family, genera]) =>
      group(family, 'family', Object.entries(genera).map(([genus, n]) =>
        group(genus, 'genus', Array.from({ length: n }, (_, i) => ({
          name: `${genus} species${'abcdefg'[i]}`, rank: 'species', common: `${genus} number ${i + 1}`, count: 1,
        })))), `${family.slice(0, -4)} family`)), `${order.slice(0, -4)} group`)), 'Made-up animals');
}

export const LADDER = ['class', 'order', 'family', 'genus', 'species'].map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1) }));

/** The file taxonomy-data would write for it. */
export function fixtureFile() {
  return {
    schema: 2,
    meta: {
      id: 'fictia', title: 'Fiction', source: 'Made up', ladder: LADDER, unit: { one: 'species', many: 'species' }, defaultDepth: 'species',
      roles: { hub: 'class', leaf: 'species', colorRoots: ['order'], blob: 'family', italic: ['genus', 'species'], linkWidth: { order: 3.2, family: 2 } },
    },
    tree: fixtureTree(),
  };
}

export const SPECIES_COUNT = 44;
