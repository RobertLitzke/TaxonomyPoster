#!/usr/bin/env node
// posters.mjs — add and rebuild the posters in the repo's local/ folder.
//
//   node posters.mjs list
//   node posters.mjs add <id> --label "Whales" --source gbif --taxon Cetacea [build flags]
//   node posters.mjs build <id...|--all> [--offline] [--refresh]
//
// local/ is gitignored: posters are yours, the tool is what the repo carries.
//
//   local/posters.json   what the app lists; each entry keeps the flags that built it
//   local/data/          one taxonomy JSON per poster, plus any name lists
//   local/layouts/<id>/  layouts saved from the app
//
// The flags after --label are passed to build-taxonomy.mjs, run from inside local/,
// so a name list is written as `--names data/my-list.txt`.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fromPkg } from './lib/paths.mjs';

const LOCAL = process.env.TAXONOMY_LOCAL ? resolve(process.env.TAXONOMY_LOCAL) : fromPkg('..', 'local');
const MANIFEST = join(LOCAL, 'posters.json');
const ID = /^[a-z0-9][a-z0-9-]*$/;

const HELP = `usage:
  node posters.mjs list
  node posters.mjs add <id> --label <text> <build flags...>
  node posters.mjs build <id...|--all> [--offline] [--refresh]

Build flags are those of build-taxonomy.mjs (see --help there). --out, --wrap and
--dataset-id are filled in. Posters are written to ${LOCAL}`;

function fail(msg) {
  console.error(`posters: ${msg}`);
  process.exit(1);
}

function readManifest() {
  if (!existsSync(MANIFEST)) return { version: 1, default: '', datasets: [] };
  let m;
  try { m = JSON.parse(readFileSync(MANIFEST, 'utf8')); } catch (e) { fail(`${MANIFEST}: ${e.message}`); }
  if (!Array.isArray(m.datasets)) fail(`${MANIFEST} has no "datasets" list`);
  return m;
}

function writeManifest(m) {
  const tmp = `${MANIFEST}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(m, null, 2)}\n`);
  renameSync(tmp, MANIFEST);
}

/** Run one entry's recipe. Returns whether it succeeded. */
function build(entry, extra = []) {
  mkdirSync(join(LOCAL, 'data'), { recursive: true });
  const res = spawnSync(process.execPath, [
    ...process.execArgv, fromPkg('build-taxonomy.mjs'),
    ...entry.build, '--dataset-id', entry.id, '--out', join(LOCAL, 'data', entry.file), ...extra,
  ], { cwd: LOCAL, stdio: 'inherit' });
  return res.status === 0;
}

function add(argv) {
  const [id, ...rest] = argv;
  if (!id || !ID.test(id)) fail('add needs an id of lowercase letters, digits and dashes, e.g. wa-dragonflies');
  const at = rest.indexOf('--label');
  const label = at >= 0 ? rest[at + 1] : undefined;
  if (!label || label.startsWith('--')) fail('add needs --label "Text for the poster picker"');
  rest.splice(at, 2);
  if (rest.includes('--out') || rest.includes('--dataset-id')) fail('--out and --dataset-id are set by this command');
  if (!rest.includes('--source')) fail('add needs --source gbif, list, avilist or aos');

  const m = readManifest();
  if (m.datasets.some((d) => d.id === id)) {
    fail(`"${id}" already exists. Edit its "build" flags in ${MANIFEST}, then run: node posters.mjs build ${id}`);
  }
  const flags = rest.includes('--wrap') ? rest : [...rest, '--wrap'];
  const entry = { id, label, file: `taxonomy.${id}.json`, build: flags };
  if (!build(entry)) fail(`the build failed, so "${id}" was not added`);
  m.datasets.push(entry);
  m.default ||= id;
  writeManifest(m);
  console.log(`Added "${id}" to ${MANIFEST}. Start the app (cd app, npm run dev) and pick "${label}".`);
}

function rebuild(argv) {
  const extra = argv.filter((a) => a === '--offline' || a === '--refresh');
  const unknown = argv.filter((a) => a.startsWith('--') && a !== '--all' && !extra.includes(a));
  if (unknown.length) fail(`unknown flag ${unknown.join(', ')}`);
  const ids = argv.filter((a) => !a.startsWith('--'));
  const m = readManifest();
  const all = argv.includes('--all');
  if (!all && !ids.length) fail('build needs a poster id, or --all');
  const missing = ids.filter((id) => !m.datasets.some((d) => d.id === id));
  if (missing.length) fail(`no poster called ${missing.join(', ')} in ${MANIFEST}`);

  const failed = [];
  for (const entry of m.datasets) {
    if (!all && !ids.includes(entry.id)) continue;
    console.log(`\n== ${entry.id}`);
    if (!Array.isArray(entry.build)) { console.log('  no "build" flags in its entry; skipped'); continue; }
    // --offline and --refresh mean something only to the sources that call GBIF.
    const source = entry.build[entry.build.indexOf('--source') + 1];
    if (!build(entry, source === 'gbif' || source === 'list' ? extra : [])) failed.push(entry.id);
  }
  if (failed.length) fail(`failed: ${failed.join(', ')}`);
}

function list() {
  const m = readManifest();
  if (!m.datasets.length) { console.log(`No posters in ${LOCAL} yet. Run: node posters.mjs --help`); return; }
  for (const d of m.datasets) console.log(`${d.id.padEnd(18)} ${d.label}${d.id === m.default ? '  (default)' : ''}`);
}

const [cmd, ...argv] = process.argv.slice(2);
if (!cmd || cmd === '--help' || cmd === '-h') console.log(HELP);
else if (cmd === 'add') add(argv);
else if (cmd === 'build') rebuild(argv);
else if (cmd === 'list') list();
else fail(`unknown command "${cmd}"\n\n${HELP}`);
