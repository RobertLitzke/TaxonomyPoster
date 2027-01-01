// Undo and redo for hand edits to the poster on screen.
//
// A step is a snapshot of everything an edit can change: node positions, label
// tilt / flip / size, the parent links and tree structure a pass-through delete
// rewires, connector curves, decor images and the crop frame. Colours, radii and
// panel settings are left out: those follow the panel, and undoing them without
// the panel would leave the two disagreeing.
//
// Rather than every editor reporting its edits, a checkpoint is taken after each
// pointer or key gesture anywhere in the page (and after the async decor loader),
// and kept only if the poster actually changed. A held arrow key or a whole drag
// is therefore one step. Node, link and curve objects are restored by identity,
// so anything that keys on them (the Drawn fill's curve bookkeeping) keeps working.
//
// History belongs to one layout: drawing a new one (Render, a depth change, a
// dataset switch, loading a layout JSON) starts it again from that layout.
//
// The same snapshots answer "is there anything here to lose?", which is asked
// before a redraw or before another poster replaces this one.

import type { LayoutLink, LayoutNode, LayoutResult, TaxonNode } from '../types';
import type { DecorImage } from '../render/decor';
import type { Frame } from '../interaction/frame';
import { paletteById } from '../render/palette';
import { renderFrom } from './poster';
import { session, state } from './state';

/** Steps kept; the oldest go first. */
const MAX_STEPS = 100;

interface NodeState {
  x: number;
  y: number;
  angle: number;
  labelSide: LayoutNode['labelSide'];
  depth: number;
  parent: LayoutNode | undefined;
  tilt: number | undefined;
  flipped: boolean | undefined;
  fontScale: number | undefined;
  spokes: LayoutNode['spokes'];
}

interface Snapshot {
  nodes: LayoutNode[];
  nodeStates: NodeState[];
  links: LayoutLink[];
  linkStates: { source: LayoutNode; curve: LayoutLink['curve'] }[];
  children: Map<TaxonNode, TaxonNode[] | undefined>;
  cx: number;
  cy: number;
  decor: DecorImage[];
  frame: Frame | null;
}

let result: LayoutResult | null = null;
let steps: Snapshot[] = [];
let at = -1;
let pending: number | null = null;
/** Set while a snapshot is being put back, so the redraw it causes isn't
 *  mistaken for a new layout. */
let restoring = false;

function take(r: LayoutResult): Snapshot {
  const children = new Map<TaxonNode, TaxonNode[] | undefined>();
  for (const n of r.nodes) children.set(n.node, n.node.children?.slice());
  return {
    nodes: r.nodes.slice(),
    nodeStates: r.nodes.map((n) => ({
      x: n.x, y: n.y, angle: n.angle, labelSide: n.labelSide, depth: n.depth, parent: n.parent,
      tilt: n.tilt, flipped: n.flipped, fontScale: n.fontScale, spokes: n.spokes,
    })),
    links: r.links.slice(),
    linkStates: r.links.map((l) => ({ source: l.source, curve: l.curve })),
    children,
    cx: r.cx,
    cy: r.cy,
    decor: state.decor.map((d) => ({ ...d })),
    frame: state.frame ? { ...state.frame } : null,
  };
}

/** The poster as it was last drawn, opened or saved; null when what is on screen
 *  has never matched a file or a fresh drawing. */
let kept: Snapshot | null = null;

/** `layout`: a new poster was drawn. `restore`: undo or redo. `edit`: a hand edit
 *  was recorded. `clear`: there is no poster any more. */
export type HistoryEvent = 'layout' | 'restore' | 'edit' | 'clear';
let notify: (ev: HistoryEvent) => void = () => {};
export function onHistoryChange(fn: (ev: HistoryEvent) => void): void { notify = fn; }

function sameArray<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameRecord(a: object | null, b: object | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if ((a as Record<string, unknown>)[k] !== (b as Record<string, unknown>)[k]) return false;
  return true;
}

/** Same tree, positions, labels and curves: everything a redraw throws away. */
function sameLayout(a: Snapshot, b: Snapshot): boolean {
  if (a.cx !== b.cx || a.cy !== b.cy) return false;
  if (!sameArray(a.nodes, b.nodes) || !sameArray(a.links, b.links)) return false;
  for (let i = 0; i < a.nodeStates.length; i++) if (!sameRecord(a.nodeStates[i], b.nodeStates[i])) return false;
  for (let i = 0; i < a.linkStates.length; i++) {
    if (a.linkStates[i].source !== b.linkStates[i].source || a.linkStates[i].curve !== b.linkStates[i].curve) return false;
  }
  if (a.children.size !== b.children.size) return false;
  for (const [tn, kids] of a.children) {
    if (!b.children.has(tn) || !sameArray(kids, b.children.get(tn))) return false;
  }
  return true;
}

function same(a: Snapshot, b: Snapshot): boolean {
  if (!sameLayout(a, b)) return false;
  if (a.decor.length !== b.decor.length) return false;
  for (let i = 0; i < a.decor.length; i++) if (!sameRecord(a.decor[i], b.decor[i])) return false;
  return sameRecord(a.frame, b.frame);
}

/** Called each time a layout is drawn. A different layout object than last time
 *  means a fresh poster, so history starts over from it. */
export function noteLayout(r: LayoutResult): void {
  if (restoring || r === result) return;
  result = r;
  steps = [take(r)];
  at = 0;
  kept = steps[0];
  notify('layout');
}

/** Forget the poster: there is nothing on screen to undo into. */
export function clearHistory(): void {
  result = null;
  steps = [];
  at = 0;
  kept = null;
  notify('clear');
}

/** The poster on screen is now safe in a file. */
export function markSaved(): void {
  checkpoint();
  kept = steps[at] ?? null;
}

/** The poster on screen differs from any file, though nobody has edited it yet. */
export function markUnsaved(): void { kept = null; }

/** Whether a redraw would throw away hand edits that are not in a file. */
export function hasLayoutEdits(): boolean {
  checkpoint();
  return result !== null && (!kept || !sameLayout(steps[at], kept));
}

/** The same, counting images and the crop frame, which survive a redraw but not
 *  another poster or layout. */
export function hasEdits(): boolean {
  checkpoint();
  return result !== null && (!kept || !same(steps[at], kept));
}

/** Record the poster as it is now, if it changed since the current step. */
export function checkpoint(): void {
  if (pending !== null) { clearTimeout(pending); pending = null; }
  const r = session.lastResult;
  if (!r || r !== result) return;
  const snap = take(r);
  if (same(snap, steps[at])) return;
  steps = steps.slice(0, at + 1);
  steps.push(snap);
  if (steps.length > MAX_STEPS) steps.shift();
  at = steps.length - 1;
  notify('edit');
}

/** Checkpoint once the event that is being handled now has run its course. */
export function checkpointSoon(): void {
  if (pending !== null) clearTimeout(pending);
  pending = window.setTimeout(checkpoint, 0);
}

function restore(s: Snapshot): void {
  const r = result;
  if (!r) return;
  r.nodes = s.nodes.slice();
  s.nodes.forEach((n, i) => {
    const st = s.nodeStates[i];
    n.x = st.x; n.y = st.y; n.angle = st.angle; n.labelSide = st.labelSide; n.depth = st.depth;
    n.parent = st.parent;
    if (st.tilt === undefined) delete n.tilt; else n.tilt = st.tilt;
    if (st.flipped === undefined) delete n.flipped; else n.flipped = st.flipped;
    if (st.spokes === undefined) delete n.spokes; else n.spokes = st.spokes;
    if (st.fontScale === undefined) delete n.fontScale; else n.fontScale = st.fontScale;
  });
  r.links = s.links.slice();
  s.links.forEach((l, i) => {
    l.source = s.linkStates[i].source;
    if (s.linkStates[i].curve === undefined) delete l.curve; else l.curve = s.linkStates[i].curve;
  });
  for (const [tn, kids] of s.children) {
    if (kids === undefined) delete tn.children; else tn.children = kids.slice();
  }
  r.cx = s.cx;
  r.cy = s.cy;
  state.decor = s.decor.map((d) => ({ ...d }));
  state.frame = s.frame ? { ...s.frame } : null;
  if (session.selectedDecorId && !state.decor.some((d) => d.id === session.selectedDecorId)) {
    session.selectedDecorId = null;
  }

  restoring = true;
  try {
    renderFrom(r, paletteById(state.paletteId));
  } finally {
    restoring = false;
  }
  session.controls?.setDecorList(state.decor, session.selectedDecorId);
}

export function canUndo(): boolean { return result !== null && at > 0; }
export function canRedo(): boolean { return result !== null && at < steps.length - 1; }

export function undo(): void {
  checkpoint();
  if (!canUndo()) return;
  at--;
  restore(steps[at]);
  notify('restore');
}

export function redo(): void {
  checkpoint();
  if (!canRedo()) return;
  at++;
  restore(steps[at]);
  notify('restore');
}

/** True when the keystroke belongs to a text field, which has its own undo. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button', 'color', 'file'].includes(target.type);
}

/** Ctrl/Cmd+Z undoes, Ctrl/Cmd+Shift+Z or Ctrl+Y redoes; every finished pointer
 *  or key gesture is a checkpoint. Installed once at boot. */
export function initHistory(): void {
  window.addEventListener('keydown', (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.altKey || typing(ev.target)) return;
    const k = ev.key.toLowerCase();
    if (k === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); }
    else if ((k === 'z' && ev.shiftKey) || (k === 'y' && !ev.shiftKey)) { ev.preventDefault(); redo(); }
  });
  for (const type of ['pointerup', 'keyup', 'click', 'change'] as const) {
    window.addEventListener(type, checkpointSoon, true);
  }
}
