// build-taxonomy.mjs --source gbif, end to end against the fake.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { find, leaves, sandbox } from './helpers.mjs';

const GBIF = ['--source', 'gbif', '--taxon', 'Testalia', '--wrap'];

describe('gbif', () => {
  test('builds a clade with names, ladder and provenance', (t) => {
    const s = sandbox(t);
    const r = s.build(...GBIF, '--dataset-id', 'testers', '--title', 'Testers');
    assert.equal(r.code, 0, r.all);
    const { schema, meta, tree } = s.json('out.json');
    assert.equal(schema, 2);
    assert.deepEqual([meta.id, meta.title], ['testers', 'Testers']);
    assert.deepEqual(meta.ladder.map((l) => l.id), ['order', 'family', 'genus', 'species']);
    assert.match(meta.retrieved, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual(leaves(tree).sort(), ['Alpha prima', 'Alpha secunda', 'Beta unica']);
    assert.equal(tree.common, 'Test Animals');
    assert.equal(find(tree, 'Alphidae').common, 'Alpha Family');
    assert.equal(find(tree, 'Alpha prima').common, 'First Alpha');
    assert.equal(find(tree, 'Alpha secunda').common, 'Second Alpha');
    assert.equal(find(tree, 'Beta unica').common, undefined);
    assert.equal(tree.count, 3);
  });

  test('says how many unflagged species it left out; --keep-unflagged takes them but not extinct ones', (t) => {
    const s = sandbox(t);
    assert.match(s.build(...GBIF).all, /1 species under Testalia have no extinct flag.*--keep-unflagged/);
    const r = s.build(...GBIF, '--keep-unflagged');
    assert.doesNotMatch(r.all, /no extinct flag/);
    const names = leaves(s.json('out.json').tree);
    assert.ok(names.includes('Beta ignota'));
    assert.ok(!names.includes('Beta fossilis'));
  });

  test('--region and --min-occurrences', (t) => {
    const s = sandbox(t);
    const r = s.build(...GBIF, '--region', 'wa', '--min-occurrences', '20');
    assert.equal(r.code, 0, r.all);
    const { tree, meta } = s.json('out.json');
    assert.deepEqual(leaves(tree).sort(), ['Alpha prima', 'Alpha secunda']);
    assert.equal(meta.region.gadmGid, 'USA.48_1');
    assert.equal(meta.minOccurrences, 20);
    assert.match(s.build(...GBIF, '--region', 'wa', '--min-occurrences', '9999').all, /No species of Testalia recorded/);
    assert.match(s.build(...GBIF, '--min-occurrences', '9').all, /no effect without --region/);
  });

  test('reads every page of a long result', (t) => {
    const s = sandbox(t);
    assert.equal(s.build(...GBIF, { FAKE_GBIF_PAGE: '1' }).code, 0);
    assert.equal(leaves(s.json('out.json').tree).length, 3);
  });

  test('names it cannot use', (t) => {
    const s = sandbox(t);
    const fails = (taxon, re) => { const r = s.build('--source', 'gbif', '--taxon', taxon); assert.equal(r.code, 1); assert.match(r.err, re); };
    fails('Doublia', /ambiguous[^]*71 {2}Doublia \(class\)/);
    assert.doesNotMatch(s.build('--source', 'gbif', '--taxon', 'Doublia').err, /72/, 'synonyms are not offered');
    fails('Papilionoidea', /did not match anything[^]*--source list/);
    fails('Alpha primma', /only matched fuzzy/);
    fails('Alpha prima', /pick a taxon above species/);
  });

  test('rebuilds offline from the cache, byte for byte', (t) => {
    const s = sandbox(t);
    assert.match(s.build(...GBIF, '--offline').err, /--offline: no cached response/);
    s.build(...GBIF);
    const first = readFileSync(join(s.dir, 'out.json'), 'utf8');
    const log = join(s.dir, 'log');
    assert.equal(s.build(...GBIF, '--offline', { FAKE_GBIF_LOG: log }).code, 0);
    assert.equal(readFileSync(join(s.dir, 'out.json'), 'utf8'), first);
    assert.throws(() => readFileSync(log), 'an offline build sends nothing');
    s.build(...GBIF, '--refresh', { FAKE_GBIF_LOG: log });
    assert.ok(readFileSync(log, 'utf8').includes('/species/search'), '--refresh asks again');
  });

  test('retries a busy server and ignores a damaged cache file', (t) => {
    const s = sandbox(t);
    assert.equal(s.build(...GBIF, { FAKE_GBIF_FAIL: '2' }).code, 0);
    for (const f of readdirSync(join(s.dir, 'cache'))) writeFileSync(join(s.dir, 'cache', f), '{"trunc');
    assert.equal(s.build(...GBIF).code, 0);
  });

  test('English-name overrides for one dataset', (t) => {
    const s = sandbox(t);
    assert.equal(s.posters('add', 'mine', '--label', 'Mine', '--source', 'gbif', '--taxon', 'Testalia').code, 0);
    writeFileSync(join(s.dir, 'local/data/common-overrides.mine.json'), '{"_note":"x","Alpha prima":"Better"}');
    s.posters('build', 'mine');
    assert.equal(find(s.json('local/data/taxonomy.mine.json').tree, 'Alpha prima').common, 'Better');
    writeFileSync(join(s.dir, 'local/data/common-overrides.mine.json'), '{oops');
    assert.match(s.posters('build', 'mine').err, /common-overrides\.mine\.json/);
  });
});
