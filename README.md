# TaxonomyPoster

TaxonomyPoster turns a taxonomic hierarchy into a hand-lettered, print-ready poster in the browser. Feed it a clade from GBIF or your own list of species, let an automatic fill get you close, then fine-tune labels, Bezier connectors, and illustrations by hand. When you are done, run a print preflight check and export a layered SVG that opens in Illustrator with editable text and embedded fonts.

![Birds of Washington, 362 species, as a hub-and-spoke poster with bird illustrations](docs/birds-washington.jpg)

## Layouts and fills

Every poster starts from the same taxonomy tree and can be laid out in two styles. Whichever you choose, every label and connector remains editable by hand afterwards.

### Hub and spoke

The root sits in the centre and branches fan out to the species, as in the Birds of Washington poster above. A **fill** spreads the tree across a crop frame of any aspect ratio. Four fills are built in, shown here on the same 48 trees with no manual edits:

![The Classic, Compact, Perimeter and Drawn fills on the trees of Washington](docs/fills.jpg)

| Fill      | How it arranges the tree                                                                                                                                             | Best for                                      |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Classic   | Keeps each branch in its own wedge and pushes it out to the frame.                                                                                                   | Small, even trees                             |
| Compact   | Stacks each family's species in a tight cluster beside its name, leaving open space between clusters.                                                                | A rough starting point for manual arrangement |
| Perimeter | Lines species around the edge of the frame in tree order, with gaps between groups, and sweeps branches out from a centred hub.                                       | Trees with many long names                    |
| Drawn     | The Perimeter fill, with small families nested in open space inside the frame where they fit without crossings. Nesting can be turned off.                           | Starting close to a finished poster           |

After each fill, the app reports how many labels still overlap. Large posters with hundreds of species still benefit from a manual pass. This poster of the world's 252 bird families started with the Drawn fill:

![Birds of the World, 252 families, begun with the Drawn fill](docs/birds-world.jpg)

### Top-down tree

The root sits at the top, each rank gets its own row, and species line the bottom reading downward. Group names run horizontally when they fit and rotate vertically when they do not. The fill stretches the rows and columns to match your crop frame.

![Trees of Washington as a top-down tree](docs/top-down.jpg)

## From raw data to print

### Building and filtering trees

TaxonomyPoster ships with a zero-dependency CLI (`taxonomy-data/`) that fetches and caches taxonomic data as plain JSON:

- Pull any clade from the GBIF backbone (order, family, class) or another GBIF checklist such as Catalogue of Life, optionally filtered to a region (Washington, Oregon, California, British Columbia, and Alaska are built in by name, and any GADM region ID works).
- Filter out vagrants and garden escapes with a minimum occurrence count, exclude extinct species, stop at a higher rank while preserving species counts, or trim a massive clade to its richest branches.
- Start from your own list of scientific names when your subject is not a single clade (such as regional trees). Strict matching stops the build on misspellings or synonyms and shows what GBIF expected, so the wrong species never slips onto a print.
- Work completely offline with bundled AviList data for all 252 world bird families, or pull the AOS checklist for North and Middle American birds (with subfamilies and superfamilies).
- Every GBIF response is cached locally, and each poster stores the flags that built it so a single command rebuilds one poster or all of them.

Inside the app, you can switch between posters from the toolbar, open any taxonomy JSON from disk, edit the species list live (including subspecies), fold single-species genera to save a tier, or cap the display at any rank in the data.

### Direct manipulation and artwork

Automatic layouts get you 80% of the way; the browser canvas handles the rest so you do not have to fight raw paths in a separate vector editor:

- Drag any label and its connectors follow; Shift-drag to move a label along with its entire subtree.
- Rotate labels or subtrees in fixed steps, flip labels to read from the other side, resize individual labels, or delete single-child groups to promote their child.
- Click any connector to reshape it with two Bezier handles (double-click a handle to reset). Bent connectors keep their curve shape when you move the labels at either end.
- Snap to a configurable grid (up to 100 px), zoom and pan smoothly, and step through 100 levels of undo/redo covering fills, frame changes, and images.
- Drop SVG, PNG, JPG, or WebP illustrations straight onto the poster. Move, resize, rotate, flip, fade, and layer them behind or in front of the tree. Imported SVGs stay sharp as vector shapes (with scripts and external links stripped), and all artwork stays put through redraws, fills, and palette swaps.
- Cut a photo out of a plain background, such as a white sky, with one click.

### Lettering, colour, and framing

- Four handwriting fonts are bundled (Caveat, Patrick Hand, Kalam, and Architects Daughter), alongside optional system fonts (Segoe Print, Segoe Script, Ink Free, Gabriola, Bradley Hand).
- Group labels show both English and scientific names ("Swifts (Apodidae)"); species show English names by default (configurable to show both), with scientific names italicised when no English name exists.
- Three CMYK-safe palettes (Forest & Earth, Frost & Sage, Coastal PNW) assign contrasting hues to neighbouring branches, carry colour down to species with adjustable depth fade, and taper main branches by species count.
- Labels get a paper-coloured halo where they cross lines. Groups can render as species-sized circles or plain wrapped text, and species circles can be hidden entirely.
- Finish the sheet with adjustable paper grain, a vignette, an inset border, and a positioned title block (plain, outlined, or panelled) that auto-fills the species count and date.

### Print preflight and Illustrator export

TaxonomyPoster is built to hand off cleanly to a print shop or Adobe Illustrator:

- Pick standard US trim sizes (8.5 x 11 up to 36 x 48 in), ISO sizes (A4 to A0, B2), or custom dimensions in portrait or landscape, with configurable bleed, crop marks, and slug area.
- Tag neutral text for black-only ink (`data-ink="k"`) so small names do not fringe if a press misregisters.
- Run the built-in preflight panel before exporting. It checks for labels or artwork crossing the trim, elements inside the safe margin, minimum type size and line weight in printed points, bleed depth, aspect ratio mismatches, bitmap DPI at print size, and out-of-gamut or over-inked colours (estimated against ISO 12647-2 coated-stock aim values). Findings are sorted by severity with suggested fixes.
- Export a single self-contained SVG with subsetted bundled fonts embedded, named layers (background, connectors, circles, labels) grouped by branch, and Illustrator-specific workarounds for text halos and nested SVGs. Text remains editable as text in Illustrator.

### Local-first workflow

Everything runs on your own machine with no account and no uploads. Save named layouts to `local/` or download them as JSON to move between machines. If you later update a poster's species list and reopen a saved layout, reconciliation places new species beside the frame, removes dropped ones, and leaves all your hand-arranged labels untouched.

## Getting started

You need Node 18 or later. The repository ships the tool without posters, so the first step is to build one:

```sh
git clone https://github.com/RobertLitzke/TaxonomyPoster.git
cd TaxonomyPoster/taxonomy-data
node posters.mjs add whales --label "Whales" --source gbif --taxon Cetacea

cd ../app
npm install
npm run dev      # http://localhost:5330
```

That fetches the 95 living whales, dolphins, and porpoises from GBIF and saves them in `local/`, which git ignores.

### Starting a poster with Claude Code

The repo includes a `/add-poster` skill that builds a poster from a plain-English description. Open the folder in Claude Code and run:

```
/add-poster dragonflies of Washington
```

It installs the app, picks a data source and flags, builds the tree, checks the counts, and opens the poster. The skill lives in [`.claude/skills/add-poster/SKILL.md`](.claude/skills/add-poster/SKILL.md) and doubles as a manual for choosing sources and tuning results.

## Adding posters

`posters.mjs` builds a tree and registers it in the app. The flags after `--label` choose the source and filters:

```sh
# a clade in one region, skipping strays with under 20 records
node posters.mjs add wa-dragonflies --label "Dragonflies of Washington" \
  --source gbif --taxon Odonata --region wa --min-occurrences 20 --keep-unflagged

# your own list, one scientific name per line in local/data/my-trees.txt
node posters.mjs add my-trees --label "My trees" \
  --source list --names data/my-trees.txt --root-name Trees

# every bird family in the world
node posters.mjs add birds-world --label "Birds of the world" --source avilist

node posters.mjs list
node posters.mjs build whales      # rebuild from the flags it was added with
```

| Source    | Covers                                                         | Needs                         |
| --------- | -------------------------------------------------------------- | ----------------------------- |
| `gbif`    | Any group in the GBIF backbone, optionally limited to a region | Network on the first build    |
| `list`    | Any set of species, classified by GBIF                         | Network on the first build    |
| `avilist` | The world's 252 bird families                                  | Nothing                       |
| `aos`     | Birds of North and Middle America, with subfamilies            | `node fetch-sources.mjs` once |

See [`taxonomy-data/README.md`](taxonomy-data/README.md) for every flag and how each source behaves.

## The local folder and static builds

Everything you create stays in `local/`:

```
local/
  posters.json         the posters the app lists, and the flags that built each one
  data/                taxonomy files and species lists
  layouts/<poster>/    layouts saved from the app
```

While running via `npm run dev` or `npm run preview`, **File > Save layout...** writes directly to `local/` and **Saved layouts** reopens them (the dev server only accepts local requests). **File > Open file...** opens any taxonomy or layout JSON from disk. Set `TAXONOMY_LOCAL` to store this folder elsewhere.

`npm run build` outputs a static site in `app/dist/` with no posters included. To host posters online, copy `local/posters.json` and `local/data/` into `app/dist/local/`. In static mode, layouts download as JSON instead of saving to disk.

## Repository layout

| Folder                              | Contents                                                                                                    |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [`app/`](app)                       | The web app (TypeScript and Vite, no UI framework). [Its README](app/README.md) covers usage and internals. |
| [`taxonomy-data/`](taxonomy-data)   | Zero-dependency CLI that builds taxonomy files; usable without the app.                                     |
| [`.claude/skills/`](.claude/skills) | The `/add-poster` skill.                                                                                    |
| `local/`                            | Your posters and layouts (gitignored).                                                                      |

### Tests

Run `npm test` in `taxonomy-data/` for the CLI tests, and in `app/` for logic and browser tests. Neither touches the network or your `local/` folder. See [the app README](app/README.md#tests) for browser test setup.

## Data sources and credit

### Included in this repo

- **AviList**, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). AviList Core Team. 2025. AviList: The Global Avian Checklist, v2025. <https://doi.org/10.2173/avilist.v2025>. Bird families, English names, and species counts are extracted from the workbook as JSON.
- **Higher bird groups** between class and family follow a hand-maintained outline based on Prum et al. 2015, Oliveros et al. 2019, and Stiller et al. 2024.

No species lists are included in the repository. The sample posters above were built from:

| Picture                               | Data                                                                 |
| ------------------------------------- | -------------------------------------------------------------------- |
| Birds of Washington                   | AOS checklist, with family names from AviList                        |
| Birds of the World                    | AviList and the outline of higher groups                             |
| Trees of Washington (fills, top-down) | A hand-made list, classified and named by the GBIF Backbone Taxonomy |

### Fetched when you build a poster

- **GBIF Backbone Taxonomy**, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). GBIF Secretariat (2023). GBIF Backbone Taxonomy. Checklist dataset <https://doi.org/10.48580/d477p>, accessed via GBIF.org. English names come from GBIF's vernacular records, contributed by many datasets under their own licences.
- **AOS checklist**. Chesser, R. T., S. M. Billerman, K. J. Burns, C. Cicero, J. L. Dunn, B. E. Hernández-Baños, O. Johnson, N. A. Mason, and P. C. Rasmussen. 2026. Check-list of North American Birds (online). American Ornithological Society. <https://checklist.americanornithology.org/taxa/>. Because the site states no reuse licence, its data is not bundled here; check with the AOS before publishing work built from it.

A poster inherits the terms of its underlying data. If you publish one, credit the source using the title block's data credit field.

## Licence

Code and documentation are MIT licensed; see [`LICENSE`](LICENSE). This does not cover the sample posters in `docs/` or the taxonomic data, which retain the terms above. The bundled fonts (Caveat, Kalam, Patrick Hand, Architects Daughter) are under the SIL Open Font License; see [`app/public/fonts/OFL.txt`](app/public/fonts/OFL.txt).