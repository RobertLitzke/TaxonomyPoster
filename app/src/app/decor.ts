// Decorative images from the app's side: adding files (picked or dropped), and
// the panel's per-image edits and cutouts. The on-canvas editor is interaction/decor.ts.

import { croppedPlacement, isCutOut, removePlainBackground, visibleBounds } from '../render/cutout';
import { applyDecorOpacity, loadDecorFile, nextDecorId, type DecorImage } from '../render/decor';
import { showError, showStatus, errorText } from '../ui/errors';
import { checkpoint } from './history';
import { restyleOnly } from './poster';
import { posterCentre, session, state } from './state';

function refreshList(): void {
  session.controls?.setDecorList(state.decor, session.selectedDecorId);
}

/** Poster coordinates for a screen point (drop position). Falls back to the
 *  canvas centre before the first render. */
function posterPoint(clientX: number, clientY: number): { x: number; y: number } {
  const svg = session.handles?.svg;
  const ctm = svg?.getScreenCTM();
  if (!svg || !ctm) return posterCentre();
  const pt = svg.createSVGPoint();
  pt.x = clientX; pt.y = clientY;
  const p = pt.matrixTransform(ctm.inverse());
  return { x: p.x, y: p.y };
}

/** Read dropped/picked files into placed decor images. Several at once cascade
 *  slightly so they don't land in one stack. */
export async function addDecorFiles(files: ArrayLike<File>, at?: { x: number; y: number }): Promise<void> {
  const centre = at ?? posterCentre();
  const failed: string[] = [];
  let i = 0;
  for (const file of Array.from(files)) {
    try {
      const pos = { x: centre.x + i * 26, y: centre.y + i * 26 };
      state.decor.push(await loadDecorFile(file, nextDecorId(state.decor), pos));
      i++;
    } catch (e) {
      failed.push(`${file.name}: ${errorText(e)}`);
    }
  }
  if (i) {
    session.selectedDecorId = state.decor[state.decor.length - 1].id;
    restyleOnly();
  }
  refreshList();
  // The files loaded after the click or drop that started this, so record the
  // added images as their own undo step.
  checkpoint();
  if (failed.length) showError(`Could not add - ${failed.join('; ')}`);
}

/** Drop images straight onto the poster; they land under the cursor. The window
 *  listeners are only there to stop a stray drop navigating away from the app. */
export function initDecorDrop(): void {
  const stage = document.getElementById('stage');
  const swallow = (ev: DragEvent) => { ev.preventDefault(); };
  window.addEventListener('dragover', swallow);
  window.addEventListener('drop', swallow);
  if (!stage) return;
  stage.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
  });
  stage.addEventListener('drop', (ev) => {
    const files = ev.dataTransfer?.files;
    if (!files?.length) return;
    ev.preventDefault();
    void addDecorFiles(files, posterPoint(ev.clientX, ev.clientY));
  });
}

/** One image edited from the panel. */
export function changeDecor(id: string, patch: Partial<DecorImage>): void {
  const d = state.decor.find((x) => x.id === id);
  if (!d) return;
  // Only a layer swap needs a re-render (the image changes group) and a fresh
  // list (the button's label changes). Opacity goes straight onto the live
  // element, and the list is left alone so the slider being dragged survives.
  const moves = patch.front !== undefined && patch.front !== d.front;
  Object.assign(d, patch);
  if (moves) {
    restyleOnly();
    refreshList();
  } else {
    const g = session.handles?.decorEls.get(id);
    if (g) applyDecorOpacity(g, d.opacity);
  }
}

/** An image's pixels, on a canvas of its own size. */
async function toCanvas(image: Blob): Promise<{ ctx: CanvasRenderingContext2D; px: ImageData }> {
  const bitmap = await createImageBitmap(image);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { ctx, px: ctx.getImageData(0, 0, canvas.width, canvas.height) };
}

/** The image cut out by BackgroundRemover, or null when it is not running (or this is a
 *  static copy of the app, which has no server to ask). */
async function askBackgroundRemover(image: Blob): Promise<Blob | null> {
  let res: Response;
  try { res = await fetch('cutout', { method: 'POST', body: image }); } catch { return null; }
  if (res.ok && res.headers.get('content-type') === 'image/png') return res.blob();
  if (res.status !== 502 && res.status !== 413) return null;
  throw new Error(((await res.json()) as { error: string }).error);
}

/** Images being cut out now, so a second click does not start again. */
const cutting = new Set<string>();

/** Remove a bitmap's background and crop it to what is left, which stays where it was. */
export async function cutOutDecor(id: string): Promise<void> {
  const before = state.decor.find((d) => d.id === id);
  if (!before || before.kind !== 'raster' || cutting.has(id)) return;
  const { src, name } = before;
  cutting.add(id);
  showStatus(`Cutting out ${name}…`, true);
  try {
    const original = await (await fetch(src)).blob();
    let { ctx, px } = await toCanvas(original);
    if (isCutOut(px)) throw new Error('its background is already transparent');
    const remote = await askBackgroundRemover(original);
    if (remote) ({ ctx, px } = await toCanvas(remote));
    else if (!removePlainBackground(px)) {
      throw new Error('its background is not a plain colour. Start BackgroundRemover and try again (see the README)');
    }
    const crop = visibleBounds(px);
    if (!crop) throw new Error('nothing was left of it');
    const natural = { w: px.width, h: px.height };
    ctx.canvas.width = crop.w; ctx.canvas.height = crop.h;
    ctx.putImageData(px, -crop.x, -crop.y);

    // The image may have been moved, replaced by undo, or deleted in the meantime.
    const d = state.decor.find((x) => x.id === id);
    if (!d || d.src !== src) { showStatus(''); return; }
    Object.assign(d, croppedPlacement(d, natural, crop), { src: ctx.canvas.toDataURL('image/png'), natural: { w: crop.w, h: crop.h } });
    restyleOnly();
    refreshList();
    checkpoint();
    showStatus(`Cut out ${name}${remote ? ' with BackgroundRemover' : ''}`);
  } catch (e) {
    showStatus('');
    showError(`Could not cut out ${name}: ${errorText(e)}.`);
  } finally {
    cutting.delete(id);
  }
}

export function deleteDecor(id: string): void {
  const i = state.decor.findIndex((x) => x.id === id);
  if (i < 0) return;
  state.decor.splice(i, 1);
  if (session.selectedDecorId === id) session.selectedDecorId = null;
  restyleOnly();
  refreshList();
}

export function selectDecor(id: string | null): void {
  session.selectedDecorId = id;
  // The editor's onSelect refreshes the list when the selection really changes.
  session.decorEditor?.select(id);
  refreshList();
}
