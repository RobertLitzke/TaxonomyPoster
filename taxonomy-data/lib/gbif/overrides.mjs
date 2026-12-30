// Hand-written English names that beat whatever GBIF supplies, keyed by
// scientific name:
//
//   presets/common-overrides.json         applies to every gbif/list build
//   data/common-overrides.<id>.json       applies when --dataset-id <id>; wins over the shared
//                                         file. Read relative to the working directory, which is
//                                         local/ when posters.mjs runs the build.
//
// Both files are optional. A file that exists but does not parse is an error,
// not a silent "no overrides".

import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fromPkg } from '../paths.mjs';

/** @returns {Map<string, string>} scientific name -> English name */
export function loadOverrides(datasetId) {
  const files = [fromPkg('presets', 'common-overrides.json')];
  if (datasetId) files.push(resolve(join('data', `common-overrides.${datasetId}.json`)));
  const merged = new Map();
  for (const p of files) {
    if (!existsSync(p)) continue;
    let json;
    try {
      json = JSON.parse(readFileSync(p, 'utf8'));
    } catch (err) {
      throw new Error(`${p}: ${err.message}`);
    }
    for (const [k, v] of Object.entries(json)) if (!k.startsWith('_')) merged.set(k, v);
  }
  return merged;
}
