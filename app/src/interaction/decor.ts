// Direct manipulation of the floating decorative images: select, move, rotate,
// flip and resize. Modelled on `frame.ts` — an overlay group of handles drawn over
// the artwork, with pointer listeners on the handles themselves so a gesture never
// leaks into the pan/zoom underneath.
//
// Every gesture writes the DecorImage record AND the element's transform in place,
// the same way `drag.ts` moves a node, so nothing re-renders mid-drag. The record
// is the source of truth: the next render (a restyle, a palette swap, a re-layout)
// rebuilds the image from it.

import {
  DECOR_MIN_SIZE,
  applyDecorOpacity,
  buildDecorItem,
  decorFrameTransform,
  decorLocalToWorld,
  decorTransform,
  worldToDecorLocal,
  type DecorImage,
} from '../render/decor';
import { ROTATE_BUCKET_DEG, type PosterHandles } from '../render/svg';

const SVGNS = 'http://www.w3.org/2000/svg';

/** Handle square size and rotate-knob radius, in poster user units. */
const HANDLE = 13;
const KNOB_R = 8;
/** How far the rotate knob floats above the top edge. */
const ROT_ARM = 34;
/** Keyboard rotation step; Shift jumps five buckets. */
const ROTATE_STEP = (ROTATE_BUCKET_DEG * Math.PI) / 180;
const SCALE_STEP = 1.1;

const CORNERS = [
  { sx: -1, sy: -1, cursor: 'nwse-resize' },
  { sx: 1, sy: -1, cursor: 'nesw-resize' },
  { sx: -1, sy: 1, cursor: 'nesw-resize' },
  { sx: 1, sy: 1, cursor: 'nwse-resize' },
] as const;

export interface DecorEditOptions {
  /** A record was edited in place — refresh the panel list. */
  onChange?: (d: DecorImage) => void;
  /** Structural change (deleted, or moved between the back/front layers): the
   *  caller must re-render, since the item changes layer. */
  onRerender?: () => void;
  onSelect?: (id: string | null) => void;
  /** Selection to restore, so a re-render doesn't drop what you were editing. */
  initialSelection?: string | null;
  /** Aborted when this poster is replaced; removes the `window` key listener. */
  signal?: AbortSignal;
}

export interface DecorEditor {
  hasSelection(): boolean;
  select(id: string | null): void;
}

export function enableDecorEdit(
  handles: PosterHandles,
  images: DecorImage[],
  opts: DecorEditOptions = {},
): DecorEditor {
  const { svg, decorEls } = handles;

  const toSvg = (clientX: number, clientY: number) => {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  // --- selection overlay -------------------------------------------------
  const ui = document.createElementNS(SVGNS, 'g');
  ui.setAttribute('class', 'decor-ui edit-only');   // stripped by the SVG exporter
  ui.style.display = 'none';

  const outline = document.createElementNS(SVGNS, 'rect');
  outline.setAttribute('fill', 'none');
  outline.setAttribute('stroke', '#3a352c');
  outline.setAttribute('stroke-width', '1.5');
  outline.setAttribute('stroke-dasharray', '7 5');
  outline.setAttribute('pointer-events', 'none');
  ui.appendChild(outline);

  const stem = document.createElementNS(SVGNS, 'line');
  stem.setAttribute('stroke', '#3a352c');
  stem.setAttribute('stroke-width', '1.5');
  stem.setAttribute('pointer-events', 'none');
  ui.appendChild(stem);

  const cornerEls = CORNERS.map((c) => {
    const h = document.createElementNS(SVGNS, 'rect');
    h.setAttribute('width', String(HANDLE));
    h.setAttribute('height', String(HANDLE));
    h.setAttribute('fill', '#f4f1e9');
    h.setAttribute('stroke', '#3a352c');
    h.setAttribute('stroke-width', '1.5');
    h.style.cursor = c.cursor;
    ui.appendChild(h);
    return h;
  });

  const knob = document.createElementNS(SVGNS, 'circle');
  knob.setAttribute('r', String(KNOB_R));
  knob.setAttribute('fill', '#f4f1e9');
  knob.setAttribute('stroke', '#3a352c');
  knob.setAttribute('stroke-width', '1.5');
  knob.style.cursor = 'grab';
  ui.appendChild(knob);

  svg.appendChild(ui);

  let selected: DecorImage | null = null;

  const drawUi = () => {
    if (!selected) { ui.style.display = 'none'; return; }
    const d = selected;
    ui.style.display = '';
    // Handles live in the image's rotated (but never mirrored) frame, so they
    // stay in the corner you grabbed no matter how it is flipped.
    ui.setAttribute('transform', decorFrameTransform(d));
    const hw = d.w / 2, hh = d.h / 2;
    outline.setAttribute('x', String(-hw));
    outline.setAttribute('y', String(-hh));
    outline.setAttribute('width', String(d.w));
    outline.setAttribute('height', String(d.h));
    CORNERS.forEach((c, i) => {
      cornerEls[i].setAttribute('x', String(c.sx * hw - HANDLE / 2));
      cornerEls[i].setAttribute('y', String(c.sy * hh - HANDLE / 2));
    });
    stem.setAttribute('x1', '0'); stem.setAttribute('y1', String(-hh));
    stem.setAttribute('x2', '0'); stem.setAttribute('y2', String(-hh - ROT_ARM));
    knob.setAttribute('cx', '0');
    knob.setAttribute('cy', String(-hh - ROT_ARM));
    ui.parentNode?.appendChild(ui);   // keep the handles above everything
  };

  /** Push a record's current geometry onto its live element. */
  const place = (d: DecorImage) => {
    const g = decorEls.get(d.id);
    if (!g) return;
    g.setAttribute('transform', decorTransform(d));
    applyDecorOpacity(g, d.opacity);
  };

  /** Rebuild an item's contents in place — needed after a resize, since the
   *  placement box is baked into the image/viewBox mapping, not the transform. */
  const rebuild = (d: DecorImage) => {
    const g = decorEls.get(d.id);
    if (!g) return;
    const fresh = buildDecorItem(d);
    g.replaceChildren(...Array.from(fresh.childNodes));
    place(d);
  };

  const select = (id: string | null) => {
    const next = id ? images.find((d) => d.id === id) ?? null : null;
    if (next === selected) { drawUi(); return; }
    selected = next;
    drawUi();
    opts.onSelect?.(selected?.id ?? null);
  };

  // --- gestures ----------------------------------------------------------
  type Mode =
    | { kind: 'move'; dx: number; dy: number }
    | { kind: 'rotate' }
    | { kind: 'resize'; anchor: { x: number; y: number }; sx: number; sy: number; w0: number; h0: number };
  let mode: Mode | null = null;

  const beginGesture = (ev: PointerEvent) => {
    ev.stopPropagation();   // never let the pan/zoom or node drag see this
    ev.preventDefault();
    try { svg.setPointerCapture(ev.pointerId); } catch { /* synthetic pointers */ }
  };

  const attachItem = (d: DecorImage, g: SVGGElement) => {
    g.addEventListener('pointerdown', (ev) => {
      select(d.id);
      const p = toSvg(ev.clientX, ev.clientY);
      mode = { kind: 'move', dx: p.x - d.x, dy: p.y - d.y };
      g.style.cursor = 'grabbing';
      beginGesture(ev);
    });
    // Otherwise a double-click falls through to the zoom/pan view reset.
    g.addEventListener('dblclick', (ev) => ev.stopPropagation());
  };
  for (const d of images) {
    const g = decorEls.get(d.id);
    if (g) attachItem(d, g);
  }

  knob.addEventListener('pointerdown', (ev) => {
    if (!selected) return;
    mode = { kind: 'rotate' };
    beginGesture(ev);
  });

  CORNERS.forEach((c, i) => {
    cornerEls[i].addEventListener('pointerdown', (ev) => {
      if (!selected) return;
      const d = selected;
      // The opposite corner is pinned for the whole gesture, in world space, so
      // the box grows away from it however the image is rotated.
      const anchor = decorLocalToWorld(d, -c.sx * d.w / 2, -c.sy * d.h / 2);
      mode = { kind: 'resize', anchor, sx: c.sx, sy: c.sy, w0: d.w, h0: d.h };
      beginGesture(ev);
    });
  });

  svg.addEventListener('pointermove', (ev) => {
    if (!mode || !selected) return;
    const d = selected;
    const p = toSvg(ev.clientX, ev.clientY);

    if (mode.kind === 'move') {
      d.x = p.x - mode.dx;
      d.y = p.y - mode.dy;
      place(d);
    } else if (mode.kind === 'rotate') {
      // The knob sits straight above the centre, i.e. at -90° in the local frame.
      let a = Math.atan2(p.y - d.y, p.x - d.x) + Math.PI / 2;
      if (!ev.shiftKey) {
        const step = (ROTATE_BUCKET_DEG * Math.PI) / 180;
        a = Math.round(a / step) * step;
      }
      d.rotation = a;
      place(d);
    } else {
      const local = worldToDecorLocal(d.rotation, p.x - mode.anchor.x, p.y - mode.anchor.y);
      let w = Math.abs(local.x);
      let h = Math.abs(local.y);
      if (ev.shiftKey) {
        // Shift constrains to the original aspect ratio; free-form otherwise.
        const k = Math.max(w / mode.w0, h / mode.h0);
        w = mode.w0 * k;
        h = mode.h0 * k;
      }
      d.w = Math.max(DECOR_MIN_SIZE, w);
      d.h = Math.max(DECOR_MIN_SIZE, h);
      // Re-centre so the anchored corner stays exactly where it was.
      const c = decorLocalToWorld({ ...d, x: 0, y: 0 }, mode.sx * d.w / 2, mode.sy * d.h / 2);
      d.x = mode.anchor.x + c.x;
      d.y = mode.anchor.y + c.y;
      rebuild(d);
    }
    drawUi();
  });

  const endGesture = (ev: PointerEvent) => {
    if (!mode) return;
    const wasResize = mode.kind === 'resize';
    mode = null;
    try { svg.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    if (selected) {
      const g = decorEls.get(selected.id);
      if (g) g.style.cursor = 'grab';
      if (wasResize) rebuild(selected);
      opts.onChange?.(selected);
    }
  };
  svg.addEventListener('pointerup', endGesture);
  svg.addEventListener('pointercancel', endGesture);

  // A click anywhere that isn't an image or a handle drops the selection — item
  // handlers stopPropagation, so this only ever sees "somewhere else".
  svg.addEventListener('pointerdown', () => { if (selected) select(null); });

  // --- keyboard ----------------------------------------------------------
  window.addEventListener('keydown', (ev) => {
    if (!selected) return;
    // Leave browser shortcuts alone (Ctrl+= / Ctrl+- zoom the page).
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) return;
    const d = selected;
    const k = ev.key;

    if (k === 'Escape') { select(null); ev.preventDefault(); return; }

    if (k === 'Delete' || k === 'Backspace') {
      const i = images.indexOf(d);
      if (i >= 0) images.splice(i, 1);
      select(null);
      ev.preventDefault();
      opts.onRerender?.();
      return;
    }

    if (k === '[' || k === ']') {
      d.front = k === ']';
      ev.preventDefault();
      opts.onRerender?.();   // re-renders and refreshes the panel list
      return;
    }

    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      const step = ROTATE_STEP * (ev.shiftKey ? 5 : 1);
      d.rotation += k === 'ArrowRight' ? step : -step;
      place(d);
    } else if (k === 'ArrowUp' || k === 'ArrowDown') {
      // Nudge along the poster's own axes — arrow keys that move nothing would
      // be a surprise, and rotation already owns left/right.
      const step = ev.shiftKey ? 10 : 2;
      d.y += k === 'ArrowDown' ? step : -step;
      place(d);
    } else if (k === '+' || k === '=' || k === '-' || k === '_') {
      const f = (k === '+' || k === '=') ? SCALE_STEP : 1 / SCALE_STEP;
      d.w = Math.max(DECOR_MIN_SIZE, d.w * f);
      d.h = Math.max(DECOR_MIN_SIZE, d.h * f);
      rebuild(d);
    } else if (k === 'h' || k === 'H') {
      d.flipX = !d.flipX;
      place(d);
    } else if (k === 'v' || k === 'V') {
      d.flipY = !d.flipY;
      place(d);
    } else {
      return;
    }
    drawUi();
    ev.preventDefault();
    opts.onChange?.(d);
  }, { signal: opts.signal });

  if (opts.initialSelection) select(opts.initialSelection);

  return {
    hasSelection: () => selected !== null,
    select,
  };
}
