// Click a connector to select it, then drag two Bezier control-point handles to
// reshape its curve. The hand-tuned shape is stored on the link (segment-relative
// to its endpoints) so it survives node drags, re-render, SVG export, and JSON.
//
// Hit-testing uses a parallel layer of fat, transparent "hit" paths so the thin
// visible connectors are easy to grab. Both the hit layer and the handle overlay
// are tagged `.edit-only` so the SVG exporter strips them.

import type { LayoutResult } from '../types';
import { pointToRel, type PosterHandles } from '../render/svg';

const SVGNS = 'http://www.w3.org/2000/svg';

interface Cubic { sx: number; sy: number; c1x: number; c1y: number; c2x: number; c2y: number; tx: number; ty: number; }

/** Parse the `M sx,sy C c1 c2 tx,ty` path string back into its control points. */
function parseCubic(d: string): Cubic | null {
  const m = d.match(/M([-\d.]+),([-\d.]+)\s+C([-\d.]+),([-\d.]+)\s+([-\d.]+),([-\d.]+)\s+([-\d.]+),([-\d.]+)/);
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return { sx: n[0], sy: n[1], c1x: n[2], c1y: n[3], c2x: n[4], c2y: n[5], tx: n[6], ty: n[7] };
}

/** `signal` is aborted when this poster is replaced; it removes the Escape
 *  listener on `window`, which would otherwise pin the old SVG in memory. */
export function enableCurveEdit(handles: PosterHandles, result: LayoutResult, signal?: AbortSignal): void {
  const { svg, updateLinks, linkEls } = handles;
  const linkLayer = svg.querySelector('g.links');
  if (!linkLayer) return;

  const byId = new Map(result.links.map((lk) => [lk.id, lk]));

  // --- fat transparent hit paths (below the nodes, above the visible links) ---
  const hitLayer = document.createElementNS(SVGNS, 'g');
  hitLayer.setAttribute('class', 'link-hits edit-only');
  hitLayer.setAttribute('fill', 'none');
  hitLayer.setAttribute('stroke', 'transparent');
  hitLayer.setAttribute('stroke-width', '14');
  hitLayer.style.cursor = 'pointer';
  hitLayer.style.pointerEvents = 'stroke';
  linkLayer.after(hitLayer);
  // One listener for the whole layer; the hit path names its link.
  hitLayer.addEventListener('pointerdown', (ev) => {
    const id = (ev.target as SVGElement).dataset.linkId;
    if (!id) return;
    ev.stopPropagation();
    select(id);
  });
  const hitEls = new Map<string, SVGPathElement>();
  const syncHit = (id: string, path: SVGPathElement) => {
    let hit = hitEls.get(id);
    if (!hit) {
      hit = document.createElementNS(SVGNS, 'path');
      hit.dataset.linkId = id;
      hitLayer.appendChild(hit);
      hitEls.set(id, hit);
    }
    // Tapered branches draw a filled ribbon; the plain centerline lives in
    // data-center-d. Fall back to the visible path for ordinary stroked links.
    hit.setAttribute('d', path.dataset.centerD ?? path.getAttribute('d') ?? '');
  };
  /** Re-glue hit paths to the connectors that changed (`null` = all of them). */
  const syncHits = (changed: ReadonlySet<string> | null) => {
    if (changed === null) { for (const [id, path] of linkEls) syncHit(id, path); return; }
    for (const id of changed) { const path = linkEls.get(id); if (path) syncHit(id, path); }
  };
  syncHits(null);

  // --- handle overlay (topmost) ---
  const overlay = document.createElementNS(SVGNS, 'g');
  overlay.setAttribute('class', 'curve-handles edit-only');
  svg.appendChild(overlay);

  let selectedId: string | null = null;
  let dragging: 'c1' | 'c2' | null = null;

  const toSvg = (clientX: number, clientY: number) => {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  const clearOverlay = () => { overlay.replaceChildren(); };

  const line = (x1: number, y1: number, x2: number, y2: number) => {
    const l = document.createElementNS(SVGNS, 'line');
    l.setAttribute('x1', x1.toFixed(1)); l.setAttribute('y1', y1.toFixed(1));
    l.setAttribute('x2', x2.toFixed(1)); l.setAttribute('y2', y2.toFixed(1));
    l.setAttribute('stroke', '#2b6cb0'); l.setAttribute('stroke-width', '1');
    l.setAttribute('stroke-dasharray', '4 3');
    l.setAttribute('vector-effect', 'non-scaling-stroke');
    return l;
  };
  const dot = (x: number, y: number, which: 'c1' | 'c2') => {
    const c = document.createElementNS(SVGNS, 'circle');
    c.setAttribute('cx', x.toFixed(1)); c.setAttribute('cy', y.toFixed(1)); c.setAttribute('r', '6');
    c.setAttribute('fill', '#fff'); c.setAttribute('stroke', '#2b6cb0'); c.setAttribute('stroke-width', '2');
    c.setAttribute('vector-effect', 'non-scaling-stroke');
    c.style.cursor = 'grab';
    c.addEventListener('pointerdown', (ev) => {
      ev.stopPropagation(); ev.preventDefault();
      dragging = which;
      try { svg.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
    });
    // Double-click a handle to drop the custom curve and revert to the auto path.
    c.addEventListener('dblclick', (ev) => {
      ev.stopPropagation();
      const lk = selectedId ? byId.get(selectedId) : null;
      if (lk) { delete lk.curve; updateLinks({ links: [lk] }); }
    });
    return c;
  };

  /** Redraw the overlay from the selected link's current rendered path. */
  const drawHandles = () => {
    clearOverlay();
    if (!selectedId) return;
    const path = linkEls.get(selectedId);
    const cubic = path && parseCubic(path.dataset.centerD ?? path.getAttribute('d') ?? '');
    if (!cubic) return;
    overlay.append(
      line(cubic.sx, cubic.sy, cubic.c1x, cubic.c1y),
      line(cubic.tx, cubic.ty, cubic.c2x, cubic.c2y),
      dot(cubic.c1x, cubic.c1y, 'c1'),
      dot(cubic.c2x, cubic.c2y, 'c2'),
    );
  };

  const select = (id: string) => {
    if (selectedId && selectedId !== id) linkEls.get(selectedId)?.classList.remove('link-selected');
    selectedId = id;
    linkEls.get(id)?.classList.add('link-selected');
    drawHandles();
  };
  const deselect = () => {
    if (selectedId) linkEls.get(selectedId)?.classList.remove('link-selected');
    selectedId = null;
    clearOverlay();
  };

  // Move the dragged control point.
  svg.addEventListener('pointermove', (ev) => {
    if (!dragging || !selectedId) return;
    const lk = byId.get(selectedId);
    const path = linkEls.get(selectedId);
    const cubic = path && parseCubic(path.dataset.centerD ?? path.getAttribute('d') ?? '');
    if (!lk || !cubic) return;
    const p = toSvg(ev.clientX, ev.clientY);
    const dx = cubic.tx - cubic.sx, dy = cubic.ty - cubic.sy;
    // Seed a curve from the current control points the first time it's edited.
    if (!lk.curve) {
      lk.curve = {
        c1: pointToRel(cubic.c1x, cubic.c1y, cubic.sx, cubic.sy, dx, dy),
        c2: pointToRel(cubic.c2x, cubic.c2y, cubic.sx, cubic.sy, dx, dy),
      };
    }
    lk.curve[dragging] = pointToRel(p.x, p.y, cubic.sx, cubic.sy, dx, dy);
    updateLinks({ links: [lk] });
  });
  const endDrag = (ev: PointerEvent) => {
    if (!dragging) return;
    dragging = null;
    try { svg.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  // Click empty space / a node (anything but a hit path or handle) deselects.
  svg.addEventListener('pointerdown', (ev) => {
    const el = ev.target as Element;
    if (el.closest('.edit-only')) return; // handled by hit/handle listeners
    deselect();
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') deselect();
  }, { signal });

  // Keep hit paths and handles glued to the connectors as nodes/curves move.
  handles.onUpdate((changed) => {
    syncHits(changed);
    if (selectedId && (changed === null || changed.has(selectedId))) drawHandles();
  });
}
