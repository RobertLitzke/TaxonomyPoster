# Taxonomy Poster (webapp)

A single-page app that turns a list of species into a hand-lettered poster of their
taxonomic hierarchy, lets you drag it into shape, and exports an SVG to finish in
Illustrator.

![Birds of the World](../docs/birds-world.jpg)

## Run

```sh
npm install
npm run dev       # opens http://localhost:5330
npm run build     # static bundle in dist/, to host from any folder
npm run preview   # serve that bundle locally, with local/ attached
```

Posters come from the repo's gitignored `local/` folder; see the
[main README](../README.md#getting-started) for making one. The fonts are bundled, so
nothing is fetched from the network at runtime.

## Use

The toolbar holds the **File** menu, the poster picker, four stages, undo and redo, and
**Keyboard and mouse**, which lists every gesture and shortcut. The sidebar shows the
settings of the stage you are on.

**Species** decides what is on the poster. The list has one scientific name per line; edit
it and press **Render**, or **Load ...** to get the poster's own list back. Names that don't
resolve, including one-word names, are listed under the box and counted on the tab. **Show
detail down to** sets how deep the tree goes.

**Arrange** decides where things go.

- **Layout style** chooses between hub and spoke and a top-down tree. Hub and spoke puts the
  root at the centre, the first rank around it in rings, and every branch fanning out to its
  leaves.
- **Crop frame** drops a guide rectangle of the given aspect ratio (drag its top-left handle
  to move it, its bottom-right handle to resize), or of the print size if one is set.
- **Fill frame** spreads the tree across the frame with the chosen **Fill algorithm**:
  Classic, Compact, Perimeter or Drawn (see below). The top-down tree has one fill, which
  stretches its rows and columns to the frame.
- **Decor images**: drop SVG or PNG/JPG files onto the poster (or **Add image...**) to place
  free-floating silhouettes. A dropped SVG is sanitized (an allowlist of SVG elements and
  attributes; its `<style>` rules are applied inline and removed) and inlined as real vector
  shapes, because Illustrator and several RIPs will not render a nested SVG.
- **Cut out**, beside a PNG/JPG in the image list, removes its background and crops it to the
  subject. A plain background, such as a white sky, needs nothing else. For a busy one, have
  BackgroundRemover running, a separate app that is not published yet: under `npm run dev`
  or `npm run preview` its AI cutout is then used for every image. It is looked for
  at `http://127.0.0.1:5211`, or `BACKGROUND_REMOVER_URL` if that is set.

On the poster itself, drag any node to adjust it; connectors follow. Click a connector to
pull its curve by two handles. A selected label can be rotated, flipped and resized from the
keyboard, and Delete removes a node that has exactly one child and joins the child to its
grandparent.

**Style** sets the palette, colours, font, how labels and branches are drawn, texture, border
and the title block. It restyles in place, so hand edits survive.

**Print** sets a physical trim, bleed and crop marks, and the ink limits for a press.
**Preflight for print** checks the live poster against them: what crosses the trim, the
smallest type and line in points, ink coverage and colours outside a coated-stock gamut.
**Export SVG** writes a self-contained SVG with the font embedded (only the subsets the
poster uses) and text kept as editable text, grouped into named layers for Illustrator.

A redraw starts the poster over, so Render, the detail settings and a new layout style ask
first if there are hand edits you have not saved. Undo does not cross a redraw.

The File menu saves layouts to `local/layouts/` and lists the ones saved for this poster.
**Download layout JSON** keeps the same thing (positions, curves, decor and settings) as a
file, and **Open file...** takes a layout or a taxonomy JSON from anywhere on disk. A taxonomy
opened this way stays in the picker until you reload. With **Reconcile layouts to the species
list** ticked, an opened layout gains the names it lacks, parked beside the frame, and loses
the ones not in the list.

## Tests

```sh
npm run test:unit      # layout, taxonomy, print, colour and local/ server logic (Vitest)
npm run test:browser   # the real page: editing, fills, saving, export (Playwright)
npm test               # both, after type-checking them
```

The browser tests need a browser once: `npx playwright install chromium`, or set
`PW_CHANNEL=msedge` or `chrome` to use an installed one. They run on a made-up clade and
temporary folders, so they never touch your `local/`. If a layout change is meant to move
things, accept the new positions with `npx vitest run -u` and check the diff.

## How it fits together

```
src/
  main.ts                boot: load the manifest and dataset, build the panel, wire its callbacks
  app/state.ts           app state, the live-poster session, the settings a layout JSON saves
  app/poster.ts          render / restyle / recolor paths, fills, node deletion
  app/datasets.ts        fetch helpers, loading and switching posters
  app/layoutFile.ts      export and load of layout JSON (with reconcile)
  app/localFolder.ts     saving to and listing local/layouts/
  app/decor.ts           adding decor images, cutting them out, and the drop target
  app/history.ts         undo/redo: snapshots of the poster after each edit
  taxonomy/dataset.ts    parse a data file and its manifest entry
  taxonomy/ranks.ts      the loaded rank ladder; every rank question goes through it
  taxonomy/resolver.ts   prune the master tree to the species list; collapse to a depth
  layout/radial.ts       hub-and-cluster radial layout and colouring
  layout/spread.ts       moves the radial layout's labels apart
  layout/down.ts         top-down tree layout and its fill
  layout/fill.ts         Classic fill: keep each node's angle, push it out to the frame
  layout/compact.ts      Compact fill: family blobs that curl into the frame
  layout/perimeter.ts    Perimeter fill: leaves line the frame edge
  layout/drawn.ts        Drawn fill: the hand-tuned poster's rules
  layout/rim.ts          the rim walk Perimeter and Drawn share
  layout/untangle.ts     Drawn's last pass: local search against crossings
  layout/curves.ts       connector shapes measured from a hand-tuned poster
  layout/geometry.ts     boxes, OBB collision, spatial grid, label measurement
  layout/reconcile.ts    fit a saved layout to a changed species list
  render/svg.ts          connectors, nodes, hand-lettered labels, effects, title block
  render/palette.ts      palettes and tint/shade math
  render/cmyk.ts         coated-stock gamut and ink estimates
  render/preflight.ts    print checks against the live SVG
  render/export.ts       layout JSON I/O and the Illustrator-ready SVG export
  render/decor.ts        decor images: load, sanitize, place
  render/cutout.ts       removing a plain background from a bitmap
  print-svg/             print geometry (trim, bleed, marks), copied from a separate library
  interaction/           drag, curve handles, decor editing, crop frame, zoom/pan
  ui/toolbar.ts          File menu, poster picker, stages, undo and redo
  ui/controls.ts         the sidebar: each stage's settings
  ui/dialogs.ts          keyboard and mouse help, and naming a saved layout
  ui/widgets.ts          the form pieces those are built from
  util/                  small shared helpers (math, colour, tree walks)
public/
  fonts/                 self-hosted woff2 fonts and their CSS (OFL, see OFL.txt)
local-folder.mjs         Vite plugin that serves local/ and accepts saved layouts
cutout.mjs               Vite plugin that passes images to BackgroundRemover, when it is running
```

In development (`npm run dev`) the page also accepts
`?dataset=<id>&style=down&autofill=<classic|compact|perimeter|drawn>` to pick the
layout and fill on load, and
exposes `window.__lr` (the layout) and `window.__booted`; none of this is in the
production build.

The taxonomy JSON is produced by the standalone [`../taxonomy-data`](../taxonomy-data)
tool, whose `posters.mjs` writes into `local/`.

`local/posters.json` is the only place the app learns about a poster: its data file,
title-block defaults, opening depth and layout, and any display overrides (ring order,
colour roots, node scale). Entries override whatever the data file declares, so a
look can be retuned without a rebuild. An entry can also open with a crop `frame`,
a `fillAlgorithm` with its `perimeter` or `drawn` options, and `leafScientific` to
label each leaf with both names, "Swifts (Apodidae)". `layoutStyle: "down"` opens it as
a top-down tree. `DatasetEntry` in `src/taxonomy/dataset.ts` lists every field.

The **top-down tree** reuses the hub-and-spoke drawing code. Connectors and labels point
away from a centre, and `layout/down.ts` puts that centre far above the page, so "away"
is straight down. Each rank gets a row and every leaf sits on the bottom one. A group's
label is written across if it fits the group's width and downward if not.

**Perimeter** fill suits a poster whose leaves are many, long and all at one rank.
It walks the leaves round the frame in tree order, one row each, measuring every
row against the last few so they clear at both ends, and spends what is left as
gaps at group boundaries. A parent of one leaf (an order of one family) continues
that leaf's row. Only the remaining inner nodes relax; the rows stay as walked.

**Drawn** fill replays the rules of the hand-tuned PNW poster, measured from its
saved layout, so it starts close to a finished sheet. Whole small branches go inside
and the rest line the rim; every leaf label ends on a grid point; a node sits just
far enough in front of its children to fan them out; siblings leave their parent as
one stem and arrive along their label's baseline. Its curves land on `link.curve`,
exactly where a hand edit goes, so they can be pulled about afterwards. It turns the
snap grid on (12 units, or whatever the slider is set to). It takes a few seconds,
and on a dense poster still leaves a few crossings to fix by hand.

Ranks come from the data. `src/taxonomy/ranks.ts` holds the loaded dataset's
ladder and answers every "is this rank a colour root / a leaf / italicised"
question; no other module compares a rank against a string literal. A saved
layout records the ladder it was built with, so reloading one restores its ranks
even while a different poster is open.

## Tuning the look

Layout constants (ring radii, node sizing, wedge weighting, leaf stagger) live at
the top of `src/layout/radial.ts` in `DEFAULT_CONFIG`. Colors live in
`src/render/palette.ts` — add a palette object to the `PALETTES` array and it
appears in the dropdown automatically.
