// build-taxonomy.mjs with the list, avilist and aos sources, end to end.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { find, leaves, nodes, sandbox } from './helpers.mjs';

describe('list', () => {
  const list = (s, text) => writeFileSync(join(s.dir, 'names.txt'), text);
  const LIST = ['--source', 'list', '--names', 'names.txt', '--wrap'];

  test('classifies the names, keeping only ranks that branch', (t) => {
    const s = sandbox(t);
    list(s, 'Alpha prima\nBeta unica # rare\n');
    const r = s.build(...LIST, '--root-name', 'My animals');
    assert.equal(r.code, 0, r.all);
    const { tree, meta } = s.json('out.json');
    assert.equal(tree.name, 'My animals');
    assert.deepEqual(meta.ladder.map((l) => l.id), ['root', 'family', 'genus', 'species']);
    assert.equal(meta.speciesList, 'names.txt');
    s.build(...LIST);
    assert.equal(s.json('out.json').tree.name, 'Testalia', 'without a root name, the deepest shared group');
  });

  test('stops on synonyms, misspellings, groups and unknowns, naming each', (t) => {
    const s = sandbox(t);
    list(s, 'Alpha prima\nAlpha vetus\nAlpha primma\nAlphidae\nNihil nullum\n');
    const r = s.build(...LIST);
    assert.equal(r.code, 1);
    assert.match(r.err, /4 of 5 names/);
    assert.match(r.err, /Alpha vetus — GBIF calls this a synonym of "Alpha prima"/);
    assert.match(r.err, /Alpha primma — only a fuzzy match/);
    assert.match(r.err, /Alphidae — GBIF resolves this to a family/);
    assert.match(r.err, /Nihil nullum — no match/);
  });

  test('drops names not recorded in the region, and says so', (t) => {
    const s = sandbox(t);
    list(s, 'Alpha prima\nBeta unica\n');
    const r = s.build(...LIST, '--region', 'or', '--min-occurrences', '20');
    assert.match(r.all, /Beta unica: 5 record\(s\) in Oregon, below 20/);
    assert.deepEqual(leaves(s.json('out.json').tree), ['Alpha prima']);
  });

  test('an empty list is an error', (t) => {
    const s = sandbox(t);
    list(s, '# nothing\n');
    assert.match(s.build(...LIST).err, /contains no names/);
  });
});

describe('avilist', () => {
  test('the committed lookups make a complete tree', (t) => {
    const s = sandbox(t);
    const r = s.build('--source', 'avilist', '--wrap');
    assert.equal(r.code, 0, r.all);
    const { tree, meta } = s.json('out.json');
    assert.equal(meta.counts.family, 252);
    assert.equal(tree.count, 11131);
    assert.equal(meta.unit.many, 'families');
    const names = leaves(tree);
    assert.equal(new Set(names).size, names.length, 'no family appears twice');
    const ranks = meta.ladder.map((l) => l.id);
    assert.ok(nodes(tree).every((n) => ranks.includes(n.rank)));
    assert.ok(nodes(tree).every((n) => !n.children || n.count === n.children.reduce((a, c) => a + c.count, 0)));
  });
});

describe('aos', () => {
  const head = 'id,rank,common_name,order,family,subfamily,genus,species,status_accidental,status_extinct\n';
  const CSV = head
    + '1,species,Barn Swallow,Passeriformes,Hirundinidae,Hirundininae,Hirundo,Hirundo rustica,,\n'
    + '2,species,Lost Swallow,Passeriformes,Hirundinidae,Hirundininae,Lostia,Lostia vaga,X,\n'
    + '3,species,Mallard,Anseriformes,Anatidae,Anatinae,Anas,Anas platyrhynchos,,\n'
    + '4,subspecies,Skip,Anseriformes,Anatidae,Anatinae,Anas,Anas p. skip,,\n'
    + '5,species,No Family,Anseriformes,,,Anas,Anas nulla,,\n';
  const AOS = ['--source', 'aos', '--input', 'aos.csv', '--wrap'];
  const make = (t) => { const s = sandbox(t); writeFileSync(join(s.dir, 'aos.csv'), CSV); return s; };

  test('reads the checklist CSV', (t) => {
    const s = make(t);
    const r = s.build(...AOS);
    assert.equal(r.code, 0, r.all);
    const { tree } = s.json('out.json');
    assert.equal(tree.count, 3);
    assert.deepEqual(find(tree, 'Lostia vaga').status, ['accidental']);
    assert.ok(find(tree, 'Anatinae') && find(tree, 'Anatidae').common);
    assert.match(r.all, /skipped 1 rows missing a rank/);
  });

  test('--exclude, --no-subfamily and --names', (t) => {
    const s = make(t);
    s.build(...AOS, '--exclude', 'accidental', '--no-subfamily');
    const { tree } = s.json('out.json');
    assert.equal(tree.count, 2);
    assert.ok(!nodes(tree).some((n) => n.rank === 'subfamily'));
    writeFileSync(join(s.dir, 'names.txt'), 'Anas platyrhynchos\nPinguinus impennis\n');
    const r = s.build(...AOS, '--names', 'names.txt');
    assert.match(r.all, /1\/2 matched[^]*Pinguinus impennis/);
    assert.deepEqual(leaves(s.json('out.json').tree), ['Anas platyrhynchos']);
  });
});
