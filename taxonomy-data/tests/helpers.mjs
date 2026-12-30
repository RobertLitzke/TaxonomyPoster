import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkg = fileURLToPath(new URL('..', import.meta.url));

/** A scratch folder with its own cache, removed when the test ends. */
export function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), 'taxonomy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (script, args, env = {}) => {
    const res = spawnSync(process.execPath, ['--import', new URL('fake-gbif.mjs', import.meta.url).href, join(pkg, script), ...args], {
      cwd: dir, encoding: 'utf8',
      env: { ...process.env, TAXONOMY_LOCAL: join(dir, 'local'), TAXONOMY_CACHE: join(dir, 'cache'), ...env },
    });
    return { code: res.status, out: res.stdout, err: res.stderr, all: res.stdout + res.stderr };
  };
  return {
    dir,
    json: (...p) => JSON.parse(readFileSync(join(dir, ...p), 'utf8')),
    posters: (...args) => run('posters.mjs', args),
    /** Run build-taxonomy, writing out.json. A trailing object sets environment variables. */
    build: (...args) => {
      const env = typeof args.at(-1) === 'object' ? args.pop() : {};
      return run('build-taxonomy.mjs', [...args, '--out', 'out.json'], env);
    },
  };
}

/** Every node of a tree, root first. */
export function nodes(tree) {
  return [tree, ...(tree.children ?? []).flatMap(nodes)];
}
export const leaves = (tree) => nodes(tree).filter((n) => !n.children).map((n) => n.name);
export const find = (tree, name) => nodes(tree).find((n) => n.name === name);
