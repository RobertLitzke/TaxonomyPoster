# taxonomy-data

A standalone, zero-dependency Node tool that turns a taxonomic source into a
nested taxonomy tree as JSON, e.g.

```
Order → [Superfamily] → Family → [Subfamily] → Genus → Species
```

The output is a single JSON file (see [`schema.md`](schema.md)) that any project
can consume — it's what the TaxonomyPoster webapp renders, but it has no
dependency on the app.

## Sources

Pick one with `--source`. All four are offline after the first fetch. `aos`
reads the CSV that `fetch-sources.mjs` downloads, `avilist` reads committed
files, and `gbif` and `list` cache every HTTP response under `raw/gbif/`;
`--offline` makes those two fail rather than touch the network. The cache is
gitignored, so on a fresh clone the first build of a GBIF poster queries the
live API, and its result can drift as the GBIF backbone changes.

Builds are byte-stable: rebuilding from the same inputs writes identical files.
`meta.retrieved` is the date of the data, not of the build: the oldest cached
GBIF response used, the AOS CSV's download date, or the AviList extraction date.
`--retrieved YYYY-MM-DD` overrides it.

### `aos` — the bird checklist (default)

The American Ornithological Society *Check-list of North and Middle American
Birds* (<https://checklist.americanornithology.org/>). One CSV that already
carries `order, family, subfamily, genus, species`, English common names, and
status flags (accidental / introduced / extinct / …).

Family English names ("New World Sparrows") are not in the AOS export, so they're
merged in from a committed lookup (`lib/sources/aos/family-names.json`, written by
`extract-avilist.py` from [AviList v2025](https://www.avilist.org/)). Order labels
("Perching Birds") come from `order-names.json`, and the optional superfamily tier
from `family-superfamily.json` — both curated.

`--names <file>` keeps only the species in a name list. Names are matched case-insensitively and a trailing
subspecies token is ignored, so `Buteo jamaicensis calurus` still matches
`Buteo jamaicensis`; unmatched names are reported. (`--region <file>` is the old
spelling of this flag and still works, with a warning.)

> Scope note: the AOS list covers North **and Middle** America (through Panama),
> so it's a superset of US/PNW birds. It is a *master* tree — the app prunes it to
> a species list at render time — which is why `--max-taxa` does not apply to it.

### `gbif` — any clade

The [GBIF backbone](https://www.gbif.org/dataset/d7dddbf4-2cf0-4f39-9b2a-bb099caae36c)
via the Species API, so any taxon works: `--taxon Cetacea`, `--taxon Mammalia`,
`--taxon Pinales`. One paged `/species/search` sweep returns the whole leaf set
with its ancestry *and* its English names inline, so a clade costs a handful of
requests however large it is.

`--dataset-key` reads another GBIF checklist instead, e.g. Catalogue of Life,
`7ddf754f-d193-4cc9-b351-99906754a03b`. `--taxon` is still resolved in the
backbone first and then looked up by name in that checklist, since every
checklist has its own keys. The checklist must flag extinct taxa for the
`isExtinct` filter below to work; Catalogue of Life does.

A `--taxon` whose rank is not on GBIF's ladder (a suborder, say, reached by its
numeric key) starts at the deepest ladder rank in its classification.

Two filters are on by default and matter a lot: `status=ACCEPTED` drops synonyms,
and `isExtinct=false` drops the fossil record. Cetacea returns **695** species
without the latter and **95** with it.

GBIF flags only some groups, though, and `isExtinct=false` also drops every species
with no flag at all: for Odonata that drops 6,545 species and keeps 29. The build reports how many it
left out, and `--keep-unflagged` keeps them, dropping only species known to be extinct.
It suits most insects and any regional poster. For a whole clade it can let in fossils
nobody flagged, so check the result.

Some names match more than one taxon, Amphibia among them. The build then lists the
accepted ones with their keys, and `--taxon 131` settles it. GBIF search
stops at 100,000 records, so the largest orders have to be built a family at a time or
from a list.

`--region` intersects with an occurrence facet, so the tree keeps only species
actually recorded there. The facet is paged, so a big clade in a well-recorded
region is not cut off. `--min-occurrences` is the quality floor that goes with
it — it drops vagrants, single plantings and misidentifications, and it is the
main knob for getting a regional poster down to a sane size.

> GBIF's ladder has **no subfamily or tribe tier** — that is a property of the
> backbone, not a limitation here. Bird posters have those ranks only because the
> AOS source supplies them.

### `list` — a curated set of names

For poster subjects that are not a clade. "Trees of Washington" is the motivating
case: *tree* is a growth habit, GBIF has no habit field, and no query can express
it. So the names are listed by hand, one per line, and GBIF supplies only the
classification and the English names.

Matching is deliberately strict: only an exact match to an accepted species
(or infraspecific) name is used. A fuzzy match, a synonym, or a misspelt epithet
that GBIF would widen to its genus is a hard error naming the substitution GBIF
*would* have made. That is how the two synonyms in the original tree list were
caught (`Callitropsis nootkatensis` → `Xanthocyparis nootkatensis`,
`Alnus viridis` → `Alnus alnobetula`). A printed poster is the wrong place to
discover a fuzzy match.

`--region` here checks each name on its own: a name is kept when GBIF holds at
least `--min-occurrences` records of it in the region (default 1).

### Common-name overrides (`gbif` and `list`)

GBIF's English names are a vote among its sources and sometimes the worse
spelling wins. Two optional files, keyed by scientific name, take precedence:

- `presets/common-overrides.json` applies to every `gbif` and `list` build;
- `data/common-overrides.<dataset-id>.json`, relative to the working directory (so
  `local/data/` for a poster), applies when `--dataset-id` matches, and wins over the
  shared file.

```json
{ "Pseudotsuga menziesii": "Douglas-fir" }
```

None exist yet. A file that exists but does not parse stops the build.

### `avilist` — every bird family in the world

[AviList v2025](https://www.avilist.org/), the unified global checklist: 252
families in 46 orders, covering 11,131 species. Two committed files, so the build
needs nothing else:

- `lib/sources/avilist/families.json` comes straight from the AviList workbook,
  with the date it was extracted. `python extract-avilist.py
  raw/AviList-v2025-extended.xlsx` regenerates it when a new release lands, along
  with `lib/sources/aos/family-names.json` (needs `openpyxl`; only this step does).
- `lib/sources/avilist/higher-taxa.json` is a hand-kept outline of everything
  AviList does not supply: the tiers between class and family and their English
  names. Major clades follow Stiller et al. 2024 (Nature) with Afroaves and
  Australaves from Prum et al. 2015; passerine tiers follow Oliveros et al. 2019
  (PNAS).

The outline is checked against AviList on every build. A family it misses, repeats
or invents, or files under the wrong order, is a hard error naming the family.

Neognathae and Neoaves are deliberately not nodes. Neoaves holds 95% of the tree,
so as a single node it would be a spoke with everything else hanging off it. The
first ring is the ten major clades instead, and the poster's title block names the
split in words. Single-family tiers are left out as well, because they add a ring
of nothing, and an order of one family carries no English name of its own: the
family beneath it supplies that.

Family counts are species, so `count` is 2 for the ostriches and 6,705 at
Passeriformes, even though the leaves are families.

## Usage

`posters.mjs` manages the posters in the repo's gitignored `local/` folder. It runs
`build-taxonomy.mjs`, puts the result in `local/data/` and lists it in
`local/posters.json`, which is what the app reads.

```sh
node posters.mjs add whales --label "Whales" --source gbif --taxon Cetacea
node posters.mjs list
node posters.mjs build whales              # rebuild from its stored flags
node posters.mjs build --all --offline     # every poster, from the cache only
```

Builds run from inside `local/`, so a name list is given as `--names data/<file>.txt`.
Set `TAXONOMY_LOCAL` to use another folder.

To get a JSON file for some other project, call the builder directly:

```sh
node build-taxonomy.mjs --source gbif --taxon Mammalia --collapse-at family --wrap \
  --out dist/mammal-families.json

node fetch-sources.mjs                     # the AOS CSV, once, into raw/
node build-taxonomy.mjs --source aos --wrap --out dist/north-american-birds.json
```

### Tests

`npm test` runs every source and both commands end to end. A stand-in for GBIF
(`tests/fake-gbif.mjs`) answers the requests, so nothing reaches the network. Set
`TAXONOMY_CACHE` to keep the GBIF cache somewhere other than `raw/gbif/`.

### Options

| flag | meaning |
|------|---------|
| `--source <id>` | `aos` \| `gbif` \| `list` \| `avilist` (default `aos`) |
| `--out <path>` | output JSON |
| `--pretty` | pretty-print the JSON |
| `--wrap` | emit the schema-2 wrapper (ladder + provenance) |
| `--dataset-id <id>` / `--title <text>` | recorded in the wrapper meta |
| `--retrieved <YYYY-MM-DD>` | override `meta.retrieved` |
| **aos** | |
| `--input <path>` | source CSV (default `raw/aos-nacc.csv`) |
| `--names <path>` | name-list file; keep only these species (`--region <path>` is a deprecated alias) |
| `--exclude <list>` | drop species by status: `accidental,hawaiian,introduced,nonbreeding,extinct,misplaced` |
| `--no-subfamily` | collapse the subfamily rank (family → genus directly) |
| **gbif** | |
| `--taxon <name\|key>` | root clade, e.g. `Cetacea` or `733` |
| `--dataset-key <uuid>` | GBIF checklist to read (default: the GBIF backbone) |
| `--keep-unflagged` | keep species GBIF flags neither extant nor extinct |
| `--region <id\|gadmGid>` | region id from `presets/regions.json`, or a raw GADM gid |
| `--min-occurrences <N>` | occurrence floor for `--region` (default 1) |
| **list** | |
| `--names <path>` | name-list file |
| `--region <id\|gadmGid>` / `--min-occurrences <N>` | keep only names recorded in the region |
| **gbif and list** | |
| `--refresh` / `--offline` | ignore the cache / never touch the network |
| **shaping** | |
| `--collapse-at <rank>` | emit leaves at this rank and stop (e.g. `family`) |
| `--max-taxa <N>` | refuse to write more than N nodes (default 1200) |
| `--top-branches <N>` | keep only the N richest top-level branches |
| `--force` | write anyway when `--max-taxa` is exceeded |
| `--root-name` / `--root-common` / `--root-rank` | override the root node |
| `-h, --help` | help |

A name-list file has one scientific name per line; `#` starts a comment, on its
own line or after a name. Unknown flags are an error, and a flag that does not
apply to the chosen source draws a warning.

### Getting a big clade onto a poster

Mammalia is 6,323 extant species — unposterable at species level. `--max-taxa`
refuses to write it and names the ways out, rather than truncating silently:

- `--collapse-at family` → 162 families, counts still rolling up species;
- `--region wa --min-occurrences 25` → 120 species actually recorded in Washington;
- `--top-branches N` → the richest branches only, reporting what was dropped.

There is deliberately no "Other" bucket: a fake taxon on a taxonomy poster is
worse than an honest omission.

## Layout

```
build-taxonomy.mjs           CLI entry point; source dispatch + shared shaping
posters.mjs                  adds and rebuilds the posters in local/
fetch-sources.mjs            downloads the AOS CSV into raw/
extract-avilist.py           AviList workbook -> lib/sources/avilist/families.json
lib/build-tree.mjs           generic: source rows → nested tree (counts, sorting)
lib/csv.mjs                  tiny RFC-4180 CSV parser
lib/names.mjs                name-list files and binomial matching
lib/paths.mjs                package-relative paths
lib/pool.mjs                 small concurrency pool for GBIF lookups
lib/roles.mjs                default and present-only rank roles
lib/sources/aos.mjs          AOS CSV → source rows
lib/sources/aos/*.json       family names (from AviList), curated order names and superfamily tier
lib/sources/gbif.mjs         a GBIF clade → source rows
lib/sources/list.mjs         a curated name list → source rows
lib/sources/avilist.mjs      AviList + the outline → source rows, cross-checked
lib/sources/avilist/*.json   the extracted families, the curated higher-taxa outline
lib/gbif/client.mjs          cached, rate-limited, retrying HTTP
lib/gbif/taxa.mjs            species/match, species/search, vernacularNames
lib/gbif/occurrence.mjs      species recorded in a region (paged facet, per-taxon count)
lib/gbif/regions.mjs         --region presets and GADM gids
lib/gbif/overrides.mjs       the common-overrides files
lib/gbif/vernacular.mjs      pick one English name out of GBIF's many
presets/regions.json         region id → GADM gid
raw/gbif/                    API response cache (gitignored)
dist/                        default --out location (gitignored)
```

Sources are decoupled from the tree builder: each `load()` returns
`{ ladder, root, roles, meta, rows }` plus optional `unit`, `keepOrder` (skip the
count sort), `masterTree` (exempt from `--max-taxa`) and `notes` (stats and
warnings for the CLI). A row is
`{ path: [{rank, name, common?}, …], leaf: {name, rank?, common?, status?, count?} }`.
Adding a source means writing one module; `build-tree.mjs` never learns about it.

## Reusing elsewhere

```js
import { load } from './lib/sources/gbif.mjs';
import { buildTree } from './lib/build-tree.mjs';

const src = await load({ taxon: 'Cetacea' });
const { tree } = buildTree(src.rows, { ladder: src.ladder, root: src.root });
```

## Regenerating the AviList lookups

`lib/sources/avilist/families.json` and `lib/sources/aos/family-names.json` are
committed so the bird builds stay offline and dep-free. To refresh them from a
newer AviList release, download the AviList *extended* `.xlsx` into `raw/` and run
`python extract-avilist.py raw/<file>.xlsx`. The script adds `Icteriidae`, which
the AOS checklist uses and AviList does not.
