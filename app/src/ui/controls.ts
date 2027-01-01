// The sidebar: every poster setting, in four stages. The toolbar (toolbar.ts) picks
// which stage shows. Species holds what redraws the poster from the list; Arrange,
// Style and Print keep every hand edit.

import type { LayoutStyle, Rank, TitleConfig } from '../types';
import type { PrintOptions } from '../print-svg';
import {
  CUSTOM_PRINT_SIZE_ID, NO_PRINT_SIZE_ID, PRINT_SIZES, orientedSizeIn, outerMarginIn,
  printSizeOf as resolvePrintSize,
} from '../print-svg';
import type { Severity } from '../render/cmyk';
import type { PreflightReport } from '../render/preflight';
import type { DecorImage } from '../render/decor';
import { PALETTES, type TextInk } from '../render/palette';
import { FONTS } from '../render/fonts';
import { GRID_MIN } from '../interaction/frame';
import { depthRanks, ladder, pluralLabel, rankLabel } from '../taxonomy/ranks';
import type { DatasetEntry, FillAlgorithm } from '../taxonomy/dataset';
import { escapeHtml } from './html';
import { buildToolbar, panelId, STAGES, type StageId, type ToolbarCallbacks } from './toolbar';
import {
  button, checkboxInput, colorInput, group, labelledGroup, selectInput, setOptions, sliderInput, statusBox, textInput,
} from './widgets';

export interface PrintConfig {
  sizeId: string;
  orientation: 'portrait' | 'landscape';
  bleedIn: number;
  cropMarks: boolean;
  fit: 'contain' | 'cover';
  safeMarginIn: number;
  /** Trim size used when `sizeId` is `custom`. */
  customIn: [number, number];
}

/** Every value the panel shows that the app can also set from outside — on
 *  boot, after a layout JSON loads, after a dataset switch. */
export interface ControlValues {
  datasetId: string;
  speciesText: string;
  paletteId: string;
  contrastOrders: boolean;
  familyColors: boolean;
  depthFade: number;
  cmykSafe: boolean;
  textInk: TextInk;
  fontId: string;
  depth: Rank;
  foldMonotypic: boolean;
  hideLeafCircles: boolean;
  intermediateTextStyle: boolean;
  taperBranches: boolean;
  vignette: number;
  grain: number;
  border: boolean;
  borderColor: string;
  borderInset: number;
  frameAspect: string;
  gridSize: number;
  layoutStyle: LayoutStyle;
  fillAlgorithm: FillAlgorithm;
  nestFamilies: boolean;
  title: TitleConfig;
}

export interface ControlState extends ControlValues {
  /** Every poster in local/, for the dataset picker. */
  datasets: DatasetEntry[];
  /** Text for the "Load …" button, e.g. "PNW example". */
  exampleLabel: string;
  /** Attribution line shown under the species list. */
  sourceLabel: string;
  print: PrintConfig;
  exportScale: number;
}

/** What the poster on screen allows; the panel and toolbar follow it. */
export interface PosterStatus {
  canUndo: boolean;
  canRedo: boolean;
  hasPoster: boolean;
  /** There is a taxonomy behind the poster, so it can be redrawn from a list. */
  hasTaxonomy: boolean;
  hasFrame: boolean;
  canSave: boolean;
}

/** The ones returning a boolean say false when nothing was done, so the panel can
 *  put the control back or explain. */
export interface ControlCallbacks extends ToolbarCallbacks {
  onRender: (speciesText: string) => boolean;
  onPaletteChange: (id: string) => void;
  onContrastOrdersChange: (on: boolean) => void;
  onFamilyColorsChange: (on: boolean) => void;
  onDepthFadeChange: (value: number) => void;
  onCmykSafeChange: (on: boolean) => void;
  onTextInkChange: (mode: TextInk) => void;
  onRecomputeColors: () => void;
  onFontChange: (id: string) => void;
  onDepthChange: (rank: Rank) => boolean;
  onLayoutStyleChange: (style: LayoutStyle) => boolean;
  onFoldChange: (on: boolean) => boolean;
  onHideCirclesChange: (on: boolean) => void;
  onIntermediateStyleChange: (on: boolean) => void;
  onTaperChange: (on: boolean) => void;
  onVignetteChange: (value: number) => void;
  onGrainChange: (value: number) => void;
  onBorderChange: (on: boolean) => void;
  onBorderColorChange: (color: string) => void;
  onBorderInsetChange: (value: number) => void;
  onFrameApply: (aspect: string) => boolean;
  onFrameRemove: () => void;
  onGridChange: (value: number) => void;
  onFillAlgorithmChange: (algo: FillAlgorithm) => void;
  onNestFamiliesChange: (on: boolean) => void;
  /** Fill the frame at this aspect ratio; false when it can't be read. */
  onFill: (aspect: string) => boolean;
  onLoadExample: () => void;
  onTitleChange: (cfg: TitleConfig) => void;
  onPrintChange: (print: PrintOptions | null) => void;
  onPreflight: () => void;
  onExportScaleChange: (multiplier: number) => void;
  /** Files picked with "Add image…" (drag-and-drop onto the poster is wired up
   *  separately, in app/decor.ts, so it can place the image under the cursor). */
  onDecorAdd: (files: FileList) => void;
  /** One image edited from the panel — opacity, or its back/front layer. */
  onDecorChange: (id: string, patch: Partial<DecorImage>) => void;
  onDecorDelete: (id: string) => void;
  /** Remove a bitmap's background. */
  onDecorCutOut: (id: string) => void;
  /** Select an image on the canvas (null clears). */
  onDecorSelect: (id: string | null) => void;
}

export interface FillOutcome {
  ok: boolean;
  placed: number;
  overlaps: number;
  iterations: number;
}

export type Controls = ReturnType<typeof buildControls>;

const LAYOUT_STYLES: [LayoutStyle, string][] = [
  ['radial', 'Hub and spoke'], ['down', 'Top-down tree'],
];

const FILL_ALGORITHMS: [FillAlgorithm, string][] = [
  ['compact', 'Compact (family blobs)'],
  ['classic', 'Classic (radial)'],
  ['perimeter', 'Perimeter (leaves line the edge)'],
  ['drawn', 'Drawn (small families nested inside)'],
];

const TITLE_CORNERS: [TitleConfig['corner'], string][] = [
  ['bottom-left', 'Bottom-left'], ['bottom-center', 'Bottom-center'], ['bottom-right', 'Bottom-right'],
  ['top-left', 'Top-left'], ['top-center', 'Top-center'], ['top-right', 'Top-right'],
];

const TITLE_BOX_OPTIONS: [TitleConfig['box'], string][] = [
  ['none', 'None'], ['outline', 'Outline'], ['panel', 'Panel (paper fill)'],
];

/** Plural label for the ladder's leaf rank, e.g. "Species", "Families". */
function leafNoun(): string {
  return pluralLabel(rankLabel(ladder().leaf));
}

const gridLabel = (v: number) => (v < GRID_MIN ? 'off' : `${v}px`);
const pct = (v: number) => (v < 0.005 ? 'off' : `${Math.round(v * 100)}%`);

/** Show or hide the settings that only matter while another one is on. */
const showIf = (on: boolean, ...els: HTMLElement[]) => { for (const el of els) el.hidden = !on; };

export function buildControls(mount: HTMLElement, bar: HTMLElement, state: ControlState, cb: ControlCallbacks) {
  mount.innerHTML = '';

  const panels = {} as Record<StageId, HTMLDivElement>;
  for (const [id] of STAGES) {
    const p = document.createElement('div');
    p.id = panelId(id);
    p.className = 'stage-panel';
    p.setAttribute('role', 'tabpanel');
    p.setAttribute('aria-labelledby', `tab-${id}`);
    mount.appendChild(p);
    panels[id] = p;
  }
  /** Each stage keeps its own scroll position. */
  const scrolled = new Map<StageId, number>();
  let current: StageId | null = null;
  const toolbar = buildToolbar(bar, state, cb, (stage) => {
    if (current) scrolled.set(current, mount.scrollTop);
    current = stage;
    for (const [id] of STAGES) panels[id].hidden = id !== stage;
    mount.scrollTop = scrolled.get(stage) ?? 0;
  });
  const { species: speciesPanel, arrange: arrangePanel, style: stylePanel, print: printPanel } = panels;

  // species input. The label names what actually goes in the box — the LEAF rank
  // — which is not always what the title block counts: the world-mammals poster
  // lists families but reports the species they contain.
  const inputGroup = labelledGroup(speciesPanel, `${leafNoun()} (one scientific name per line)`, 'species');
  const speciesLabel = inputGroup.querySelector('label')!;
  const textarea = document.createElement('textarea');
  textarea.id = 'species';
  textarea.spellcheck = false;
  textarea.value = state.speciesText;
  inputGroup.appendChild(textarea);

  const btnRow = document.createElement('div');
  btnRow.className = 'btn-row';
  const renderBtn = button('Render', 'primary', () => cb.onRender(textarea.value));
  const exampleBtn = button(`Load ${state.exampleLabel}`, 'ghost', () => cb.onLoadExample());
  btnRow.append(renderBtn, exampleBtn);
  inputGroup.appendChild(btnRow);

  // What the list resolved to, straight under it.
  const warn = statusBox('warnings', inputGroup);

  // detail
  const detailGroup = labelledGroup(speciesPanel, 'Show detail down to', 'depth');
  const depthSel = selectInput([], state.depth, detailGroup, { id: 'depth' });
  /** Repopulate the depth dropdown from the current ladder. */
  const fillDepthOptions = (selected: Rank) => {
    setOptions(depthSel, depthRanks().map((r) => [r.id, r.label]), selected);
    depth = selected;
  };
  let depth = state.depth;
  fillDepthOptions(state.depth);
  depthSel.addEventListener('change', () => {
    if (cb.onDepthChange(depthSel.value as Rank)) depth = depthSel.value as Rank;
    else depthSel.value = depth;
  });
  const foldToggle = checkboxInput('Fold single-species genera', state.foldMonotypic, (on) => {
    if (!cb.onFoldChange(on)) foldToggle.checked = !on;
  }, detailGroup);

  const credit = document.createElement('div');
  credit.className = 'credit';
  const setCredit = (source: string) => { credit.textContent = `Data: ${source}`; };
  setCredit(state.sourceLabel);
  speciesPanel.appendChild(credit);

  // palette
  const palGroup = labelledGroup(stylePanel, 'Palette', 'palette');
  const palSel = selectInput(PALETTES.map((p) => [p.id, p.label]), state.paletteId, palGroup, { id: 'palette' });
  palSel.addEventListener('change', () => cb.onPaletteChange(palSel.value));

  // color detail — neighbor-aware coloring (recolors in place, no re-layout)
  const colorGroup = group(stylePanel, 'Color');
  const contrastToggle = checkboxInput('Contrast order colors', state.contrastOrders, cb.onContrastOrdersChange, colorGroup);
  const familyToggle = checkboxInput('Distinct family colors', state.familyColors, cb.onFamilyColorsChange, colorGroup);
  const fade = sliderInput('Depth fade', state.depthFade, 0, 1, 0.05, pct, cb.onDepthFadeChange, colorGroup);
  const recomputeBtn = button('Recompute colors', 'ghost wide', () => cb.onRecomputeColors());
  colorGroup.appendChild(recomputeBtn);

  // font
  const fontGroup = labelledGroup(stylePanel, 'Font', 'font');
  const fontSel = selectInput(FONTS.map((f) => [f.id, f.label]), state.fontId, fontGroup, { id: 'font' });
  fontSel.addEventListener('change', () => cb.onFontChange(fontSel.value));

  // how labels and branches are drawn
  const labelGroup = group(stylePanel, 'Labels and branches');
  const hideCirclesToggle = checkboxInput('Hide leaf circles (labels only)', state.hideLeafCircles, cb.onHideCirclesChange, labelGroup);
  const intermediateToggle = checkboxInput('Intermediates as wrapped text (no circle)', state.intermediateTextStyle, cb.onIntermediateStyleChange, labelGroup);
  const taperToggle = checkboxInput('Taper branches by species count', state.taperBranches, cb.onTaperChange, labelGroup);

  // texture and border
  const effectGroup = group(stylePanel, 'Texture and border');
  const vignette = sliderInput('Vignette', state.vignette, 0, 1, 0.05, pct, cb.onVignetteChange, effectGroup);
  const grain = sliderInput('Paper grain', state.grain, 0, 1, 0.05, pct, cb.onGrainChange, effectGroup);
  const borderToggle = checkboxInput('Inset border', state.border, (on) => { syncBorder(); cb.onBorderChange(on); }, effectGroup);
  const borderColor = colorInput('Border color', state.borderColor, cb.onBorderColorChange, effectGroup);
  const borderInset = sliderInput('Border inset', state.borderInset, 0, 12, 0.5, (v) => `${v}×`, cb.onBorderInsetChange, effectGroup);
  const syncBorder = () => showIf(borderToggle.checked, borderColor.parentElement!, borderInset.input.parentElement!);
  syncBorder();

  // title / attribution block
  const titleGroup = group(stylePanel, 'Title block');
  const emitTitle = () => { syncTitle(); cb.onTitleChange(currentTitle()); };
  const titleShow = checkboxInput('Show title block', state.title.show, emitTitle, titleGroup);
  const titleInput = textInput('Title', state.title.title, titleGroup);
  const subInput = textInput('Subtitle', state.title.subtitle, titleGroup);
  const regionInput = textInput('Region', state.title.region, titleGroup);
  const sourceInput = textInput('Source / credit', state.title.source, titleGroup);
  const cornerSel = selectInput(TITLE_CORNERS, state.title.corner, titleGroup, { label: 'Corner' });
  const boxSel = selectInput(TITLE_BOX_OPTIONS, state.title.box, titleGroup, { label: 'Box' });
  const titleHint = document.createElement('div');
  titleHint.className = 'hint';
  titleHint.textContent = 'The block appears once it has a title.';
  titleGroup.insertBefore(titleHint, titleInput.parentElement!.nextSibling);
  const syncTitle = () => {
    showIf(titleShow.checked, ...[titleInput, subInput, regionInput, sourceInput, cornerSel, boxSel].map((el) => el.parentElement!));
    showIf(titleShow.checked && !titleInput.value.trim(), titleHint);
  };
  syncTitle();
  const currentTitle = (): TitleConfig => ({
    show: titleShow.checked,
    title: titleInput.value,
    subtitle: subInput.value,
    region: regionInput.value,
    source: sourceInput.value,
    corner: cornerSel.value as TitleConfig['corner'],
    box: boxSel.value as TitleConfig['box'],
  });
  for (const inp of [titleInput, subInput, regionInput, sourceInput]) inp.addEventListener('input', emitTitle);
  for (const sel of [cornerSel, boxSel]) sel.addEventListener('change', emitTitle);

  // print size / bleed / fit / safe area (all applied on SVG export)
  const printGroup = group(printPanel, 'Sheet');
  const sizeSel = selectInput(PRINT_SIZES.map((s) => [s.id, s.label]), state.print.sizeId, printGroup, { label: 'Print size' });
  const orientSel = selectInput([['portrait', 'Portrait'], ['landscape', 'Landscape']], state.print.orientation, printGroup, { label: 'Orientation' });

  // Custom trim, shown only while the Custom preset is picked.
  const customRow = document.createElement('div');
  customRow.className = 'btn-row';
  const customW = document.createElement('input');
  const customH = document.createElement('input');
  for (const [el, v, ph] of [[customW, state.print.customIn[0], 'width in'], [customH, state.print.customIn[1], 'height in']] as const) {
    el.type = 'text'; el.className = 'text-input'; el.inputMode = 'decimal';
    el.value = String(v); el.placeholder = ph; el.setAttribute('aria-label', `Custom ${ph}`);
  }
  const times = document.createElement('span');
  times.textContent = '×';
  times.style.alignSelf = 'center';
  customRow.append(customW, times, customH);
  printGroup.appendChild(customRow);
  const bleedInput = textInput('Bleed (inches)', String(state.print.bleedIn), printGroup);
  bleedInput.inputMode = 'decimal';
  const safeInput = textInput('Safe margin (inches)', String(state.print.safeMarginIn), printGroup);
  safeInput.inputMode = 'decimal';
  // Contain keeps the whole poster and letterboxes; Cover fills the sheet and
  // lets the overhang trim away — the only fit where artwork truly bleeds.
  const fitSel = selectInput(
    [['contain', 'Fit inside trim (letterbox)'], ['cover', 'Fill trim + bleed (crop overhang)']],
    state.print.fit, printGroup, { label: 'Fit to trim' },
  );
  const cropCb = checkboxInput('Crop marks', state.print.cropMarks, () => emitPrint(), printGroup);

  const readSize = (): [number, number] | null => resolvePrintSize(sizeSel.value, [
    Math.max(1, parseFloat(customW.value) || 0),
    Math.max(1, parseFloat(customH.value) || 0),
  ]);
  const currentPrint = (): PrintOptions | null => {
    const sizeIn = readSize();
    if (!sizeIn) return null;
    return {
      sizeIn,
      orientation: orientSel.value as 'portrait' | 'landscape',
      bleedIn: Math.max(0, parseFloat(bleedInput.value) || 0),
      cropMarks: cropCb.checked,
      fit: fitSel.value as 'contain' | 'cover',
      safeMarginIn: Math.max(0, parseFloat(safeInput.value) || 0),
    };
  };
  const syncPrint = () => {
    const sized = sizeSel.value !== NO_PRINT_SIZE_ID;
    showIf(sized, ...[orientSel, bleedInput, safeInput, fitSel, cropCb].map((el) => el.parentElement!));
    showIf(sizeSel.value === CUSTOM_PRINT_SIZE_ID, customRow);
    showIf(!sized, scaleInput.parentElement!);
    matchBtn.disabled = !sized;
    showIf(!sized, matchHint);
  };
  const emitPrint = () => { syncPrint(); updateTrimNote(); cb.onPrintChange(currentPrint()); };
  for (const el of [sizeSel, orientSel, fitSel]) el.addEventListener('change', emitPrint);
  for (const el of [bleedInput, safeInput, customW, customH]) el.addEventListener('input', emitPrint);

  // Live readout of what the exported document will physically be.
  const trimNote = document.createElement('div');
  trimNote.className = 'trim-note';
  trimNote.setAttribute('aria-live', 'polite');
  printGroup.appendChild(trimNote);
  function updateTrimNote() {
    const p = currentPrint();
    if (!p) {
      trimNote.textContent = 'Sized for screens. Pick a print size to set a trim, bleed and crop marks.';
      return;
    }
    const [tw, th] = orientedSizeIn(p.sizeIn, p.orientation);
    // The bleed, plus a slug for the crop marks to run into when they are on.
    const outer = outerMarginIn(p);
    trimNote.textContent =
      `Trim ${inches(tw)} × ${inches(th)} in · document ${inches(tw + 2 * outer)} × ${inches(th + 2 * outer)} in`
      + `${p.cropMarks ? ' (incl. crop-mark slug)' : ''} · ratio ${(tw / th).toFixed(3)}`;
  }
  updateTrimNote();

  // press color
  const pressGroup = group(printPanel, 'Press color');
  // Pulls every node/link color inside the coated-CMYK gamut as it is resolved,
  // so what's on screen is what a four-color press can actually hit.
  const cmykToggle = checkboxInput('Keep colors CMYK-printable', state.cmykSafe, cb.onCmykSafeChange, pressGroup);
  // Re-inks the near-black type onto the black plate alone, so small scientific
  // names can't fringe when a four-color press drifts. Artwork colors are left
  // exactly as they are; only the neutral labels move.
  const blackTextToggle = checkboxInput(
    'Text in black only (100% K)', state.textInk === 'black',
    (on) => cb.onTextInkChange(on ? 'black' : 'palette'), pressGroup,
  );
  blackTextToggle.closest('label')?.setAttribute(
    'title',
    'Prints every neutral label with black ink alone, so a misregistered press cannot fringe the small scientific names. '
    + 'Colored order and superfamily labels keep their hues, and no artwork color changes. '
    + 'The two ink tones collapse into one solid black — a lighter grey would be a screen of the same plate, which is worse at 5 pt.',
  );
  // preflight, then export
  const checkGroup = group(printPanel, 'Check and export');
  // Grows the exported pixel size (crop × N). A print size sets it in inches instead.
  const scaleInput = textInput('Export scale (×)', String(state.exportScale), checkGroup);
  scaleInput.inputMode = 'decimal';
  scaleInput.addEventListener('input', () => {
    const v = parseFloat(scaleInput.value);
    if (v > 0) cb.onExportScaleChange(v);
  });
  const exportBtn = button('Export SVG', 'primary wide', () => cb.onExport());
  const preflightBtn = button('Preflight for print', 'ghost wide', () => cb.onPreflight());
  const preflightStale = document.createElement('div');
  preflightStale.className = 'preflight-stale';
  preflightStale.textContent = 'The poster or its settings have changed since this check.';
  preflightStale.hidden = true;
  checkGroup.append(preflightBtn, exportBtn, preflightStale);
  const preflightBox = statusBox('preflight', checkGroup);
  const markPreflightStale = () => { preflightStale.hidden = !preflightBox.childElementCount; };
  mount.addEventListener('input', markPreflightStale);
  mount.addEventListener('change', markPreflightStale);
  recomputeBtn.addEventListener('click', markPreflightStale);
  // layout style. The fill algorithms arrange a hub, so the top-down tree has no
  // choice of one.
  const styleGroup = labelledGroup(arrangePanel, 'Layout style', 'layout-style');
  const styleSel = selectInput(LAYOUT_STYLES, state.layoutStyle, styleGroup, { id: 'layout-style' });
  let layoutStyle = state.layoutStyle;
  const syncStyle = () => { layoutStyle = styleSel.value as LayoutStyle; algoSel.disabled = layoutStyle === 'down'; syncNest(); };
  styleSel.addEventListener('change', () => {
    if (!cb.onLayoutStyleChange(styleSel.value as LayoutStyle)) styleSel.value = layoutStyle;
    syncStyle();
  });

  // crop frame
  const frameGroup = labelledGroup(arrangePanel, 'Crop frame (aspect ratio)', 'aspect');
  const aspectRow = document.createElement('div');
  aspectRow.className = 'btn-row';
  const aspectInput = document.createElement('input');
  aspectInput.type = 'text';
  aspectInput.id = 'aspect';
  aspectInput.className = 'text-input';
  aspectInput.value = state.frameAspect;
  aspectInput.placeholder = 'e.g. 3:2';
  aspectRow.appendChild(aspectInput);
  const aspectError = document.createElement('div');
  aspectError.id = 'aspect-error';
  aspectError.className = 'field-error';
  aspectError.setAttribute('role', 'alert');
  aspectInput.setAttribute('aria-describedby', aspectError.id);
  const checkAspect = (ok: boolean) => {
    aspectError.textContent = ok ? '' : 'Use two numbers, such as 3:2 or 18:24.';
    aspectInput.setAttribute('aria-invalid', String(!ok));
  };
  const applyAspect = () => checkAspect(cb.onFrameApply(aspectInput.value));
  aspectInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') applyAspect(); });
  aspectRow.appendChild(button('Apply', 'ghost', applyAspect));
  frameGroup.append(aspectRow, aspectError);
  // Reshape the crop frame to the trim aspect, so Contain stops letterboxing.
  const matchBtn = button('Match crop frame to print size', 'ghost wide', () => {
    const sizeIn = readSize();
    if (!sizeIn) return;
    let [tw, th] = sizeIn;
    if (orientSel.value === 'landscape' && th > tw) [tw, th] = [th, tw];
    if (orientSel.value === 'portrait' && tw > th) [tw, th] = [th, tw];
    const aspect = `${tw}:${th}`;
    aspectInput.value = aspect;
    applyAspect();
  });
  const matchHint = document.createElement('div');
  matchHint.className = 'hint';
  matchHint.textContent = 'To match the frame to paper, pick a print size under Print.';
  frameGroup.append(matchBtn, matchHint);
  const removeBtn = button('Remove frame', 'ghost wide', () => cb.onFrameRemove());
  frameGroup.appendChild(removeBtn);

  const fillGroup = group(arrangePanel, 'Fill');
  // snap grid — below GRID_MIN px it's off; otherwise cells of that many pixels.
  const grid = sliderInput('Snap grid', state.gridSize, 0, 100, 1, gridLabel, cb.onGridChange, fillGroup);

  // fill algorithm
  const algoSel = selectInput(FILL_ALGORITHMS, state.fillAlgorithm, fillGroup, { id: 'fill-algo', label: 'Fill algorithm' });
  algoSel.addEventListener('change', () => { syncNest(); cb.onFillAlgorithmChange(algoSel.value as FillAlgorithm); });
  const nestToggle = checkboxInput('Nest small families in open space', state.nestFamilies, cb.onNestFamiliesChange, fillGroup);
  /** Only Drawn nests. */
  const syncNest = () => { nestToggle.disabled = algoSel.disabled || algoSel.value !== 'drawn'; };
  syncStyle();

  const fillBtn = button('Fill frame', 'primary wide', () => checkAspect(cb.onFill(aspectInput.value)));
  fillGroup.appendChild(fillBtn);
  const fillStatus = statusBox('fill-status', fillGroup);

  // decorative images — free-floating silhouettes, detached from the taxonomy
  const decorGroup = group(arrangePanel, 'Decor images');
  const decorInput = document.createElement('input');
  decorInput.type = 'file';
  decorInput.multiple = true;
  decorInput.accept = '.svg,.png,.jpg,.jpeg,.webp,image/svg+xml,image/png,image/jpeg,image/webp';
  decorInput.style.display = 'none';
  decorInput.addEventListener('change', () => {
    if (decorInput.files?.length) cb.onDecorAdd(decorInput.files);
    decorInput.value = '';   // allow re-picking the same file
  });
  const addDecorBtn = button('Add image…', 'ghost wide', () => decorInput.click());
  decorGroup.append(addDecorBtn, decorInput);
  const decorHint = document.createElement('div');
  decorHint.className = 'hint';
  decorHint.textContent = 'Or drop files on the poster. Drag to move, corners resize, the knob rotates; the keys are under Keyboard and mouse.';
  decorGroup.appendChild(decorHint);
  const decorList = document.createElement('div');
  decorList.className = 'decor-list';
  decorGroup.appendChild(decorList);

  /** Rebuild the image list. Called after every add, delete, canvas selection or
   *  on-canvas edit, so the panel and the poster never disagree. Not called for an
   *  opacity change from the row's own slider: rebuilding would destroy the slider
   *  mid-drag. */
  const renderDecorList = (images: DecorImage[], selectedId: string | null) => {
    decorList.innerHTML = '';
    for (const d of images) {
      const row = document.createElement('div');
      row.className = `decor-row${d.id === selectedId ? ' selected' : ''}`;

      const name = document.createElement('button');
      name.type = 'button';
      name.className = 'decor-name';
      name.textContent = d.name;
      name.title = `${d.name} — ${d.kind === 'vector' ? 'vector' : `${d.natural?.w ?? '?'} × ${d.natural?.h ?? '?'} px`}`;
      name.setAttribute('aria-pressed', String(d.id === selectedId));
      name.addEventListener('click', () => cb.onDecorSelect(d.id === selectedId ? null : d.id));

      const layerBtn = button(d.front ? 'Front' : 'Back', '', () => cb.onDecorChange(d.id, { front: !d.front }));
      layerBtn.className = 'decor-mini';
      layerBtn.title = d.front ? 'Drawn over the poster — click to send behind' : 'Drawn behind the poster — click to bring forward';

      const opacity = document.createElement('input');
      opacity.type = 'range';
      opacity.min = '0.05'; opacity.max = '1'; opacity.step = '0.05';
      opacity.value = String(d.opacity);
      opacity.className = 'decor-opacity';
      opacity.title = 'Opacity';
      opacity.setAttribute('aria-label', `Opacity of ${d.name}`);
      opacity.addEventListener('input', () => cb.onDecorChange(d.id, { opacity: parseFloat(opacity.value) }));

      const del = button('×', '', () => cb.onDecorDelete(d.id));
      del.className = 'decor-mini danger';
      del.title = 'Remove this image';
      del.setAttribute('aria-label', `Remove ${d.name}`);

      row.append(name);
      if (d.kind === 'raster') {
        const cut = button('Cut out', '', () => cb.onDecorCutOut(d.id));
        cut.className = 'decor-mini';
        cut.title = 'Remove the background and crop to the subject';
        cut.setAttribute('aria-label', `Cut out ${d.name}`);
        row.append(cut);
      }
      row.append(layerBtn, opacity, del);
      decorList.appendChild(row);
    }
  };

  syncPrint();
  toolbar.showStage('species');

  /** One setter per value the app can push into the panel. */
  const setters: { [K in keyof ControlValues]: (v: ControlValues[K]) => void } = {
    datasetId: (id) => toolbar.selectDataset(id),
    speciesText: (text) => { textarea.value = text; },
    paletteId: (id) => { palSel.value = id; },
    contrastOrders: (on) => { contrastToggle.checked = on; },
    familyColors: (on) => { familyToggle.checked = on; },
    depthFade: (v) => fade.set(v),
    cmykSafe: (on) => { cmykToggle.checked = on; },
    textInk: (mode) => { blackTextToggle.checked = mode === 'black'; },
    fontId: (id) => { fontSel.value = id; },
    depth: (rank) => { depthSel.value = rank; depth = rank; },
    foldMonotypic: (on) => { foldToggle.checked = on; },
    hideLeafCircles: (on) => { hideCirclesToggle.checked = on; },
    intermediateTextStyle: (on) => { intermediateToggle.checked = on; },
    taperBranches: (on) => { taperToggle.checked = on; },
    vignette: (v) => vignette.set(v),
    grain: (v) => grain.set(v),
    border: (on) => { borderToggle.checked = on; syncBorder(); },
    borderColor: (c) => { borderColor.value = c; },
    borderInset: (v) => borderInset.set(v),
    frameAspect: (aspect) => { aspectInput.value = aspect; checkAspect(true); },
    gridSize: (v) => grid.set(v),
    layoutStyle: (style) => { styleSel.value = style; syncStyle(); },
    fillAlgorithm: (algo) => { algoSel.value = algo; syncNest(); },
    nestFamilies: (on) => { nestToggle.checked = on; },
    title: (t) => {
      titleShow.checked = t.show;
      titleInput.value = t.title;
      subInput.value = t.subtitle;
      regionInput.value = t.region;
      sourceInput.value = t.source;
      cornerSel.value = t.corner;
      boxSel.value = t.box;
      syncTitle();
    },
  };

  return {
    /** Show these values without firing any callback. */
    sync(values: Partial<ControlValues>) {
      for (const key of Object.keys(values) as (keyof ControlValues)[]) {
        const v = values[key];
        if (v !== undefined) (setters[key] as (x: typeof v) => void)(v);
      }
    },
    /** Re-label everything that names the dataset, after a poster switch, and
     *  rebuild the depth options from the new ladder. */
    setDatasetLabels(d: { exampleLabel: string; sourceLabel: string; depth: Rank }) {
      speciesLabel.textContent = `${leafNoun()} (one scientific name per line)`;
      exampleBtn.textContent = `Load ${d.exampleLabel}`;
      setCredit(d.sourceLabel);
      fillDepthOptions(d.depth);
    },
    setDatasets: toolbar.setDatasets,
    setSavedLayouts: toolbar.setSavedLayouts,
    openFile: toolbar.openFile,
    /** Enable what the poster on screen allows. */
    setStatus(s: PosterStatus) {
      toolbar.setStatus(s);
      for (const el of [textarea, renderBtn, exampleBtn, depthSel, foldToggle, styleSel]) el.disabled = !s.hasTaxonomy;
      for (const el of [fillBtn, preflightBtn, exportBtn]) el.disabled = !s.hasPoster;
      removeBtn.disabled = !s.hasFrame;
    },
    /** Results describe the poster they were measured on. A new poster drops them;
     *  an edit leaves preflight's list to work through, marked as out of date. */
    outdateResults(gone: { fill: boolean; preflight: boolean }) {
      if (gone.fill) fillStatus.replaceChildren();
      if (gone.preflight) preflightBox.replaceChildren();
      markPreflightStale();
    },
    setDecorList: renderDecorList,
    showWarnings: (matched: number, unmatched: string[], noun = 'species') => {
      showWarnings(warn, matched, unmatched, noun);
      toolbar.setUnresolved(unmatched.length);
    },
    showFillStatus: (outcome: FillOutcome) => showFillStatus(fillStatus, outcome),
    showPreflight: (report: PreflightReport) => { showPreflight(preflightBox, report); preflightStale.hidden = true; },
  };
}

const SEVERITY_LABEL: Record<Severity, string> = { error: 'Error', warning: 'Check', note: 'Note' };

/** Inches at press precision — three decimals, no trailing zeros, so a 0.125 in
 *  bleed reads as 0.125 and a 24 in trim still reads as 24. */
function inches(v: number): string {
  return (Math.round(v * 1000) / 1000).toString();
}

/** Render a preflight report into the print panel. Findings are grouped by
 *  severity so a wall of harmless notes never buries a real error. */
function showPreflight(box: HTMLElement, report: PreflightReport) {
  const p = report.physical;
  const r = inches;
  const summary = p
    ? `<div class="pf-physical">
         <b>${r(p.trimWIn)} × ${r(p.trimHIn)} in</b> trim · ${r(p.bleedIn)} in bleed ·
         document ${r(p.docWIn)} × ${r(p.docHIn)} in · ${p.fit === 'cover' ? 'fills the sheet' : 'fits inside trim'}<br>
         smallest text ${p.minTextPt.toFixed(1)} pt · thinnest line ${p.minStrokePt.toFixed(2)} pt
       </div>`
    : '';

  const headline = report.errors
    ? `<div class="pf-head err">${report.errors} problem${report.errors === 1 ? '' : 's'} to fix${report.warnings ? `, ${report.warnings} to check` : ''}</div>`
    : report.warnings
      ? `<div class="pf-head warn">Nothing broken — ${report.warnings} thing${report.warnings === 1 ? '' : 's'} worth a look</div>`
      : `<div class="pf-head ok">✓ Ready to print</div>`;

  const rows = report.findings.map((f) => `
    <li class="pf-item ${f.severity}">
      <span class="pf-tag">${SEVERITY_LABEL[f.severity]}</span>
      <div>
        <div class="pf-title">${escapeHtml(f.title)}</div>
        <div class="pf-detail">${escapeHtml(f.detail)}</div>
        ${f.fix ? `<div class="pf-fix">${escapeHtml(f.fix)}</div>` : ''}
      </div>
    </li>`).join('');

  const c = report.color;
  const inkNote = `<div class="pf-foot">
      ${c.colorCount} distinct colors · ${c.outOfGamut} outside coated CMYK ·
      heaviest ink ${c.maxInk.toFixed(0)}% (limit ${c.inkLimit}%).
      Estimated against generic coated stock (ISO 12647-2 aims) — your printer's own
      ICC profile is the last word.
    </div>`;

  box.innerHTML = `${headline}${summary}<ul class="pf-list">${rows}</ul>${inkNote}`;
}

function showFillStatus(box: HTMLElement, outcome: FillOutcome) {
  if (outcome.ok) {
    box.innerHTML = `<div class="ok">✓ Filled ${outcome.placed} nodes in ${outcome.iterations} passes.</div>`;
  } else {
    box.innerHTML = `<div class="warn">Frame too small — ${outcome.overlaps} overlap${outcome.overlaps === 1 ? '' : 's'} remain. Try a larger frame or less detail.</div>`;
  }
}

function showWarnings(box: HTMLElement, matched: number, unmatched: string[], noun: string) {
  if (!unmatched.length) {
    box.innerHTML = `<div class="ok">✓ ${matched} ${escapeHtml(noun)} placed.</div>`;
    return;
  }
  const list = unmatched.slice(0, 40).map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const more = unmatched.length > 40 ? `<li>…and ${unmatched.length - 40} more</li>` : '';
  box.innerHTML = `<div class="ok">✓ ${matched} placed.</div>
    <details open><summary>${unmatched.length} unresolved name${unmatched.length === 1 ? '' : 's'}</summary>
    <ul>${list}${more}</ul></details>`;
}
