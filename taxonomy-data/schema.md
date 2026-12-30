# Output schema

`build-taxonomy.mjs` emits one of two shapes.

**Schema 1** (the default of `build-taxonomy.mjs`; `posters.mjs` always writes schema 2): a bare
`TaxonNode` — the root of a nested tree.

**Schema 2** (`--wrap`): that tree plus the rank ladder and provenance it was
built with. Any dataset that is not the original bird build uses this, because
its ranks cannot be guessed: the app has no way to know that a whale poster roots
at an *order* unless the file says so.

```ts
interface TaxonomyFile {
  schema: 2;
  meta: {
    id?: string;              // dataset id, matching local/posters.json
    title?: string;           // suggested poster title
    source: string;           // human-readable provenance
    sourceUrl?: string;
    retrieved: string;        // ISO date of the data (oldest cached response, CSV
                              // download, or AviList extraction), not of the build
    speciesList?: string;     // list source: the name-list file, package-relative
    region?: { id, label, gadmGid };   // present when --region was used
    minOccurrences?: number;  // the region filter's occurrence floor
    ladder: { id: string; label: string }[];   // coarse to fine
    roles: RankRoles;
    unit: { one: string; many: string };       // noun for what `count` counts
    defaultDepth: string;     // rank the app opens at
    counts: Record<string, number>;            // nodes per rank
  };
  tree: TaxonNode;
}

interface TaxonNode {
  name: string;        // scientific name; the root is whatever --taxon resolved to
  rank: string;        // a rank id from meta.ladder
  common?: string;     // English name where known (omitted otherwise)
  count: number;       // leaves at or below this node (leaf = 1)
  status?: string[];   // aos source only; see below
  children?: TaxonNode[]; // omitted on leaves
}
```

In emitted files `count` comes after `children`; the example below lists it
first for readability. Consumers should not depend on key order.

## Rank roles

The ladder alone does not say how a rank should be *drawn*. `meta.roles` does:

| role | meaning |
|---|---|
| `hub` | the root node's rank — the centre of the poster |
| `leaf` | the terminal rank; what the poster is a list *of* |
| `colorRoots` | ranks that claim their own hue; everything below fades from it |
| `blob` | the rank whose subtree packs as one unit in the compact fill |
| `italic` | ranks written in italics, by taxonomic convention |
| `linkWidth` | connector width by target rank |

A rank id is never compared against a literal anywhere in the app — see
`app/src/taxonomy/ranks.ts`, which is the single reader of this block.

## Ladders by source

| source | ladder |
|---|---|
| `aos` | `class → order → [superfamily] → family → [subfamily] → genus → species` |
| `gbif` | GBIF's own: `kingdom → phylum → class → order → family → genus → species`, trimmed to the ranks below the requested root. A root off that ladder (a suborder, say) heads a ladder that resumes below its deepest ladder ancestor. **GBIF has no subfamily or tribe tier** — that is a property of the backbone, not an omission here. |
| `list` | the GBIF ladder, trimmed to the ranks that actually branch across the resolved names, under an optional synthetic root (`--root-name Trees --root-rank root`) |
| `avilist` | `class → clade → [subclade] → order → [suborder] → [infraorder] → [parvorder] → [superfamily] → family`. `clade` and `subclade` are unranked groupings, not Linnaean ranks. |

Only ranks that actually appear in the emitted tree are listed in `meta.ladder`.
The `list` source also drops a tier where every species shares one value, since
it adds a ring of nothing; `avilist` leaves such tiers out of its outline by hand.
`aos` and `gbif` keep every tier.

## Notes

- **Variable depth.** For `aos`, the `superfamily` rank appears only for families
  with a widely-accepted superfamily (curated in
  `lib/sources/aos/family-superfamily.json`, currently passerine-focused), and
  `subfamily` only for families that are subdivided. Consumers should walk
  `children` by `rank`, not assume a fixed depth.
- **Ordering.** Children are sorted by `count` descending, then `name` — stable
  and convenient for layout. Re-sort downstream if you need taxonomic order. The
  `avilist` source is the exception: it keeps its outline's order, which follows
  relationship.
- **Counts** roll up leaves. With `--collapse-at family` the leaves are families
  but the counts still report the species beneath them, which is why `meta.unit`
  is separate from the leaf rank.
- **`status`** is `aos`-only, on species leaves: any of `accidental`, `hawaiian`,
  `introduced`, `nonbreeding`, `extinct`, `misplaced`.

## Example (abridged, schema 2)

```json
{
  "schema": 2,
  "meta": {
    "id": "cetacea",
    "source": "GBIF Backbone Taxonomy",
    "retrieved": "2026-08-18",
    "ladder": [
      { "id": "order", "label": "Order" }, { "id": "family", "label": "Family" },
      { "id": "genus", "label": "Genus" }, { "id": "species", "label": "Species" }
    ],
    "roles": {
      "hub": "order", "leaf": "species", "colorRoots": ["family"],
      "blob": "family", "italic": ["genus", "species"],
      "linkWidth": { "family": 3.2, "genus": 2 }
    },
    "unit": { "one": "species", "many": "species" },
    "defaultDepth": "species",
    "counts": { "order": 1, "family": 14, "genus": 40, "species": 95 }
  },
  "tree": {
    "name": "Cetacea", "rank": "order", "common": "Whales, Dolphins & Porpoises", "count": 95,
    "children": [
      { "name": "Delphinidae", "rank": "family", "common": "Ocean Dolphins", "count": 40,
        "children": [
          { "name": "Orcinus", "rank": "genus", "count": 1,
            "children": [
              { "name": "Orcinus orca", "rank": "species", "common": "Killer Whale", "count": 1 }
            ] } ] } ]
  }
}
```
