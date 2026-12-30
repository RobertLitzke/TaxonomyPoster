// Name-list files: one scientific name per line, `#` starts a comment (whole
// line or trailing), blank lines ignored. Shared by the aos --names filter and
// the list source.

import { readFileSync } from 'node:fs';

export function readNames(path) {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .map((s) => s.split('#')[0].trim())
    .filter(Boolean);
}

/**
 * Case-insensitive, whitespace-collapsed binomial key. Keeps genus + species
 * only (drops any trailing subspecies token) so "Buteo jamaicensis calurus"
 * still matches "Buteo jamaicensis". Returns '' for anything shorter.
 */
export function binomialKey(name) {
  const parts = String(name).trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return '';
  return `${parts[0]} ${parts[1]}`;
}
