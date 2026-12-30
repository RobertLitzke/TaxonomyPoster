#!/usr/bin/env node
// fetch-sources.mjs — download the AOS/NACC "North and Middle America" checklist
// as CSV into raw/. Run once (needs network); the build step is then offline.
//
//   node fetch-sources.mjs
//
// Source: American Ornithological Society, Check-list of North and Middle
// American Birds — https://checklist.americanornithology.org/

import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { fromPkg } from './lib/paths.mjs';

const AOS_CSV = 'https://checklist.americanornithology.org/taxa.csv?type=charset%3Dutf-8%3Bsubspecies%3Dno%3B';
const OUT = fromPkg('raw', 'aos-nacc.csv');
const USER_AGENT = 'taxonomy-data/0.1 (+https://github.com/RobertLitzke/TaxonomyPoster)';

/** Columns the aos source reads; a download without them is not the checklist. */
const REQUIRED_COLUMNS = ['rank', 'order', 'family', 'genus', 'species'];

async function main(argv) {
  if (argv.length) {
    const help = argv.includes('--help') || argv.includes('-h');
    (help ? console.log : console.error)(
      'usage: node fetch-sources.mjs\n\nDownloads the AOS/NACC checklist CSV to raw/aos-nacc.csv (needs network).');
    process.exit(help ? 0 : 1);
  }

  process.stdout.write('Downloading AOS/NACC checklist…\n');
  const res = await fetch(AOS_CSV, { headers: { 'User-Agent': USER_AGENT } });
  if (!res.ok) throw new Error(`download failed: HTTP ${res.status}`);
  const text = await res.text();

  const header = text.replace(/^﻿/, '').split(/\r?\n/, 1)[0].split(',').map((h) => h.trim());
  const missing = REQUIRED_COLUMNS.filter((c) => !header.includes(c));
  if (missing.length) {
    throw new Error(`response does not look like the checklist CSV (missing ${missing.join(', ')}); ` +
      `${OUT} left unchanged`);
  }

  mkdirSync(fromPkg('raw'), { recursive: true });
  const tmp = `${OUT}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, OUT);
  console.log(`Wrote ${OUT} (${(text.length / 1024).toFixed(0)} KB)`);
  console.log('Next: node build-taxonomy.mjs --pretty');
}

main(process.argv.slice(2)).catch((err) => {
  console.error(`fetch-sources: ${err.message}`);
  process.exit(1);
});
