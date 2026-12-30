// Rank roles (schema.md, "Rank roles"): how each rank is drawn.

/**
 * Default roles for a ladder that runs hub -> inner ranks -> species, as the
 * GBIF-backed sources produce: the first inner rank claims a hue, the
 * second-to-last inner rank packs as a blob.
 * @param {string}   hub    The root's rank.
 * @param {string[]} inner  Ranks strictly between the root and species, coarse to fine.
 */
export function defaultRoles(hub, inner) {
  const linkWidth = {};
  if (inner[0]) linkWidth[inner[0]] = 3.2;
  if (inner[1]) linkWidth[inner[1]] = 2;
  return {
    hub,
    leaf: 'species',
    colorRoots: inner.slice(0, 1),
    blob: inner.length >= 2 ? inner[inner.length - 2] : inner[0],
    italic: ['genus', 'species'],
    linkWidth,
  };
}

/** Narrow declared roles to the ranks the emitted tree actually has. */
export function presentRoles(roles, ladder) {
  const ids = ladder.map((r) => r.id);
  const has = (id) => ids.includes(id);
  const colorRoots = (roles.colorRoots ?? []).filter(has);
  const linkWidth = {};
  for (const [k, v] of Object.entries(roles.linkWidth ?? {})) if (has(k)) linkWidth[k] = v;
  return {
    hub: has(roles.hub) ? roles.hub : ids[0],
    leaf: has(roles.leaf) ? roles.leaf : ids[ids.length - 1],
    colorRoots: colorRoots.length ? colorRoots : [ids[1]].filter(Boolean),
    blob: has(roles.blob) ? roles.blob : (ids[ids.length - 2] ?? ids[ids.length - 1]),
    italic: (roles.italic ?? []).filter(has),
    linkWidth,
  };
}
