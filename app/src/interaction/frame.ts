// A crop/aspect guide rectangle drawn over the poster. It has a fixed aspect
// ratio; a top-left handle moves it and a bottom-right handle resizes it
// (aspect-locked). Geometry is written back to `frame` so it survives re-renders
// and can be used later for best-fit fitting. The rectangle interior is
// click-through so nodes underneath stay draggable.

const SVGNS = 'http://www.w3.org/2000/svg';

export interface Frame {
  ratioW: number;
  ratioH: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A centered frame of the given aspect ratio, as large as fits the poster
 *  (roughly double the old ~80% default), leaving a thin margin. */
export function defaultFrame(ratioW: number, ratioH: number, fullW: number, fullH: number): Frame {
  const r = ratioW / ratioH;
  const maxW = fullW * 0.98, maxH = fullH * 0.98;
  let w = Math.min(fullW * 0.8 * 2, maxW);
  let h = w / r;
  if (h > maxH) { h = maxH; w = h * r; }
  return { ratioW, ratioH, x: (fullW - w) / 2, y: (fullH - h) / 2, w, h };
}

/** Below this size the slider is treated as "off": no grid, no snapping. */
export const GRID_MIN = 5;

export interface FrameOverlay {
  /** Redraw the snap grid at a new cell size without rebuilding the poster. */
  setGrid(size: number): void;
}

/** Draw the frame overlay. `frame` is edited in place as it is dragged;
 *  `onCommit` runs once a move/resize gesture ends, so the caller can redraw
 *  whatever is anchored to the frame (vignette, border, title block). */
export function addFrame(
  svg: SVGSVGElement,
  frame: Frame,
  onCommit: () => void,
  gridSize = 0,
): FrameOverlay {
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('class', 'frame');

  // Grid lines go under the border/handles and are click-through so nodes
  // beneath stay draggable. Rebuilt in draw() so they track the frame live.
  const grid = document.createElementNS(SVGNS, 'g');
  grid.setAttribute('class', 'frame-grid');
  grid.setAttribute('pointer-events', 'none');
  g.appendChild(grid);

  const rect = document.createElementNS(SVGNS, 'rect');
  rect.setAttribute('fill', 'none');
  rect.setAttribute('stroke', '#3a352c');
  rect.setAttribute('stroke-width', '2');
  rect.setAttribute('stroke-dasharray', '10 7');
  rect.setAttribute('stroke-opacity', '0.75');
  rect.setAttribute('pointer-events', 'none');
  g.appendChild(rect);

  const label = document.createElementNS(SVGNS, 'text');
  label.setAttribute('fill', '#3a352c');
  label.setAttribute('font-size', '18');
  label.setAttribute('font-weight', '700');
  label.setAttribute('pointer-events', 'none');
  g.appendChild(label);

  const mkHandle = (cursor: string) => {
    const h = document.createElementNS(SVGNS, 'rect');
    h.setAttribute('width', '16'); h.setAttribute('height', '16');
    h.setAttribute('fill', '#f4f1e9');
    h.setAttribute('stroke', '#3a352c');
    h.setAttribute('stroke-width', '2');
    h.style.cursor = cursor;
    g.appendChild(h);
    return h;
  };
  const moveH = mkHandle('move');
  const sizeH = mkHandle('nwse-resize');

  const drawGrid = () => {
    while (grid.firstChild) grid.removeChild(grid.firstChild);
    if (gridSize < GRID_MIN) return;
    const line = (x1: number, y1: number, x2: number, y2: number) => {
      const ln = document.createElementNS(SVGNS, 'line');
      ln.setAttribute('x1', x1.toFixed(1)); ln.setAttribute('y1', y1.toFixed(1));
      ln.setAttribute('x2', x2.toFixed(1)); ln.setAttribute('y2', y2.toFixed(1));
      ln.setAttribute('stroke', '#3a352c');
      ln.setAttribute('stroke-width', '1');
      ln.setAttribute('stroke-opacity', '0.12');
      grid.appendChild(ln);
    };
    const right = frame.x + frame.w, bottom = frame.y + frame.h;
    for (let x = frame.x + gridSize; x < right; x += gridSize) line(x, frame.y, x, bottom);
    for (let y = frame.y + gridSize; y < bottom; y += gridSize) line(frame.x, y, right, y);
  };

  const draw = () => {
    drawGrid();
    rect.setAttribute('x', frame.x.toFixed(1));
    rect.setAttribute('y', frame.y.toFixed(1));
    rect.setAttribute('width', frame.w.toFixed(1));
    rect.setAttribute('height', frame.h.toFixed(1));
    moveH.setAttribute('x', (frame.x - 8).toFixed(1));
    moveH.setAttribute('y', (frame.y - 8).toFixed(1));
    sizeH.setAttribute('x', (frame.x + frame.w - 8).toFixed(1));
    sizeH.setAttribute('y', (frame.y + frame.h - 8).toFixed(1));
    label.setAttribute('x', (frame.x + 6).toFixed(1));
    label.setAttribute('y', (frame.y - 12).toFixed(1));
    label.textContent = `${frame.ratioW} : ${frame.ratioH}`;
  };
  draw();

  const toSvg = (clientX: number, clientY: number) => {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: clientX, y: clientY };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  };

  let mode: 'move' | 'size' | null = null;
  let moved = false;
  let grabDx = 0, grabDy = 0;

  const start = (ev: PointerEvent, m: 'move' | 'size') => {
    ev.stopPropagation();       // keep pan/node-drag from firing
    ev.preventDefault();
    mode = m;
    moved = false;
    const p = toSvg(ev.clientX, ev.clientY);
    grabDx = p.x - frame.x;
    grabDy = p.y - frame.y;
    try { svg.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
  };
  moveH.addEventListener('pointerdown', (e) => start(e, 'move'));
  sizeH.addEventListener('pointerdown', (e) => start(e, 'size'));

  svg.addEventListener('pointermove', (ev) => {
    if (!mode) return;
    const p = toSvg(ev.clientX, ev.clientY);
    if (mode === 'move') {
      frame.x = p.x - grabDx;
      frame.y = p.y - grabDy;
    } else {
      frame.w = Math.max(60, p.x - frame.x);
      frame.h = frame.w * (frame.ratioH / frame.ratioW);
    }
    moved = true;
    draw();
  });
  const end = (ev: PointerEvent) => {
    if (!mode) return;
    mode = null;
    try { svg.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    if (moved) onCommit();
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);

  svg.appendChild(g);
  return {
    setGrid: (size: number) => { gridSize = size; drawGrid(); },
  };
}
