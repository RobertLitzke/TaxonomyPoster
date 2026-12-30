// posters.mjs: the manifest in local/ and the recipes it keeps.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sandbox } from './helpers.mjs';

const ADD = ['--label', 'Test animals', '--source', 'gbif', '--taxon', 'Testalia'];

test('add builds the data and records how', (t) => {
  const s = sandbox(t);
  assert.match(s.posters('list').out, /No posters in/);
  const r = s.posters('add', 'testers', ...ADD);
  assert.equal(r.code, 0, r.all);
  assert.deepEqual(s.json('local/posters.json'), {
    version: 1, default: 'testers',
    datasets: [{ id: 'testers', label: 'Test animals', file: 'taxonomy.testers.json', build: ['--source', 'gbif', '--taxon', 'Testalia', '--wrap'] }],
  });
  assert.equal(s.json('local/data/taxonomy.testers.json').meta.id, 'testers');
  assert.match(s.posters('list').out, /testers\s+Test animals {2}\(default\)/);
});

test('add refuses bad input and leaves the list alone', (t) => {
  const s = sandbox(t);
  s.posters('add', 'testers', ...ADD);
  const before = readFileSync(join(s.dir, 'local/posters.json'), 'utf8');
  const fails = (args, re) => { const r = s.posters('add', ...args); assert.equal(r.code, 1, args.join(' ')); assert.match(r.err, re); };
  fails(['testers', ...ADD], /already exists/);
  for (const id of ['Bad Id', '../up', '-x']) fails([id, ...ADD], /needs an id/);
  fails(['x', '--source', 'gbif'], /needs --label/);
  fails(['x', '--label', 'X'], /needs --source/);
  fails(['x', ...ADD, '--out', 'elsewhere.json'], /are set by this command/);
  fails(['x', '--label', 'X', '--source', 'gbif', '--taxon', 'Nonesuch'], /was not added/);
  assert.equal(readFileSync(join(s.dir, 'local/posters.json'), 'utf8'), before);
});

test('build reruns recipes, keeping hand edits to the entry', (t) => {
  const s = sandbox(t);
  s.posters('add', 'one', ...ADD);
  s.posters('add', 'two', '--label', 'Birds', '--source', 'avilist');
  const m = s.json('local/posters.json');
  m.datasets[0].layoutStyle = 'down';
  m.datasets[0].build.push('--collapse-at', 'family');
  m.datasets.push({ id: 'by-hand', label: 'By hand', file: 'x.json' });
  writeFileSync(join(s.dir, 'local/posters.json'), JSON.stringify(m));
  const r = s.posters('build', '--all', '--offline');
  assert.equal(r.code, 0, r.all);
  assert.match(r.out, /by-hand\n.*skipped/);
  assert.equal(s.json('local/data/taxonomy.one.json').meta.roles.leaf, 'family');
  assert.deepEqual(s.json('local/posters.json'), m);
});

test('build reports what it could not do', (t) => {
  const s = sandbox(t);
  s.posters('add', 'one', ...ADD);
  assert.match(s.posters('build').err, /needs a poster id/);
  assert.match(s.posters('build', 'ghost').err, /no poster called ghost/);
  assert.match(s.posters('build', 'one', '--fast').err, /unknown flag --fast/);
  assert.match(s.posters('explode').err, /unknown command/);
});

test('a broken posters.json is reported, not replaced', (t) => {
  const s = sandbox(t);
  mkdirSync(join(s.dir, 'local'));
  writeFileSync(join(s.dir, 'local/posters.json'), '{oops');
  assert.equal(s.posters('add', 'one', ...ADD).code, 1);
  assert.equal(readFileSync(join(s.dir, 'local/posters.json'), 'utf8'), '{oops');
  assert.ok(!existsSync(join(s.dir, 'local/data/taxonomy.one.json')));
});
