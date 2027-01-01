// Entry point: load the first dataset, build the control panel, wire its
// callbacks to the app modules, and draw the first poster.
//
//   app/state.ts       settings, the live session, the saved-settings table
//   app/poster.ts      layout, render and its cheaper in-place variants, fill
//   app/datasets.ts    manifest, loading and switching datasets
//   app/layoutFile.ts  layout JSON export/import
//   app/localFolder.ts saved layouts in the repo's local/ folder
//   app/decor.ts       adding and editing decorative images

import './styles.css';
import { defaultFrame } from './interaction/frame';
import { exportSvg } from './render/export';
import { fontById } from './render/fonts';
import { runPreflight } from './render/preflight';
import { buildControls } from './ui/controls';
import { errorText, initErrorBox, showError } from './ui/errors';
import { canRedo, canUndo, hasLayoutEdits, initHistory, onHistoryChange, redo, undo, type HistoryEvent } from './app/history';
import { addDecorFiles, changeDecor, cutOutDecor, deleteDecor, initDecorDrop, selectDecor } from './app/decor';
import {
  datasetLabels, fetchManifest, initialDatasetId, loadDataset, openingFrame, openTaxonomy, switchDataset,
} from './app/datasets';
import { exportLayoutJson, loadJson } from './app/layoutFile';
import { canSaveLocal, probeLocalFolder, readSavedLayout, refreshSavedLayouts, saveLayoutToLocal } from './app/localFolder';
import {
  fillNow, recolorOnly, recolorSoon, render, restyleOnly, retuneEffects, retuneGrid, retuneTitle,
} from './app/poster';
import { controlValues, DEFAULT_PRINT, layoutConfig, parseAspect, posterCentre, session, state } from './app/state';
import { resizeNodes } from './layout/radial';
import type { DatasetEntry, FillAlgorithm } from './taxonomy/dataset';

/** Ask before a redraw throws away hand edits: undo cannot cross one. */
const mayRedraw = () => !hasLayoutEdits()
  || confirm('Redraw the poster? The labels and connectors you have moved, rotated or resized since it was last saved will go back to where they started, and undo cannot bring them back.');

/** Point the crop frame at a new aspect ratio, making one if there is none. */
function applyAspect(aspect: string): boolean {
  const r = parseAspect(aspect);
  if (!r) return false;
  state.frameAspect = aspect;
  if (state.frame) {
    state.frame.ratioW = r[0]; state.frame.ratioH = r[1];
    state.frame.h = state.frame.w * (r[1] / r[0]);
  } else {
    const c = posterCentre();
    state.frame = defaultFrame(r[0], r[1], c.x * 2, c.y * 2);
  }
  // A frame is just an overlay — re-render in place so drags/fill/loaded
  // positions survive instead of re-laying-out from the species text.
  restyleOnly();
  return true;
}

/** Keep the toolbar and panel in step with what is on screen. */
function posterChanged(ev?: HistoryEvent): void {
  const c = session.controls;
  if (!c) return;
  c.setStatus({
    canUndo: canUndo(),
    canRedo: canRedo(),
    hasPoster: session.lastResult !== null,
    hasTaxonomy: state.master !== null,
    hasFrame: state.frame !== null,
    canSave: session.lastResult !== null && canSaveLocal(),
  });
  const replaced = ev === 'layout' || ev === 'clear';
  if (ev) c.outdateResults({ fill: replaced || ev === 'restore', preflight: replaced });
}

async function boot(): Promise<void> {
  initErrorBox();
  const [manifest] = await Promise.all([fetchManifest(), probeLocalFolder()]);
  state.manifest = manifest.datasets;
  const id = initialDatasetId(manifest);
  const entry: DatasetEntry | undefined = manifest.datasets.find((d) => d.id === id) ?? manifest.datasets[0];
  // No poster is a normal start: a fresh clone has nothing in local/ yet.
  const dataset = entry ? await loadDataset(entry) : null;
  state.frame = openingFrame(entry);

  const panel = document.getElementById('controls')!;
  const toolbar = document.getElementById('toolbar')!;
  session.controls = buildControls(panel, toolbar, {
    ...controlValues(),
    ...datasetLabels(dataset),
    datasets: state.manifest,
    print: DEFAULT_PRINT,
    exportScale: state.exportScale,
  }, {
    onDatasetChange: (nextId) => { void switchDataset(nextId); },
    onRender: (text) => {
      if (!mayRedraw()) return false;
      state.speciesText = text;
      render();
      return true;
    },
    onPaletteChange: (id) => { state.paletteId = id; recolorOnly(); },
    // Color controls all recolor in place (no re-layout) so drags/tilts survive.
    onContrastOrdersChange: (on) => { state.contrastOrders = on; recolorOnly(); },
    onFamilyColorsChange: (on) => { state.familyColors = on; recolorOnly(); },
    onDepthFadeChange: (v) => { state.depthFade = v; recolorSoon(); },
    onCmykSafeChange: (on) => { state.cmykSafe = on; recolorOnly(); },
    // Only text fills move, so a restyle is enough — no relayout, and the resolved
    // node colors are not touched, which is exactly the "don't recolor the artwork"
    // half of the promise.
    onTextInkChange: (mode) => { state.textInk = mode; restyleOnly(); },
    // Each press advances the seed so the contrast solver lands on a different
    // (still reproducible) arrangement instead of re-deriving the same one.
    onRecomputeColors: () => { state.colorSeed += 1; recolorOnly(); },
    // Font is applied purely as a render option; label wrapping/geometry is
    // font-agnostic, so we restyle in place instead of re-laying-out.
    onFontChange: (id) => { state.fontId = id; restyleOnly(); },
    onDepthChange: (rank) => {
      if (!mayRedraw()) return false;
      state.depth = rank;
      render();
      return true;
    },
    onLayoutStyleChange: (style) => {
      if (!mayRedraw()) return false;
      state.layoutStyle = style;
      // A crop frame is placed around one arrangement and means nothing to the other.
      state.frame = openingFrame(state.dataset?.entry);
      render();
      return true;
    },
    onFoldChange: (on) => {
      if (!mayRedraw()) return false;
      state.foldMonotypic = on;
      render();
      return true;
    },
    // Circles are a render option only, so drags and fills survive the toggle.
    onHideCirclesChange: (on) => { state.hideLeafCircles = on; restyleOnly(); },
    // Intermediate circles are sized for the chosen style, so resize them in
    // place (nothing moves) before restyling.
    onIntermediateStyleChange: (on) => {
      state.intermediateTextStyle = on;
      if (session.lastResult) resizeNodes(session.lastResult, { intermediateTextStyle: on }, layoutConfig());
      restyleOnly();
    },
    // Framing/texture effects are pure render options — restyle in place so drags,
    // fill, tilts and loaded positions all survive.
    onTaperChange: (on) => { state.taperBranches = on; restyleOnly(); },
    // The vignette / grain / border sliders retune the live elements in place;
    // only switching an effect on or off rebuilds the poster.
    onVignetteChange: (v) => { state.vignette = v; retuneEffects(); },
    onGrainChange: (v) => { state.grain = v; retuneEffects(); },
    onBorderChange: (on) => { state.border = on; retuneEffects(); },
    onBorderColorChange: (c) => { state.borderColor = c; retuneEffects(); },
    onBorderInsetChange: (v) => { state.borderInset = v; retuneEffects(); },
    onFrameApply: applyAspect,
    onFrameRemove: () => { state.frame = null; restyleOnly(); },
    onGridChange: (v) => { state.gridSize = v; retuneGrid(); },
    onFillAlgorithmChange: (algo: FillAlgorithm) => { state.fillAlgorithm = algo; },
    onNestFamiliesChange: (on) => { state.nestFamilies = on; },
    onFill: (aspect) => {
      if (!parseAspect(aspect)) return false;
      if (aspect !== state.frameAspect) {
        if (state.frame) applyAspect(aspect);
        else state.frameAspect = aspect;   // the fill makes the frame, to suit the layout
      }
      fillNow();
      return true;
    },
    onLoadExample: () => { if (!mayRedraw()) return; state.speciesText = state.presetText; session.controls?.sync({ speciesText: state.presetText }); render(); },
    onTitleChange: (cfg) => { state.titleCfg = cfg; retuneTitle(); },
    onPrintChange: (print) => { state.print = print; },
    // Measures the live SVG against the current print settings, so the report
    // describes the file "Export SVG" would write right now.
    onPreflight: () => {
      const { handles, lastResult } = session;
      if (!handles || !lastResult) return;
      session.controls?.showPreflight(runPreflight({
        svg: handles.svg,
        result: lastResult,
        frame: state.frame,
        print: state.print,
        decor: state.decor,
      }));
    },
    onExport: () => {
      const { handles, lastResult } = session;
      if (!handles || !lastResult) return;
      exportSvg(handles.svg, {
        result: lastResult,
        fontCssPath: fontById(state.fontId).css,
        frame: state.frame,
        scale: state.exportScale,
        print: state.print,
      }).catch((e) => showError(`Could not export the SVG: ${errorText(e)}`));
    },
    onExportScaleChange: (mult) => { state.exportScale = mult; },
    onExportJson: exportLayoutJson,
    onSaveLocal: saveLayoutToLocal,
    onOpenSaved: async (name, reconcile) => {
      const text = await readSavedLayout(name);
      return text !== null && loadJson(text, reconcile);
    },
    onOpenFile: (file, reconcile) => { void openFile(file, reconcile); },
    onUndo: undo,
    onRedo: redo,
    onDecorAdd: (files) => { void addDecorFiles(files); },
    onDecorChange: changeDecor,
    onDecorDelete: deleteDecor,
    onDecorCutOut: (id) => { void cutOutDecor(id); },
    onDecorSelect: selectDecor,
  });

  // The poster's shortcuts share keys with panel and toolbar controls (arrows change a
  // select), and an SVG doesn't take focus when clicked, so let go of theirs explicitly.
  document.getElementById('stage')!.addEventListener('pointerdown', () => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && (panel.contains(el) || toolbar.contains(el))) el.blur();
  }, { capture: true });

  initDecorDrop();
  onHistoryChange(posterChanged);
  initHistory();
  posterChanged();

  // Wait for the webfont so first layout measures/render correctly.
  try { await document.fonts.ready; } catch { /* ignore */ }
  if (dataset) render();
  else showNoPoster();
  void refreshSavedLayouts();

  if (import.meta.env.DEV) autofillFromUrl();
}

/** Open a JSON file from disk: a taxonomy becomes a poster, a layout is restored. */
async function openFile(file: File, reconcile: boolean): Promise<void> {
  const text = await file.text();
  let raw: unknown;
  try { raw = JSON.parse(text); } catch {
    showError(`“${file.name}” is not a JSON file.`);
    return;
  }
  if (!await openTaxonomy(raw, file.name)) await loadJson(text, reconcile);
}

/** The first-run screen: how to get a poster. There is nothing to set yet, so the
 *  sidebar and stages stay hidden until one opens. */
function showNoPoster(): void {
  document.getElementById('app')!.classList.add('no-poster');
  document.getElementById('stage')!.innerHTML = `<div class="first-run">
    <h2>No posters yet</h2>
    <p>Posters are kept in this repo's <code>local/</code> folder. Add one from a terminal, then reload:</p>
    <pre>cd taxonomy-data
node posters.mjs add whales --label "Whales" --source gbif --taxon Cetacea</pre>
    <p>Or, in Claude Code, ask for one: <em>/add-poster dragonflies of Washington</em>.</p>
    <p>Or open a taxonomy or saved layout file from disk:</p>
    <button type="button" class="btn primary">Open file…</button>
  </div>`;
  document.querySelector('.first-run button')!.addEventListener('click', () => session.controls?.openFile());
}

/** Dev only: fill on load from the URL (?autofill=compact&depth=genus), for
 *  screenshots and the layout regression harness; ?style=down picks the top-down tree. */
function autofillFromUrl(): void {
  const q = new URLSearchParams(location.search);
  if (q.get('style') === 'down' && state.dataset) {
    state.layoutStyle = 'down';
    state.frame = null;
    session.controls?.sync({ layoutStyle: 'down' });
    render();
  }
  const af = q.get('autofill');
  if (af !== 'compact' && af !== 'classic' && af !== 'perimeter' && af !== 'drawn') return;
  const depth = q.get('depth');
  if (depth) { state.depth = depth; session.controls?.sync({ depth }); }
  state.fillAlgorithm = af;
  session.controls?.sync({ fillAlgorithm: af });
  render();
  fillNow();
}

const booted = boot().catch((e) => {
  showError(`The app could not start: ${errorText(e)}`);
});
if (import.meta.env.DEV) (window as unknown as { __booted: Promise<void> }).__booted = booted;
