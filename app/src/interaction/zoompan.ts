// Zoom (wheel) and pan (background drag) by mutating the SVG viewBox. Using the
// viewBox keeps content coordinates unchanged, so node dragging (which maps via
// getScreenCTM) keeps working and export can reset to the full poster.
//
// A viewBox change repaints every element of the poster — two and a half
// thousand on a species-depth bird set, most of them haloed text — so writing it
// on every wheel tick and every pan move made both gestures stutter. The viewBox
// is therefore only COMMITTED once a gesture settles. In between, the difference
// between the committed view and the target view is expressed as a CSS transform
// on the <svg> element, which the compositor applies to the already-rasterised
// layer without repainting anything. The commit (idle after the last wheel tick,
// pointer release after a pan, or any pointerdown elsewhere) writes the real
// viewBox and clears the transform; both describe the identical on-screen
// geometry, so nothing visibly jumps.

export interface ViewBox { x: number; y: number; w: number; h: number; }

/** Wheel ticks closer together than this belong to one zoom gesture. */
const ZOOM_SETTLE_MS = 140;

function viewBoxAttr(vb: ViewBox): string {
  return `${vb.x.toFixed(2)} ${vb.y.toFixed(2)} ${vb.w.toFixed(2)} ${vb.h.toFixed(2)}`;
}

/** How the default `preserveAspectRatio` (xMidYMid meet) maps a viewBox onto a
 *  W×H element box: screen = s·user + t, in the element's own pixels. */
function mapping(vb: ViewBox, W: number, H: number): { s: number; tx: number; ty: number } {
  const s = Math.min(W / vb.w, H / vb.h);
  return { s, tx: (W - s * vb.w) / 2 - s * vb.x, ty: (H - s * vb.h) / 2 - s * vb.y };
}

export interface ZoomPanOptions {
  /** The view to open at — the previous poster's, so a re-render doesn't reset
   *  the zoom. Defaults to the whole poster. */
  initial?: ViewBox | null;
  /** Called with the new view each time one is committed. */
  onChange?: (vb: ViewBox) => void;
  /** Aborted when this poster is replaced; cancels a pending commit. */
  signal?: AbortSignal;
}

export function enableZoomPan(svg: SVGSVGElement, fullW: number, fullH: number, opts: ZoomPanOptions = {}): void {
  /** What the viewBox attribute currently says. */
  const committed: ViewBox = opts.initial ? { ...opts.initial } : { x: 0, y: 0, w: fullW, h: fullH };
  if (opts.initial) svg.setAttribute('viewBox', viewBoxAttr(committed));
  /** The view the user is looking at (committed + any pending transform). */
  const vb: ViewBox = { ...committed };
  /** The element's box, measured only while no transform is applied. */
  let box = { left: 0, top: 0, W: 1, H: 1 };
  let settleTimer = 0;

  // Its own compositor layer, so the transient transform below never repaints.
  svg.style.willChange = 'transform';
  svg.style.transformOrigin = '0 0';

  const measure = () => {
    const r = svg.getBoundingClientRect();
    if (r.width && r.height) box = { left: r.left, top: r.top, W: r.width, H: r.height };
  };

  /** Write the target view into the viewBox and drop the transform. */
  const commit = () => {
    clearTimeout(settleTimer);
    settleTimer = 0;
    const same = Math.abs(vb.x - committed.x) < 1e-6 && Math.abs(vb.y - committed.y) < 1e-6
      && Math.abs(vb.w - committed.w) < 1e-6 && Math.abs(vb.h - committed.h) < 1e-6;
    if (!same) {
      Object.assign(committed, vb);
      svg.setAttribute('viewBox', viewBoxAttr(vb));
      opts.onChange?.({ ...vb });
    }
    svg.style.transform = '';
  };
  opts.signal?.addEventListener('abort', () => clearTimeout(settleTimer));

  /** Show the target view as a transform over the committed one. */
  const preview = () => {
    const m0 = mapping(committed, box.W, box.H);
    const m1 = mapping(vb, box.W, box.H);
    const k = m1.s / m0.s;
    svg.style.transform = `translate(${(m1.tx - k * m0.tx).toFixed(2)}px, ${(m1.ty - k * m0.ty).toFixed(2)}px) scale(${k.toFixed(5)})`;
  };

  /** Client point → poster user coordinates under the TARGET view. Pure math
   *  rather than getScreenCTM, which would see the transient transform. */
  const toSvg = (clientX: number, clientY: number) => {
    const m = mapping(vb, box.W, box.H);
    return { x: (clientX - box.left - m.tx) / m.s, y: (clientY - box.top - m.ty) / m.s };
  };

  let panning = false;

  svg.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    if (panning) return;
    if (!settleTimer) { commit(); measure(); }   // first tick of a gesture
    const p = toSvg(ev.clientX, ev.clientY);
    const f = ev.deltaY > 0 ? 1.12 : 1 / 1.12;
    const minW = fullW * 0.12, maxW = fullW * 6;
    const newW = Math.max(minW, Math.min(maxW, vb.w * f));
    const k = newW / vb.w;                 // actual applied factor (after clamp)
    vb.x = p.x - (p.x - vb.x) * k;
    vb.y = p.y - (p.y - vb.y) * k;
    vb.w *= k; vb.h *= k;
    preview();
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(commit, ZOOM_SETTLE_MS);
  }, { passive: false });

  // Anything else that starts on the poster (a node drag, a curve handle) maps
  // the pointer through getScreenCTM, so a pending zoom is committed first —
  // capture phase, ahead of every other pointerdown listener.
  svg.addEventListener('pointerdown', () => { if (settleTimer) commit(); }, { capture: true });

  // Pan: pointerdown on empty space (not a node). Node dragging handles nodes.
  let startClientX = 0, startClientY = 0, startX = 0, startY = 0;
  svg.addEventListener('pointerdown', (ev) => {
    if ((ev.target as Element).closest('.node')) return;
    commit();
    measure();
    panning = true;
    startClientX = ev.clientX; startClientY = ev.clientY;
    startX = vb.x; startY = vb.y;
    svg.style.cursor = 'grabbing';
    try { svg.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  });
  svg.addEventListener('pointermove', (ev) => {
    if (!panning) return;
    const { s } = mapping(committed, box.W, box.H);   // scale is fixed during a pan
    vb.x = startX - (ev.clientX - startClientX) / s;
    vb.y = startY - (ev.clientY - startClientY) / s;
    preview();
  });
  const end = (ev: PointerEvent) => {
    if (!panning) return;
    panning = false;
    commit();
    svg.style.cursor = 'grab';
    try { svg.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  // Double-click empty space resets the view.
  svg.addEventListener('dblclick', (ev) => {
    if ((ev.target as Element).closest('.node')) return;
    vb.x = 0; vb.y = 0; vb.w = fullW; vb.h = fullH;
    commit();
  });

  svg.style.cursor = 'grab';
}
