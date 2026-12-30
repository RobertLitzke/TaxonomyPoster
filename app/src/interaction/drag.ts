import type { LayoutNode } from '../types';
import { orientLabel, ROTATE_BUCKET_DEG, type PosterHandles } from '../render/svg';
import { GRID_MIN, type Frame } from './frame';

interface Pt { x: number; y: number; }

// Rotations lock to fixed buckets (no fractional degrees), so the arrow-key step
// is exactly one bucket. There is no finer step — Shift is reserved for subtree rotation.
const ROTATE_STEP = (ROTATE_BUCKET_DEG * Math.PI) / 180;
const SCALE_STEP = 1.1;                     // +/- keys: multiply label size
const SCALE_MIN = 0.3;
const SCALE_MAX = 5;

/**
 * Make every node draggable. Dragging updates the node's stored position and
 * its group transform, then re-routes connected links. Positions live on the
 * LayoutNode objects so export captures the dragged layout.
 *
 * Holding Shift while dragging moves the node's whole subtree rigidly with it —
 * every descendant shifts by the same delta, so a branch keeps its shape while
 * you reposition it as a unit.
 *
 * The most-recently grabbed node stays "selected" so its label can be
 * reoriented with the arrow keys: Left/Right rotate the label in fixed 3° buckets
 * (no fractional angles), Up/Down flip it 180° across its pivot. The +/= and -/_ keys
 * resize the selected label (no modifier needed). Tilt, flip, and size are all
 * stored on the LayoutNode, so they survive re-render and export. Each keypress
 * briefly shows the label's current angle (and size, when scaled) as a badge.
 *
 * Shift + Left/Right rotates the selected node's whole subtree about that node's
 * pivot: every descendant orbits the node and has its label tilted by the same
 * angle, so the branch turns as a rigid unit while the node itself stays put.
 *
 * Escape, or a press on empty poster, drops the selection so later keys do nothing.
 */
export interface DragOptions {
  /** Called when the user presses Delete/Backspace on a selected pass-through
   *  node (exactly one parent + one child). The handler mutates the layout and
   *  re-renders; see main.ts. */
  onDelete?: (n: LayoutNode) => void;
  /** Current crop frame + grid size. When a frame exists and the grid is on
   *  (size ≥ GRID_MIN), releasing a name drag snaps the clicked end of the label
   *  to the nearest grid intersection. */
  getGrid?: () => { frame: Frame | null; size: number };
  /** Hand the keyboard over to something else while this returns true — the decor
   *  editor owns the same arrows and +/- keys while one of its images is
   *  selected, and only one of the two can act on a keypress. */
  suppressKeys?: () => boolean;
  /** Aborted when this poster is replaced. The keyboard listener lives on
   *  `window`, so without it each render's listener would pile up and pin a whole
   *  detached poster in memory. */
  signal?: AbortSignal;
}

// Transient angle readout, positioned over the label and faded out shortly
// after the last keypress. One for the page, shared across renders.
let badge: HTMLDivElement | null = null;
let badgeTimer = 0;

export function enableDrag(handles: PosterHandles, nodes: LayoutNode[], opts: DragOptions = {}): void {
  const { svg, updateLinks, nodeEls } = handles;
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // Precompute each node's children so a shift-drag can gather its subtree.
  const childrenOf = new Map<string, LayoutNode[]>();
  for (const n of nodes) {
    if (!n.parent) continue;
    (childrenOf.get(n.parent.id) ?? childrenOf.set(n.parent.id, []).get(n.parent.id)!).push(n);
  }
  const subtreeOf = (root: LayoutNode): LayoutNode[] => {
    const out: LayoutNode[] = [];
    const stack = [...(childrenOf.get(root.id) ?? [])];
    while (stack.length) {
      const n = stack.pop()!;
      out.push(n);
      const kids = childrenOf.get(n.id);
      if (kids) stack.push(...kids);
    }
    return out;
  };

  let active: LayoutNode | null = null;
  let activeEl: SVGGElement | null = null;
  let activeSubtree: LayoutNode[] = [];
  let selected: LayoutNode | null = null;
  let selectedEl: SVGGElement | null = null;
  let grabDx = 0;
  let grabDy = 0;
  // For grid snapping: where (in SVG coords) the drag began, and the specific
  // name label grabbed (null when the user grabbed the circle, not the text).
  let grabPt: { x: number; y: number } | null = null;
  let snapLabel: SVGGraphicsElement | null = null;

  const toSvg = (clientX: number, clientY: number) => {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  /** Re-apply the selected node's tilt + flip to its primary label element. */
  const reorient = (n: LayoutNode, g: SVGGElement) => {
    const label = g.querySelector('.node-label') as SVGGraphicsElement | null;
    if (label) orientLabel(label, n);
  };

  const showAngle = (n: LayoutNode, g: SVGGElement) => {
    if (!badge) {
      badge = document.createElement('div');
      badge.style.cssText =
        'position:fixed;z-index:1000;pointer-events:none;padding:2px 8px;border-radius:11px;' +
        'background:rgba(20,20,20,.86);color:#fff;font:600 12px system-ui,sans-serif;' +
        'white-space:nowrap;opacity:0;transition:opacity .3s;';
      document.body.appendChild(badge);
    }
    // Report the snapped angle so the badge matches what's rendered (3° buckets).
    let deg = Math.round((((n.tilt ?? 0) * 180) / Math.PI) / ROTATE_BUCKET_DEG) * ROTATE_BUCKET_DEG % 360;
    if (deg > 180) deg -= 360;
    if (deg <= -180) deg += 360;
    const scale = n.fontScale ?? 1;
    const sizePart = Math.abs(scale - 1) > 1e-3 ? `  ·  ${Math.round(scale * 100)}%` : '';
    badge.textContent = `${deg}°${sizePart}${n.flipped ? '  ⇋ flipped' : ''}`;
    const label = (g.querySelector('.node-label') as SVGGraphicsElement | null) ?? g;
    const r = label.getBoundingClientRect();
    badge.style.left = `${r.left + r.width / 2}px`;
    badge.style.top = `${r.top - 24}px`;
    badge.style.transform = 'translateX(-50%)';
    badge.style.opacity = '1';
    clearTimeout(badgeTimer);
    badgeTimer = window.setTimeout(() => { if (badge) badge.style.opacity = '0'; }, 1000);
  };

  svg.addEventListener('pointerdown', (ev) => {
    const target = ev.target as Element;
    const g = target.closest('.node') as SVGGElement | null;
    const n = g ? byId.get(g.getAttribute('data-id')!) : undefined;
    if (!g || !n) {
      // A press on empty poster drops the label selection.
      selected = null;
      selectedEl = null;
      return;
    }
    active = n;
    activeEl = g;
    activeSubtree = subtreeOf(n);
    selected = n;
    selectedEl = g;
    const { x, y } = toSvg(ev.clientX, ev.clientY);
    grabDx = x - n.x;
    grabDy = y - n.y;
    grabPt = { x, y };
    snapLabel = target.closest('.node-label') as SVGGraphicsElement | null;
    g.style.cursor = 'grabbing';
    g.parentElement?.appendChild(g); // raise on top
    try { svg.setPointerCapture(ev.pointerId); } catch { /* synthetic/edge pointers */ }
    ev.preventDefault();
  });

  const place = (n: LayoutNode) => {
    const g = nodeEls.get(n.id);
    if (g) g.setAttribute('transform', `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
  };

  /** Rotate every node in `sub` about `pivot` by `angle` (radians), orbiting each
   *  position and tilting its label by the same amount so the branch turns
   *  rigidly. The pivot itself is left in place. */
  const rotateSubtree = (pivot: LayoutNode, sub: LayoutNode[], angle: number) => {
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (const d of sub) {
      const dx = d.x - pivot.x, dy = d.y - pivot.y;
      d.x = pivot.x + dx * cos - dy * sin;
      d.y = pivot.y + dx * sin + dy * cos;
      d.tilt = (d.tilt ?? 0) + angle;
      place(d);
      const g = nodeEls.get(d.id);
      if (g) reorient(d, g);
    }
    updateLinks({ nodes: sub });
  };

  svg.addEventListener('pointermove', (ev) => {
    if (!active || !activeEl) return;
    const { x, y } = toSvg(ev.clientX, ev.clientY);
    const nx = x - grabDx, ny = y - grabDy;
    // Shift-drag moves the whole subtree by the same delta, keeping its shape.
    const moveSubtree = ev.shiftKey && activeSubtree.length > 0;
    if (moveSubtree) {
      const ddx = nx - active.x, ddy = ny - active.y;
      for (const d of activeSubtree) { d.x += ddx; d.y += ddy; place(d); }
    }
    active.x = nx;
    active.y = ny;
    activeEl.setAttribute('transform', `translate(${nx.toFixed(1)},${ny.toFixed(1)})`);
    // Only the connectors touching what moved are redrawn — rewriting all of
    // them made every pointer move a full-poster style flush.
    updateLinks({ nodes: moveSubtree ? [active, ...activeSubtree] : [active] });
  });

  /** The two ends of a name label, in SVG coordinates. For a `<text>` we use the
   *  true glyph pen positions (getStart/EndPositionOfChar), which stay correct
   *  under rotation — the bounding box's corners drift off the real text ends as
   *  a label tilts. Falls back to the box mid-edges for non-text labels. */
  const labelEnds = (label: SVGGraphicsElement): { start: Pt; end: Pt } | null => {
    const tc = label as unknown as SVGTextContentElement;
    if (typeof tc.getNumberOfChars === 'function' && tc.getNumberOfChars() > 0) {
      const ctm = label.getScreenCTM();
      const root = svg.getScreenCTM();
      if (ctm && root) {
        const inv = root.inverse();
        const toRoot = (p: DOMPointReadOnly): Pt => {
          const q = new DOMPoint(p.x, p.y).matrixTransform(ctm).matrixTransform(inv);
          return { x: q.x, y: q.y };
        };
        return { start: toRoot(tc.getStartPositionOfChar(0)), end: toRoot(tc.getEndPositionOfChar(tc.getNumberOfChars() - 1)) };
      }
    }
    const r = label.getBoundingClientRect();
    const midY = r.top + r.height / 2;
    return { start: toSvg(r.left, midY), end: toSvg(r.right, midY) };
  };

  /** On release, snap the grabbed end of a name to the nearest grid intersection.
   *  We snap whichever text end (start-of-text or end-of-text) the user grabbed
   *  nearer, then shift the whole node so that point lands on the grid. */
  const snapToGrid = (n: LayoutNode) => {
    const grid = opts.getGrid?.();
    if (!grid?.frame || grid.size < GRID_MIN || !snapLabel || !grabPt) return;
    const { frame, size } = grid;
    const ends = labelEnds(snapLabel);
    if (!ends) return;
    const d2 = (p: Pt) => (p.x - grabPt!.x) ** 2 + (p.y - grabPt!.y) ** 2;
    const pt = d2(ends.start) <= d2(ends.end) ? ends.start : ends.end;
    const gx = frame.x + Math.round((pt.x - frame.x) / size) * size;
    const gy = frame.y + Math.round((pt.y - frame.y) / size) * size;
    n.x += gx - pt.x;
    n.y += gy - pt.y;
    place(n);
    updateLinks({ nodes: [n] });
  };

  const end = (ev: PointerEvent) => {
    if (active) snapToGrid(active);
    if (activeEl) activeEl.style.cursor = 'grab';
    if (active) { try { svg.releasePointerCapture(ev.pointerId); } catch { /* ignore */ } }
    active = null;
    activeEl = null;
    grabPt = null;
    snapLabel = null;
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  window.addEventListener('keydown', (ev) => {
    if (!selected || !selectedEl) return;
    if (opts.suppressKeys?.()) return;
    // Leave browser shortcuts alone (Ctrl+= / Ctrl+- zoom the page).
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (ev.key === 'Escape') { selected = null; selectedEl = null; return; }
    const rotate = ev.key === 'ArrowLeft' || ev.key === 'ArrowRight';
    const flip = ev.key === 'ArrowUp' || ev.key === 'ArrowDown';
    const grow = ev.key === '+' || ev.key === '=';
    const shrink = ev.key === '-' || ev.key === '_';
    const del = ev.key === 'Delete' || ev.key === 'Backspace';
    if (!rotate && !flip && !grow && !shrink && !del) return;
    // Don't hijack these keys while typing in the species box, etc.
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) return;
    if (del) {
      opts.onDelete?.(selected);
      ev.preventDefault();
      return;
    }
    // Shift + Left/Right rotates the whole subtree about the selected node.
    if (rotate && ev.shiftKey) {
      const sub = subtreeOf(selected);
      if (sub.length) {
        rotateSubtree(selected, sub, ev.key === 'ArrowRight' ? ROTATE_STEP : -ROTATE_STEP);
        ev.preventDefault();
        return;
      }
    }
    if (rotate) {
      selected.tilt = (selected.tilt ?? 0) + (ev.key === 'ArrowRight' ? ROTATE_STEP : -ROTATE_STEP);
    } else if (flip) {
      selected.flipped = !selected.flipped;
    } else {
      const factor = grow ? SCALE_STEP : 1 / SCALE_STEP;
      const next = (selected.fontScale ?? 1) * factor;
      selected.fontScale = Math.min(SCALE_MAX, Math.max(SCALE_MIN, next));
    }
    reorient(selected, selectedEl);
    // A leaf's connector is locked to its label baseline, so a new tilt moves
    // the curve's end too — redraw it now rather than at the next re-render.
    if (rotate || flip) updateLinks({ nodes: [selected] });
    showAngle(selected, selectedEl);
    ev.preventDefault();
  }, { signal: opts.signal });
}
