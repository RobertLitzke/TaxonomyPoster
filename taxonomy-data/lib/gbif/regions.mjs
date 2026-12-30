// --region for the GBIF-backed sources: a preset id from presets/regions.json,
// or a raw GADM gid.

import { readFileSync } from 'node:fs';
import { fromPkg } from '../paths.mjs';

export function loadRegions() {
  return JSON.parse(readFileSync(fromPkg('presets', 'regions.json'), 'utf8'));
}

/** Turn --region into {id, gadmGid, label}, or null when no region was given. */
export function resolveRegion(spec) {
  if (!spec) return null;
  const regions = loadRegions();
  if (regions[spec] && !spec.startsWith('_')) return { id: spec, ...regions[spec] };
  if (/^[A-Z]{3}(\.\d+)*(_\d+)?$/.test(spec)) return { id: spec, gadmGid: spec, label: spec };
  const known = Object.keys(regions).filter((k) => !k.startsWith('_')).join(', ');
  throw new Error(`Unknown --region "${spec}". Known ids: ${known}. Or pass a GADM gid like USA.48_1.`);
}

/** The `meta.region` block recorded in the output. */
export const regionMeta = (region) =>
  (region ? { id: region.id, label: region.label, gadmGid: region.gadmGid } : undefined);
