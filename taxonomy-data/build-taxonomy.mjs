#!/usr/bin/env node
// build-taxonomy.mjs — build a nested taxonomy JSON tree from a taxonomic source.
//
// Sources (--source):
//   aos      AOS/NACC "North and Middle America" checklist CSV (birds; the original)
//   gbif     GBIF backbone via the Species API — any clade, optionally region-filtered
//   list     A committed list of scientific names, resolved through GBIF
//   avilist  Every bird family in the world, AviList plus a curated outline
//
// Usage:
//   node build-taxonomy.mjs [--pretty] [--out dist/taxonomy.na.json]
//   node build-taxonomy.mjs --source gbif --taxon Cetacea --wrap --out dist/taxonomy.cetacea.json
//   node build-taxonomy.mjs --source gbif --taxon Mammalia --region wa --min-occurrences 25 --wrap
//   node build-taxonomy.mjs --source list --names my-trees.txt --wrap
//
// See README.md for details and schema.md for the output shape.

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildTree, treeStats, pluralRank } from './lib/build-tree.mjs';
import { fromPkg } from './lib/paths.mjs';
import { presentRoles } from './lib/roles.mjs';

const SOURCES = ['aos', 'gbif', 'list', 'avilist'];
const GBIF_SOURCES = ['gbif', 'list'];

// flag -> [arg key, kind, sources it applies to (omitted = all)]
const FLAGS = {
  '--source': ['source', 'string'],
  '--out': ['out', 'string'],
  '--pretty': ['pretty', 'bool'],
  '--wrap': ['wrap', 'bool'],
  '--dataset-id': ['datasetId', 'string'],
  '--title': ['title', 'string'],
  '--retrieved': ['retrieved', 'date'],
  '--input': ['input', 'string', ['aos']],
  '--exclude': ['exclude', 'list', ['aos']],
  '--no-subfamily': ['noSubfamily', 'bool', ['aos']],
  '--names': ['names', 'string', ['aos', 'list']],
  '--taxon': ['taxon', 'string', ['gbif']],
  '--dataset-key': ['datasetKey', 'string', ['gbif']],
  '--keep-unflagged': ['keepUnflagged', 'bool', ['gbif']],
  '--region': ['region', 'string', ['aos', 'gbif', 'list']],
  '--min-occurrences': ['minOccurrences', 'number', GBIF_SOURCES],
  '--refresh': ['refresh', 'bool', GBIF_SOURCES],
  '--offline': ['offline', 'bool', GBIF_SOURCES],
  '--collapse-at': ['collapseAt', 'string'],
  '--max-taxa': ['maxTaxa', 'number'],
  '--top-branches': ['topBranches', 'number'],
  '--force': ['force', 'bool'],
  '--root-name': ['rootName', 'string'],
  '--root-common': ['rootCommon', 'string'],
  '--root-rank': ['rootRank', 'string'],
};

const DEFAULTS = {
  source: 'aos',
  exclude: [],
  minOccurrences: 0,
  maxTaxa: 1200,
  topBranches: 0,
};

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { ...DEFAULTS };
  const given = [];
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { printHelp(); process.exit(0); }
    const spec = FLAGS[a];
    if (!spec) { console.error(`Unknown argument: ${a}\n`); printHelp(); process.exit(1); }
    const [key, kind] = spec;
    given.push(a);
    if (kind === 'bool') { args[key] = true; continue; }

    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) fail(`${a} needs a value`);
    if (kind === 'number') {
      const n = Number(value);
      if (!Number.isFinite(n) || n < 0) fail(`${a} needs a non-negative number, got "${value}"`);
      args[key] = n;
    } else if (kind === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(`${a} needs a YYYY-MM-DD date, got "${value}"`);
      args[key] = value;
    } else if (kind === 'list') {
      args[key] = value.split(',').map((s) => s.trim()).filter(Boolean);
    } else {
      args[key] = value;
    }
  }

  if (!SOURCES.includes(args.source)) fail(`Unknown --source: ${args.source} (expected ${SOURCES.join(', ')})`);
  for (const flag of given) {
    const only = FLAGS[flag][2];
    if (only && !only.includes(args.source)) console.warn(`  ! ${flag} has no effect with --source ${args.source}`);
  }
  if (given.includes('--min-occurrences') && !args.region && GBIF_SOURCES.includes(args.source)) {
    console.warn('  ! --min-occurrences has no effect without --region');
  }
  // For aos, --region used to mean a names file. It still does, for now.
  if (args.source === 'aos' && args.region) {
    console.warn('  ! --region <file> with --source aos is deprecated; use --names <file>');
    if (args.names) fail('Pass --names or --region, not both.');
    args.names = args.region;
    args.region = null;
  }
  if (given.includes('--max-taxa')) args.maxTaxaExplicit = true;
  return args;
}

function printHelp() {
  console.log([
    'build-taxonomy — taxonomic source -> nested taxonomy JSON',
    '',
    '  --source <id>          aos | gbif | list | avilist  (default: aos)',
    '  --out <path>           Output JSON path (default: dist/taxonomy.<dataset-id|na>.json)',
    '  --pretty               Pretty-print the JSON (larger file)',
    '  --wrap                 Emit the schema-2 wrapper ({schema, meta, tree})',
    '  --dataset-id <id>      Dataset id recorded in the wrapper meta',
    '  --title <text>         Poster title recorded in the wrapper meta',
    '  --retrieved <date>     Override meta.retrieved (YYYY-MM-DD)',
    '',
    ' aos:',
    '  --input <path>         AOS checklist CSV (default: raw/aos-nacc.csv)',
    '  --exclude <list>       accidental,hawaiian,introduced,nonbreeding,extinct,misplaced',
    '  --no-subfamily         Collapse the subfamily rank (Family -> Genus directly)',
    '  --names <path>         Name-list file; keep only these species',
    '',
    ' gbif:',
    '  --taxon <name|key>     Root clade, e.g. Cetacea or 733',
    '  --dataset-key <uuid>   GBIF checklist to read (default: the GBIF backbone)',
    '  --keep-unflagged       Keep species GBIF does not flag as extant or extinct (most insects)',
    '  --region <id|gadmGid>  Region id from presets/regions.json, or a raw GADM gid',
    '  --min-occurrences <N>  Occurrence floor for --region (default 1)',
    '',
    ' list:',
    '  --names <path>         Name-list file: one scientific name per line, # comments',
    '  --region <id|gadmGid>  Keep only names recorded in the region',
    '  --min-occurrences <N>  Occurrence floor for --region (default 1)',
    '',
    ' gbif and list:',
    '  --refresh              Ignore the on-disk API cache',
    '  --offline              Fail rather than hit the network',
    '',
    ' shared shaping:',
    '  --collapse-at <rank>   Emit leaves at this rank and stop (e.g. family)',
    '  --max-taxa <N>         Refuse to write more than N nodes (default: 1200;',
    '                         off for the aos master tree unless passed explicitly)',
    '  --top-branches <N>     Keep only the N richest top-level branches',
    '  --force                Write anyway when --max-taxa is exceeded',
    '  --root-name/--root-common/--root-rank   Override the root node',
    '  -h, --help             Show this help',
  ].join('\n'));
}

async function loadSource(args) {
  const { load } = await import(`./lib/sources/${args.source}.mjs`);
  if (args.source === 'aos') {
    return load({
      input: args.input ? resolve(args.input) : fromPkg('raw', 'aos-nacc.csv'),
      exclude: args.exclude,
      subfamily: !args.noSubfamily,
      names: args.names ? resolve(args.names) : null,
    });
  }
  return load(args);
}

/** Ranks that actually appear in the built tree, in ladder order. */
function presentLadder(tree, ladder) {
  const seen = new Set();
  const walk = (n) => { seen.add(n.rank); if (n.children) n.children.forEach(walk); };
  walk(tree);
  return ladder.filter((r) => seen.has(r.id));
}

/** Cut the tree off at `rank`: nodes at that rank become leaves, counts kept. */
function collapseAt(tree, rank, ladder) {
  const order = ladder.map((r) => r.id);
  const maxIdx = order.indexOf(rank);
  if (maxIdx < 0) fail(`--collapse-at ${rank}: not a rank in this dataset (${order.join(', ')})`);
  const walk = (node) => {
    if (order.indexOf(node.rank) >= maxIdx || !node.children) {
      const { children, ...leaf } = node;
      void children;
      return leaf;
    }
    return { ...node, children: node.children.map(walk) };
  };
  return walk(tree);
}

/** Keep the N richest top-level branches; report what was dropped. */
function topBranches(tree, n) {
  if (!tree.children || tree.children.length <= n) return { tree, dropped: [] };
  const sorted = [...tree.children].sort((a, b) => b.count - a.count);
  const keep = new Set(sorted.slice(0, n));
  const dropped = sorted.slice(n);
  const next = { ...tree, children: tree.children.filter((c) => keep.has(c)) };
  next.count = [...keep].reduce((s, c) => s + c.count, 0);
  return { tree: next, dropped };
}

/** Write via a temp file and rename, so a failed run never leaves half a file. */
function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

async function main() {
  const args = parseArgs(process.argv);
  const src = await loadSource(args);

  const leafRank = src.roles?.leaf ?? src.ladder[src.ladder.length - 1].id;
  let { tree } = buildTree(src.rows, {
    ladder: src.ladder,
    root: {
      name: args.rootName ?? src.root.name,
      rank: args.rootRank ?? src.root.rank,
      common: args.rootCommon ?? src.root.common,
    },
    leafRank,
    keepOrder: src.keepOrder,
  });

  if (args.collapseAt) tree = collapseAt(tree, args.collapseAt, src.ladder);

  if (args.topBranches > 0) {
    const res = topBranches(tree, args.topBranches);
    tree = res.tree;
    if (res.dropped.length) {
      console.warn(`  --top-branches ${args.topBranches}: dropped ${res.dropped.length} branch(es): ` +
        res.dropped.map((d) => `${d.name} (${d.count})`).join(', '));
    }
  }

  // A master tree (the AOS checklist for all of North & Middle America) is a
  // superset the app prunes client-side, so the poster-size guard would be
  // meaningless there — it only applies to sources that emit a finished set,
  // or when the caller asks for it explicitly.
  const guarded = (!src.masterTree || args.maxTaxaExplicit) && !args.force;
  const nodes = Object.values(treeStats(tree)).reduce((s, n) => s + n, 0);
  if (guarded && nodes > args.maxTaxa) {
    console.error(`${nodes} nodes exceeds --max-taxa ${args.maxTaxa}. This will not fit on a poster.`);
    console.error('Try one of:');
    console.error('  --collapse-at genus|family            emit leaves at a higher rank');
    console.error('  --region <id> --min-occurrences <N>   restrict to a region');
    console.error('  --top-branches <N>                    keep only the richest branches');
    console.error('  --force                               write it anyway');
    process.exit(1);
  }

  const ladder = presentLadder(tree, src.ladder);
  const roles = presentRoles(src.roles ?? {}, ladder);
  const counts = treeStats(tree, ladder);
  const unit = src.unit ?? { one: leafRank, many: pluralRank(leafRank) };

  let output = tree;
  if (args.wrap) {
    output = {
      schema: 2,
      meta: {
        id: args.datasetId,
        title: args.title,
        ...src.meta,
        retrieved: args.retrieved ?? src.meta.retrieved,
        ladder,
        roles,
        unit,
        defaultDepth: args.collapseAt ?? ladder[ladder.length - 1].id,
        counts,
      },
      tree,
    };
  }

  const outPath = args.out ? resolve(args.out) : fromPkg('dist', `taxonomy.${args.datasetId ?? 'na'}.json`);
  writeAtomic(outPath, `${JSON.stringify(output, null, args.pretty ? 2 : 0)}\n`);

  // Nodes per rank, then the root's rolled-up count when it counts something
  // other than the leaves (species under --collapse-at, or avilist's families).
  const parts = ladder.filter((r) => r.id !== tree.rank).map((r) => `${pluralRank(r.id)}: ${counts[r.id]}`);
  const leaves = counts[ladder[ladder.length - 1].id];
  if (tree.count !== leaves) parts.push(`root count: ${tree.count}`);
  console.log(`Wrote ${outPath}`);
  const excl = args.exclude.length ? ` | excluded: ${args.exclude.join(',')}` : '';
  console.log(`  ${parts.join(' | ')}${excl}`);

  const notes = src.notes ?? {};
  if (notes.filter) {
    const { matched, total, unmatched } = notes.filter;
    console.log(`  --names: ${matched}/${total} matched`);
    if (unmatched.length) {
      console.warn(`  ${unmatched.length} unmatched name(s): ${unmatched.slice(0, 12).join(', ')}${unmatched.length > 12 ? ' …' : ''}`);
    }
  }
  if (notes.skippedStatus) console.log(`  (dropped ${notes.skippedStatus} species by status)`);
  if (notes.skippedIncomplete) console.log(`  (skipped ${notes.skippedIncomplete} rows missing a rank)`);
  for (const w of notes.warnings ?? []) console.warn(`  ! ${w}`);
}

main().catch((err) => {
  console.error(`build-taxonomy: ${err.message}`);
  if (process.env.DEBUG) console.error(err.stack);
  process.exit(1);
});
