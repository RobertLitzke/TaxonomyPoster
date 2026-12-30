// Package-relative paths, so the tool runs the same from any working directory.

import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The taxonomy-data package root. */
export const PKG = dirname(dirname(fileURLToPath(import.meta.url)));

/** Resolve a path against the package root (absolute paths pass through). */
export const fromPkg = (...parts) => (isAbsolute(parts[0]) ? join(...parts) : join(PKG, ...parts));

/**
 * A path as recorded in committed output: package-relative with forward slashes.
 * A file outside the package is recorded by its basename, so no local directory
 * layout leaks into the JSON.
 */
export function pkgRelative(absPath) {
  const rel = relative(PKG, absPath);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return basename(absPath);
  return rel.split(sep).join('/');
}
