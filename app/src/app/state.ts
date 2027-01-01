// The app's state: the settings the panel edits, the live poster it draws, and
// the table of settings a layout JSON saves and restores.

import type { LayoutResult, LayoutStyle, Rank, TaxonNode, TitleConfig } from '../types';
import type { ColorOpts } from '../layout/radial';
import { DEFAULT_CONFIG } from '../layout/radial';
import type { EffectOptions, PosterHandles } from '../render/svg';
import type { DecorImage } from '../render/decor';
import type { LayoutMeta } from '../render/export';
import type { PrintOptions } from '../print-svg';
import type { TextInk } from '../render/palette';
import type { Frame, FrameOverlay } from '../interaction/frame';
import type { DecorEditor } from '../interaction/decor';
import type { ViewBox } from '../interaction/zoompan';
import type { ControlValues, Controls, PrintConfig } from '../ui/controls';
import type { Dataset, DatasetEntry, FillAlgorithm } from '../taxonomy/dataset';
import { ladder, rankIndex } from '../taxonomy/ranks';

export interface AppState {
  master: TaxonNode | null;
  /** The loaded dataset: its tree, ladder, provenance and display defaults. */
  dataset: Dataset | null;
  manifest: DatasetEntry[];
  presetText: string;
  speciesText: string;
  paletteId: string;
  contrastOrders: boolean;
  familyColors: boolean;
  depthFade: number;
  /** Clamp every resolved color into the coated-CMYK gamut. */
  cmykSafe: boolean;
  /** `'black'` inks every neutral label with the black plate alone (100% K) —
   *  a print decision about the type, not a recolor of the artwork. */
  textInk: TextInk;
  /** Incremented by "Recompute colors" — reseeds the order-contrast solver. */
  colorSeed: number;
  fontId: string;
  depth: Rank;
  foldMonotypic: boolean;
  /** The Drawn fill nests small families in open space inside the frame. */
  nestFamilies: boolean;
  hideLeafCircles: boolean;
  intermediateTextStyle: boolean;
  taperBranches: boolean;
  vignette: number;
  grain: number;
  border: boolean;
  borderColor: string;
  borderInset: number;
  frame: Frame | null;
  frameAspect: string;
  gridSize: number;
  layoutStyle: LayoutStyle;
  fillAlgorithm: FillAlgorithm;
  /** Free-floating decorative images. Placed by hand, part of no layout pass. */
  decor: DecorImage[];
  titleCfg: TitleConfig;
  print: PrintOptions | null;
  /** Multiplier applied to the exported SVG's pixel width/height. */
  exportScale: number;
}

export const DEFAULT_PRINT: PrintConfig = {
  sizeId: 'match',
  orientation: 'portrait',
  bleedIn: 0.125,
  cropMarks: true,
  fit: 'contain',
  safeMarginIn: 0.25,
  customIn: [24, 36],
};

export const state: AppState = {
  master: null,
  dataset: null,
  manifest: [],
  presetText: '',
  speciesText: '',
  paletteId: 'forest-earth',
  contrastOrders: true,
  familyColors: false,
  depthFade: 0.6,
  cmykSafe: false,
  textInk: 'palette',
  colorSeed: 1,
  fontId: 'caveat',
  depth: 'species',
  foldMonotypic: true,
  nestFamilies: true,
  hideLeafCircles: true,
  intermediateTextStyle: true,
  taperBranches: false,
  vignette: 0,
  grain: 0,
  border: false,
  borderColor: '#3a352c',
  borderInset: 4,
  frame: null,
  frameAspect: '3:2',
  gridSize: 0,
  layoutStyle: 'radial',
  fillAlgorithm: 'compact',
  decor: [],
  // Replaced from the dataset manifest during boot; these are only the shape.
  titleCfg: {
    show: false,
    title: '',
    subtitle: '',
    region: '',
    source: '',
    corner: 'bottom-left',
    box: 'none',
  },
  print: null,
  exportScale: 4,
};

/** What is on screen right now, and the editors attached to it. */
export interface Session {
  handles: PosterHandles | null;
  lastResult: LayoutResult | null;
  controls: Controls | null;
  decorEditor: DecorEditor | null;
  frameOverlay: FrameOverlay | null;
  /** Survives the re-render a decor edit triggers, so you keep editing the image
   *  you had selected. */
  selectedDecorId: string | null;
  /** The zoom/pan view, kept across re-renders of a poster of the same size. */
  view: { vb: ViewBox; w: number; h: number } | null;
}

export const session: Session = {
  handles: null,
  lastResult: null,
  controls: null,
  decorEditor: null,
  frameOverlay: null,
  selectedDecorId: null,
  view: null,
};

/** Current neighbor-aware coloring settings, passed to layout()/applyColoring(). */
export function colorOpts(): ColorOpts {
  return {
    contrastOrders: state.contrastOrders,
    familyColors: state.familyColors,
    depthFade: state.depthFade,
    colorSeed: state.colorSeed,
    cmykSafe: state.cmykSafe,
  };
}

/** The effect settings as the renderer sees them. */
export function effectOptions(): EffectOptions {
  return { vignette: state.vignette, grain: state.grain, border: state.border, borderColor: state.borderColor, borderInset: state.borderInset };
}

/** Layout config with this dataset's tuning (a 48-leaf poster wants bigger nodes
 *  than a 400-leaf one) merged over the defaults. */
export function layoutConfig() {
  return { ...DEFAULT_CONFIG, ...(state.dataset?.entry.layout ?? {}) };
}

/** The crop frame's rectangle, or undefined when no frame is set. */
export function frameRect(): { x: number; y: number; w: number; h: number } | undefined {
  const f = state.frame;
  return f ? { x: f.x, y: f.y, w: f.w, h: f.h } : undefined;
}

/** Centre of the current poster (or of the default canvas before the first render). */
export function posterCentre(): { x: number; y: number } {
  const r = session.lastResult;
  return { x: (r?.width ?? DEFAULT_CONFIG.width) / 2, y: (r?.height ?? DEFAULT_CONFIG.height) / 2 };
}

/** Parse "3:2", "3/2", "16x9", or "1.5" into [w, h]; null if invalid. */
export function parseAspect(str: string): [number, number] | null {
  const nums = str.trim().split(/[:/x× ]+/).map(Number).filter((n) => !isNaN(n) && n > 0);
  if (nums.length >= 2) return [nums[0], nums[1]];
  if (nums.length === 1) return [nums[0], 1];
  return null;
}

/** Every value the control panel shows, read from state. */
export function controlValues(): ControlValues {
  return {
    datasetId: state.dataset?.entry.id ?? '',
    speciesText: state.speciesText,
    paletteId: state.paletteId,
    contrastOrders: state.contrastOrders,
    familyColors: state.familyColors,
    depthFade: state.depthFade,
    cmykSafe: state.cmykSafe,
    textInk: state.textInk,
    fontId: state.fontId,
    depth: state.depth,
    foldMonotypic: state.foldMonotypic,
    nestFamilies: state.nestFamilies,
    hideLeafCircles: state.hideLeafCircles,
    intermediateTextStyle: state.intermediateTextStyle,
    taperBranches: state.taperBranches,
    vignette: state.vignette,
    grain: state.grain,
    border: state.border,
    borderColor: state.borderColor,
    borderInset: state.borderInset,
    frameAspect: state.frameAspect,
    gridSize: state.gridSize,
    layoutStyle: state.layoutStyle,
    fillAlgorithm: state.fillAlgorithm,
    title: state.titleCfg,
  };
}

// --- settings saved in a layout JSON ---------------------------------------

/** The layout meta as main.ts reads and writes it. */
export type SavedMeta = LayoutMeta;

/** Plain settings a layout JSON carries, by their AppState name. Each is restored
 *  only when the saved value has the same type as the current one. */
const SAVED_SETTINGS = [
  'paletteId', 'contrastOrders', 'familyColors', 'depthFade', 'cmykSafe', 'textInk',
  'colorSeed', 'fontId', 'intermediateTextStyle', 'hideLeafCircles', 'taperBranches',
  'vignette', 'grain', 'border', 'borderColor', 'borderInset', 'gridSize',
  'depth', 'foldMonotypic', 'layoutStyle', 'fillAlgorithm', 'nestFamilies',
] as const satisfies readonly (keyof AppState & keyof SavedMeta)[];

type SavedSetting = typeof SAVED_SETTINGS[number];

const FILL_ALGORITHMS: readonly FillAlgorithm[] = ['compact', 'classic', 'perimeter', 'drawn'];

/** Extra checks for settings whose type alone doesn't make them valid. */
const VALID: Partial<Record<SavedSetting, (v: unknown) => boolean>> = {
  layoutStyle: (v) => v === 'radial' || v === 'down',
  textInk: (v) => v === 'black' || v === 'palette',
  fillAlgorithm: (v) => FILL_ALGORITHMS.includes(v as FillAlgorithm),
  // Checked against the ladder in force when the layout is applied.
  depth: (v) => Number.isFinite(rankIndex(v as Rank)),
};

/** The settings half of a layout JSON, read from state. */
export function savedMeta(): SavedMeta {
  const meta: SavedMeta = {};
  const out = meta as Record<SavedSetting, unknown>;
  for (const key of SAVED_SETTINGS) out[key] = state[key];
  meta.title = { ...state.titleCfg };
  meta.frame = state.frame;
  meta.frameAspect = state.frameAspect;
  meta.decor = state.decor;
  return meta;
}

/** Everything a layout JSON records besides the positions: the settings, and which
 *  poster and rank ladder it was made with. */
export function savedLayoutMeta(): SavedMeta {
  return {
    ...savedMeta(),
    dataset: state.dataset ? { id: state.dataset.entry.id, ladder: ladder() } : undefined,
  };
}

/** Copy every valid setting from a loaded layout into state. Settings the save
 *  doesn't carry keep their current value. */
export function applySavedMeta(meta: SavedMeta): void {
  const s = state as unknown as Record<SavedSetting, unknown>;
  for (const key of SAVED_SETTINGS) {
    const v = meta[key];
    if (v === undefined || typeof v !== typeof s[key]) continue;
    if (VALID[key] && !VALID[key]!(v)) continue;
    s[key] = v;
  }
  if (meta.title && typeof meta.title === 'object') {
    const t = meta.title as Partial<TitleConfig>;
    const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
    state.titleCfg = {
      show: typeof t.show === 'boolean' ? t.show : state.titleCfg.show,
      title: str(t.title, state.titleCfg.title),
      subtitle: str(t.subtitle, state.titleCfg.subtitle),
      region: str(t.region, state.titleCfg.region),
      source: str(t.source, state.titleCfg.source),
      corner: (t.corner ?? state.titleCfg.corner) as TitleConfig['corner'],
      box: t.box === 'none' || t.box === 'outline' || t.box === 'panel' ? t.box : state.titleCfg.box,
    };
  }
  // Restore the saved crop frame if the layout carried one; otherwise keep any
  // frame already set up (loading shouldn't silently drop your current one).
  if (meta.frame) {
    state.frame = { ...meta.frame };
    if (meta.frameAspect) state.frameAspect = meta.frameAspect;
  }
  // Decor belongs to the saved poster; a save with none clears what's on screen,
  // the same way it replaces every node position.
  state.decor = meta.decor ?? [];
}
