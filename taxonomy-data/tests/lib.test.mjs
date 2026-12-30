// The pieces that need no source: CSV, name lists, English-name choice, tree folding, roles.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildTree, pluralRank, treeStats } from '../lib/build-tree.mjs';
import { parseCsv } from '../lib/csv.mjs';
import { resolveRegion } from '../lib/gbif/regions.mjs';
import { pickEnglish } from '../lib/gbif/vernacular.mjs';
import { binomialKey, readNames } from '../lib/names.mjs';
import { pkgRelative, fromPkg } from '../lib/paths.mjs';
import { mapPool } from '../lib/pool.mjs';
import { defaultRoles, presentRoles } from '../lib/roles.mjs';
import { sandbox } from './helpers.mjs';

test('CSV: quotes, embedded commas and newlines, CRLF, BOM, short rows', () => {
  assert.deepEqual(parseCsv('\ufeffa,b\r\n"x, ""y""","1\n2"\r\n\r\nlast'), [
    { a: 'x, "y"', b: '1\n2' }, { a: 'last', b: '' },
  ]);
  assert.deepEqual(parseCsv(''), []);
});

test('name lists drop comments and blanks', (t) => {
  const { dir } = sandbox(t);
  const file = join(dir, 'n.txt');
  writeFileSync(file, '# heading\r\nPinus contorta  # shore pine\r\n\r\n  Abies grandis\n');
  assert.deepEqual(readNames(file), ['Pinus contorta', 'Abies grandis']);
});

test('binomialKey ignores case, spacing and subspecies', () => {
  assert.equal(binomialKey('  Buteo  jamaicensis calurus '), 'buteo jamaicensis');
  assert.equal(binomialKey('Buteo'), '');
});

const eng = (...names) => names.map((vernacularName) => ({ vernacularName, language: 'eng' }));
test('pickEnglish takes the consensus spelling', () => {
  assert.equal(pickEnglish(eng('Red Fir', 'Douglas-fir', 'Douglas-fir')), 'Douglas-fir');
  assert.equal(pickEnglish(eng('BAIJI', 'Baiji')), 'Baiji', 'a cased spelling beats a shouted one');
  assert.equal(pickEnglish(eng('beeches, oaks AND allies')), 'Beeches, Oaks and Allies');
  assert.equal(pickEnglish(eng('b name', 'a name')), 'A Name', 'ties break the same way every time');
});
test('pickEnglish refuses codes, other languages and nothing', () => {
  assert.equal(pickEnglish(eng('Oak (Smith 1901)', 'x'.repeat(61), '  ')), undefined);
  assert.equal(pickEnglish([{ vernacularName: 'Chêne', language: 'fra' }, null]), undefined);
  assert.equal(pickEnglish(undefined), undefined);
});

const row = (order, family, name, extra = {}) => ({
  path: [{ rank: 'order', name: order }, { rank: 'family', name: family, common: extra.familyCommon }], leaf: { name, ...extra.leaf },
});
const ladder = ['class', 'order', 'family', 'species'].map((id) => ({ id, label: id }));
const opts = { ladder, root: { name: 'Root', rank: 'class' } };

test('buildTree nests rows, rolls counts up and sorts by size then name', () => {
  const { tree } = buildTree([
    row('Small', 'F1', 'z a'), row('Big', 'F2', 'b b'), row('Big', 'F2', 'a a', { familyCommon: 'Late name' }), row('Another', 'F3', 'c c'),
  ], opts);
  assert.equal(tree.count, 4);
  assert.deepEqual(tree.children.map((c) => c.name), ['Big', 'Another', 'Small']);
  assert.deepEqual(tree.children[0].children[0].children.map((c) => c.name), ['a a', 'b b']);
  assert.equal(tree.children[0].children[0].common, 'Late name', 'a later row can supply the English name');
  assert.deepEqual(treeStats(tree, ladder), { class: 1, order: 3, family: 3, species: 4 });
});

test('buildTree keeps same-named families of different orders apart, and leaf counts', () => {
  const { tree } = buildTree([row('A', 'Same', 'x x', { leaf: { count: 7 } }), row('B', 'Same', 'y y')], opts);
  assert.equal(tree.children.length, 2);
  assert.equal(tree.count, 8);
});

test('buildTree can keep the source order', () => {
  const { tree } = buildTree([row('Z', 'F', 'a a'), row('A', 'G', 'b b'), row('A', 'G', 'c c')], { ...opts, keepOrder: true });
  assert.deepEqual(tree.children.map((c) => c.name), ['Z', 'A']);
});

test('rank plurals', () => {
  assert.deepEqual(['genus', 'family', 'species', 'class', 'order'].map(pluralRank), ['genera', 'families', 'species', 'classes', 'orders']);
});

test('roles only name ranks the tree has', () => {
  const roles = defaultRoles('order', ['family', 'genus']);
  assert.deepEqual([roles.colorRoots, roles.blob, roles.leaf], [['family'], 'family', 'species']);
  const cut = presentRoles(roles, [{ id: 'order' }, { id: 'family' }]);
  assert.equal(cut.leaf, 'family');
  assert.deepEqual(cut.italic, []);
  assert.deepEqual(Object.keys(cut.linkWidth), ['family']);
});

test('regions: preset, raw GADM id, unknown', () => {
  assert.equal(resolveRegion('wa').gadmGid, 'USA.48_1');
  assert.equal(resolveRegion('CAN.2_1').label, 'CAN.2_1');
  assert.equal(resolveRegion(null), null);
  assert.throws(() => resolveRegion('atlantis'), /Unknown --region "atlantis".*wa/);
  assert.throws(() => resolveRegion('_comment'), /Unknown/);
});

test('recorded paths never carry a local folder', () => {
  assert.equal(pkgRelative(fromPkg('presets', 'regions.json')), 'presets/regions.json');
  assert.equal(pkgRelative(fromPkg('..', 'local', 'data', 'mine.txt')), 'mine.txt');
});

test('mapPool keeps order and respects its limit', async () => {
  let live = 0, most = 0;
  const out = await mapPool([30, 5, 15, 1], 2, async (ms) => {
    most = Math.max(most, ++live);
    await new Promise((r) => setTimeout(r, ms));
    live--;
    return ms * 2;
  });
  assert.deepEqual(out, [60, 10, 30, 2]);
  assert.equal(most, 2);
});
