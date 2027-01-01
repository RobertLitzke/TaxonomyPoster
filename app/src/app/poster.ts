// Drawing the poster: a full layout from the species list, the cheaper in-place
// re-renders that keep every hand edit, the fill pass, and the editors that get
// re-attached to each freshly drawn SVG.

import type { LayoutLink, LayoutNode, LayoutResult } from '../types';
import { applyColoring, layout } from '../layout/radial';
import { renderPoster, type TitleBlock } from '../render/svg';
import { paletteById, type Palette } from '../render/palette';
import { fontById } from '../render/fonts';
import { fillFrame } from '../layout/fill';
import { fillFrameCompact } from '../layout/compact';
import { fillFramePerimeter } from '../layout/perimeter';
import { fillFrameDown, frameForDown, layoutDown } from '../layout/down';
import { fillFrameDrawn } from '../layout/drawn';
import { enableDrag } from '../interaction/drag';
import { enableCurveEdit } from '../interaction/curve';
import { enableZoomPan, type ViewBox } from '../interaction/zoompan';
import { addFrame, defaultFrame, type Frame } from '../interaction/frame';
import { enableDecorEdit } from '../interaction/decor';
import type { FillOutcome } from '../ui/controls';
import { escapeHtml } from '../ui/html';
import { collapseSingleChildChains, collapseToDepth, foldMonotypicGenera, parseSpeciesList, resolveSpecies } from '../taxonomy/resolver';
import { countLeaves, recomputeDepths } from '../util/layout-tree';
import { clearHistory, noteLayout } from './history';
import {
  colorOpts, effectOptions, frameRect, layoutConfig, parseAspect, session, state,
} from './state';

/** Aborted whenever the poster is replaced or cleared, removing every listener
 *  the previous poster's editors put on `window`. */
let editAbort: AbortController | null = null;

/** Curves a fill (Drawn or Perimeter) wrote, by link, with the exact control points it set.
 *  Another fill removes a curve only while it still holds those points, so a
 *  curve pulled by hand afterwards (or loaded from a file) is kept. Keyed weakly:
 *  a new layout has new link objects, so stale entries never match. */
const drawnCurves = new WeakMap<LayoutLink, NonNullable<LayoutLink['curve']>>();

/** The render-ready title block, from the panel's settings plus count and date. */
export function titleBlockFrom(result: LayoutResult): TitleBlock | undefined {
  const c = state.titleCfg;
  if (!c.show || !c.title.trim()) return undefined;
  return {
    title: c.title,
    subtitle: c.subtitle || undefined,
    region: c.region || undefined,
    source: c.source || undefined,
    date: new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }),
    count: countLeaves(result),
    unit: state.dataset?.unit,
    corner: c.corner,
    box: c.box,
    bounds: frameRect(),
  };
}

/** Drop the poster's editors and forget the poster (the stage is being cleared). */
function clearPoster(): void {
  editAbort?.abort();
  editAbort = null;
  session.handles = null;
  session.lastResult = null;
  session.decorEditor = null;
  session.frameOverlay = null;
  clearHistory();
}

/** Lay the poster out from the species list and draw it. Discards hand edits. */
export function render(): void {
  if (!state.master) return;
  const stage = document.getElementById('stage')!;
  const palette = paletteById(state.paletteId);

  const names = parseSpeciesList(state.speciesText);
  const { tree, matched, unmatched } = resolveSpecies(state.master, names);

  if (!tree) {
    clearPoster();
    const what = state.dataset?.unit.many ?? 'species';
    const how = state.dataset?.entry.exampleLabel ?? 'the example';
    stage.innerHTML = `<div class="empty">No ${escapeHtml(what)} matched. Try “Load ${escapeHtml(how)}”.</div>`;
    session.controls?.showWarnings(0, unmatched);
    return;
  }

  const folded = state.foldMonotypic ? foldMonotypicGenera(tree) : tree;
  const collapsed = collapseSingleChildChains(collapseToDepth(folded, state.depth));
  const opts = { intermediateTextStyle: state.intermediateTextStyle, color: colorOpts(), ringOrder: state.dataset?.ringOrder };
  const result = state.layoutStyle === 'down'
    ? layoutDown(collapsed, palette, layoutConfig(), { ...opts, ...leafOptions() })
    : layout(collapsed, palette, layoutConfig(), { ...opts, ...leafOptions() });
  session.lastResult = result;
  renderFrom(result, palette);
  session.controls?.showWarnings(matched, unmatched, state.dataset?.unit.many);
}

/** What the top-down layout needs to know about how leaves are drawn. */
const leafOptions = () => ({ hideLeafCircles: state.hideLeafCircles, leafScientific: state.dataset?.entry.leafScientific });

/** Swap the palette without touching positions (drags, fill, and tilts survive). */
export function recolorOnly(): void {
  if (!session.lastResult) { render(); return; }
  const palette = paletteById(state.paletteId);
  applyColoring(session.lastResult, palette, colorOpts());
  renderFrom(session.lastResult, palette);
}

/** Coalesce slider-driven recolors to one per animation frame: each is a full
 *  rebuild of the poster, and an input event can fire many times per frame. */
let recolorQueued = false;
export function recolorSoon(): void {
  if (recolorQueued) return;
  recolorQueued = true;
  requestAnimationFrame(() => { recolorQueued = false; recolorOnly(); });
}

/** Re-render with new render options (e.g. wrapped-text toggle) but keep every
 *  node exactly where it is — no re-layout. */
export function restyleOnly(): void {
  if (!session.lastResult) { render(); return; }
  renderFrom(session.lastResult, paletteById(state.paletteId));
}

/** Apply a vignette / grain / border change to the live poster without rebuilding
 *  it, falling back to a full restyle when an effect is being switched on or off
 *  (its element has to be added or removed). */
export function retuneEffects(): void {
  if (!session.handles?.updateEffects(effectOptions())) restyleOnly();
}

/** Redraw just the title block (title keystrokes, corner changes). */
export function retuneTitle(): void {
  if (session.handles && session.lastResult) session.handles.updateTitle(titleBlockFrom(session.lastResult));
  else restyleOnly();
}

/** Redraw the snap grid in place; only the frame overlay draws it. */
export function retuneGrid(): void {
  session.frameOverlay?.setGrid(state.gridSize);
}

/** Fill the frame with the chosen algorithm. */
function runFill(result: LayoutResult, frame: Frame): FillOutcome {
  const h = session.handles!;
  // The fill algorithms arrange a hub; the top-down tree has its own.
  if (result.flow === 'down') return fillFrameDown(result, frame, leafOptions());
  // Two fills shape the connectors, so those curves go when another takes over;
  // curves pulled by hand stay.
  const shaped = (fill: () => FillOutcome): FillOutcome => {
    const before = new Map(result.links.map((lk) => [lk, lk.curve]));
    const outcome = fill();
    for (const lk of result.links) {
      if (lk.curve && lk.curve !== before.get(lk)) drawnCurves.set(lk, { c1: lk.curve.c1, c2: lk.curve.c2 });
    }
    return outcome;
  };
  const { hideLeafCircles } = state;
  for (const n of result.nodes) delete n.spokes;   // Perimeter and Drawn set it again
  if (state.fillAlgorithm === 'drawn') {
    return shaped(() => fillFrameDrawn(result, h, frame, { ...state.dataset?.entry.drawn, nest: state.nestFamilies, hideLeafCircles }));
  }
  if (state.fillAlgorithm === 'perimeter') {
    return shaped(() => fillFramePerimeter(result, h, frame, { ...state.dataset?.entry.perimeter, hideLeafCircles }));
  }
  for (const lk of result.links) {
    const drawn = drawnCurves.get(lk);
    if (drawn && lk.curve && lk.curve.c1 === drawn.c1 && lk.curve.c2 === drawn.c2) lk.curve = undefined;
    drawnCurves.delete(lk);
  }
  if (state.fillAlgorithm === 'compact') return fillFrameCompact(result, h, frame, state.dataset?.entry.compact ?? {});
  return fillFrame(result, h, frame);
}

/** The Fill button: make a frame if there is none, fill it, redraw. */
export function fillNow(): void {
  const result = session.lastResult;
  if (!result || !session.handles) return;
  if (!state.frame) {
    const [rw, rh] = parseAspect(state.frameAspect) ?? [3, 2];
    state.frame = result.flow === 'down' ? frameForDown(rw, rh, result) : defaultFrame(rw, rh, result.width, result.height);
  }
  const outcome = runFill(result, state.frame);
  renderFrom(result, paletteById(state.paletteId));
  session.controls?.showFillStatus(outcome);
}

/** Room left round a framed poster, for the frame's ratio label and handles. */
const VIEW_MARGIN = 36;

/** The view that shows the whole poster: its canvas, or once it has a frame, the
 *  frame plus anything drawn outside it (Reconcile parks new species there). */
function wholePoster(svg: SVGSVGElement, result: LayoutResult): ViewBox {
  const f = state.frame;
  if (!f) return { x: 0, y: 0, w: result.width, h: result.height };
  const art = svg.querySelector<SVGGElement>('g.nodes')!.getBBox();
  const x = Math.min(f.x, art.x) - VIEW_MARGIN, y = Math.min(f.y, art.y) - VIEW_MARGIN;
  return {
    x, y,
    w: Math.max(f.x + f.w, art.x + art.width) + VIEW_MARGIN - x,
    h: Math.max(f.y + f.h, art.y + art.height) + VIEW_MARGIN - y,
  };
}

/** Render an already-computed layout (used by render() and after Fill mutates
 *  positions), and attach the editors to the new SVG. */
export function renderFrom(result: LayoutResult, palette: Palette): void {
  if (import.meta.env.DEV) {
    // Inspect from a preview eval; the layout regression harness reads __lr.
    const w = window as unknown as { __lr: LayoutResult; __decor: unknown };
    w.__lr = result;
    w.__decor = state.decor;
  }
  noteLayout(result);
  editAbort?.abort();
  editAbort = new AbortController();
  const signal = editAbort.signal;

  document.getElementById('app')?.classList.remove('no-poster');
  const stage = document.getElementById('stage')!;
  const handles = renderPoster(stage, result, palette, {
    hideLeafCircles: state.hideLeafCircles,
    leafScientific: state.dataset?.entry.leafScientific,
    intermediateTextStyle: state.intermediateTextStyle,
    taperBranches: state.taperBranches,
    ...effectOptions(),
    frameBounds: frameRect() ?? { x: 0, y: 0, w: result.width, h: result.height },
    fontFamily: fontById(state.fontId).family,
    titleBlock: titleBlockFrom(result),
    decor: state.decor,
    textInk: state.textInk,
  });
  session.handles = handles;
  document.body.style.background = palette.background;

  const controls = () => session.controls;
  session.decorEditor = enableDecorEdit(handles, state.decor, {
    initialSelection: session.selectedDecorId,
    signal,
    onSelect: (id) => { session.selectedDecorId = id; controls()?.setDecorList(state.decor, id); },
    onChange: () => controls()?.setDecorList(state.decor, session.selectedDecorId),
    onRerender: () => { restyleOnly(); controls()?.setDecorList(state.decor, session.selectedDecorId); },
  });
  enableDrag(handles, result.nodes, {
    onDelete: deletePassThrough,
    getGrid: () => ({ frame: state.frame, size: state.gridSize }),
    // An image and a node can both be "selected"; whoever holds an image wins the
    // arrows and +/- keys, so a keypress never moves both.
    suppressKeys: () => session.decorEditor?.hasSelection() ?? false,
    signal,
  });
  enableCurveEdit(handles, result, signal);
  // Keep the view across re-renders of the same poster, so resizing the frame does
  // not move it; a different canvas size (another dataset) starts from the whole poster.
  const home = () => wholePoster(handles.svg, result);
  const keepView = (vb: ViewBox) => { session.view = { vb, w: result.width, h: result.height }; };
  if (session.view?.w !== result.width || session.view.h !== result.height) keepView(home());
  enableZoomPan(handles.svg, result.width, { initial: session.view!.vb, home, signal, onChange: keepView });
  // Moving the frame moves what is anchored to it (vignette, border, title).
  session.frameOverlay = state.frame ? addFrame(handles.svg, state.frame, restyleOnly, state.gridSize) : null;
}

/**
 * Delete a pass-through node — one with exactly one parent and one child — and
 * reconnect the parent straight to the child (e.g. drop the "Dippers" family so
 * the American Dipper hangs directly off Passeriformes). No-op for the hub, a
 * leaf, or a real branch (2+ children), where deletion would orphan nodes.
 */
function deletePassThrough(node: LayoutNode): void {
  const result = session.lastResult;
  if (!result || !node.parent) return;
  const parent = node.parent;
  const childLinks = result.links.filter((l) => l.source === node);
  if (childLinks.length !== 1) return;
  const child = childLinks[0].target;

  // Re-point the child's link onto the grandparent; drop the parent→node link.
  child.parent = parent;
  childLinks[0].source = parent;
  result.links = result.links.filter((l) => l.target !== node);
  result.nodes = result.nodes.filter((n) => n !== node);

  // Splice the child's TaxonNode in where the deleted node sat, so leaf/
  // intermediate styling (keyed off node.children) stays correct.
  const kids = parent.node.children;
  if (kids) {
    const i = kids.indexOf(node.node);
    if (i >= 0) kids.splice(i, 1, child.node); else kids.push(child.node);
  }
  recomputeDepths(result);
  renderFrom(result, paletteById(state.paletteId));
}
