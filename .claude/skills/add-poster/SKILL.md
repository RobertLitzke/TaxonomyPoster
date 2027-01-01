---
name: add-poster
description: Set up TaxonomyPoster and add a poster to local/ by fetching a taxonomic tree (whales, dragonflies of Washington, a hand-picked species list, the world's bird families). Use for first-time setup, when someone asks for a new poster, tree, clade or region, or to rebuild, retune or fix the data behind an existing one.
---

# Add a poster

A poster is one entry in `local/posters.json` plus one taxonomy file in `local/data/`.
`local/` is gitignored: never commit it, and never put poster data anywhere else in the repo.

## First-time setup

Needs Node 18 or later. From the repo root:

```sh
cd app && npm install
```

`taxonomy-data/` has no dependencies to install.

## 1. Settle the subject

Work out the group, the region if there is one, and what the leaves are (species, or families
for something very large). Ask only if the request leaves one of these open. A poster reads
well up to about 400 leaves.

## 2. Pick the source

| Subject | Source |
|---|---|
| One scientific group at a GBIF rank (class, order, family, genus) | `--source gbif --taxon <name>` |
| The same, limited to a place | add `--region <id> --min-occurrences <n>` |
| Anything that isn't one group: trees, tidepool life, butterflies (a superfamily, which GBIF lacks), a personal list | `--source list --names data/<file>.txt` |
| Every bird family in the world | `--source avilist` |
| North and Middle American birds, with subfamilies | `--source aos`, after `node fetch-sources.mjs` |

Region ids are in `taxonomy-data/presets/regions.json`. For anywhere else pass a GADM id in
the same form as the ones there, or add the place to that file.

For `list`, write `local/data/<file>.txt`: one accepted scientific name per line, `#` for comments.
Use names from a source the user gives you or that you can cite in a comment, not from memory alone.
The build stops on a synonym or misspelling and prints the name GBIF would have used. Correct the
list; don't work around the check.

## 3. Build it

From `taxonomy-data/`:

```sh
node posters.mjs add wa-dragonflies --label "Dragonflies of Washington" \
  --source gbif --taxon Odonata --region wa --min-occurrences 20 --keep-unflagged \
  --title "Dragonflies of Washington"
```

The id is lowercase letters, digits and dashes. Everything after `--label` goes to
`build-taxonomy.mjs`; run `node build-taxonomy.mjs --help` for the rest. The command builds the
file, then adds the entry with the flags stored under `build`, so it can be rebuilt later. A failed
build adds nothing.

`--title` is the title-block text. `--root-common "Dragonflies & Damselflies"` names the root in
English.

## 4. Read the output

Check the counts against what the subject should have before calling it done.

| Output | What to do |
|---|---|
| `N species ... have no extinct flag in GBIF and were left out` | If N is a large share, rebuild with `--keep-unflagged`. Most insects and many plants need it. Without a region it can also let in fossil or doubtful names, so look over the result. |
| `is ambiguous in the GBIF backbone` | Pass the numeric key it lists: `--taxon 131` for Amphibia. |
| `did not match anything` | Check the spelling. Superfamilies, subfamilies and tribes don't exist in GBIF; use `list`. |
| `exceeds --max-taxa` | Add a region, raise `--min-occurrences`, or use `--collapse-at family`. Don't reach for `--force`. |
| Vagrants or garden escapes in a regional list | Raise `--min-occurrences` (20 to 100 is typical). |
| A poor English name | Put `{ "Scientific name": "Better name" }` in `local/data/common-overrides.<id>.json` and rebuild. |

Groups above about 100,000 species (Lepidoptera, Coleoptera) are past what GBIF's search will page
through. Build one family, or use `list`.

To change a poster, edit its `build` flags in `local/posters.json`, then
`node posters.mjs build <id>`. GBIF answers are cached in `raw/gbif/`; `--refresh` asks again.

## 5. Tune the entry (optional)

Edit the entry in `local/posters.json`:

- `layoutStyle`: `"down"` opens it as a top-down tree instead of hub and spoke.
- `ringOrder`: scientific names of the first tier, in display order, so related groups sit
  together. Names from deeper tiers (the orders of a poster whose first tier is classes)
  order those groups as well. A group drawn under its only member's name (an order of one
  family, on a poster of families) has to be listed by that name.
- `layout.nodeScale`: about 3.5 to 4 for a poster under 100 leaves.
- `fillAlgorithm`: the default is Compact. `"perimeter"` or `"drawn"` may fit a dense poster that Compact
  reports overlaps on, and `"drawn"` suits many long labels. `leafScientific: true` prints both names.
- `title`: `title`, `subtitle`, `region`, `source`, `show`, `corner`.

The full list is `DatasetEntry` in `app/src/taxonomy/dataset.ts`.

## 6. Show it

Start the app with `npm run dev` in `app/` and open `http://localhost:5330/?dataset=<id>`. Look at
it: check that it draws, that the count under the species box is right, and that no names are listed
as unresolved. Tell the user the leaf count, the source and date, and anything left out.

## Credit

Posters inherit the terms of their data. GBIF's backbone and AviList are CC BY 4.0 and need a credit
line; the title block's Source field is the place for it. No reuse licence was found for the AOS
checklist, so don't publish its data without checking with the AOS. For any other list, record where
it came from in a comment at the top of the file.
