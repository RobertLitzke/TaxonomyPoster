// build-taxonomy.mjs flags shared by every source, and argument errors.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { find, leaves, sandbox } from './helpers.mjs';

const GBIF = ['--source', 'gbif', '--taxon', 'Testalia', '--wrap'];

describe('shaping and arguments', () => {
  test('--collapse-at, --top-branches and the root overrides', (t) => {
    const s = sandbox(t);
    s.build(...GBIF, '--collapse-at', 'family', '--root-common', 'Things');
    let { tree, meta } = s.json('out.json');
    assert.deepEqual(leaves(tree), ['Alphidae', 'Betidae']);
    assert.equal(find(tree, 'Alphidae').count, 2);
    assert.equal(meta.roles.leaf, 'family');
    assert.equal(tree.common, 'Things');
    assert.match(s.build(...GBIF, '--top-branches', '1').all, /dropped 1 branch\(es\): Betidae \(1\)/);
    ({ tree } = s.json('out.json'));
    assert.equal(tree.count, 2);
    assert.match(s.build(...GBIF, '--collapse-at', 'tribe').err, /not a rank in this dataset/);
  });

  test('a tree too big for a poster is refused unless forced', (t) => {
    const s = sandbox(t);
    const r = s.build(...GBIF, '--max-taxa', '3');
    assert.equal(r.code, 1);
    assert.match(r.err, /exceeds --max-taxa 3/);
    assert.throws(() => s.json('out.json'), 'nothing is written');
    assert.equal(s.build(...GBIF, '--max-taxa', '3', '--force').code, 0);
  });

  test('without --wrap the file is the bare tree', (t) => {
    const s = sandbox(t);
    s.build('--source', 'gbif', '--taxon', '1');
    assert.equal(s.json('out.json').name, 'Testalia');
  });

  test('bad arguments', (t) => {
    const s = sandbox(t);
    const fails = (args, re) => { const r = s.build(...args); assert.equal(r.code, 1, args.join(' ')); assert.match(r.all, re); };
    fails(['--nope'], /Unknown argument: --nope/);
    fails(['--source', 'wikipedia'], /Unknown --source/);
    fails(['--source', 'gbif'], /needs --taxon/);
    fails(['--source', 'gbif', '--taxon', '--wrap'], /--taxon needs a value/);
    fails([...GBIF, '--max-taxa', 'lots'], /non-negative number/);
    fails([...GBIF, '--retrieved', 'today'], /YYYY-MM-DD/);
  });
});
