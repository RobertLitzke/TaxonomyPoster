// Decorative images from the app's side: adding files (picked or dropped), and
// the panel's per-image edits. The on-canvas editor is interaction/decor.ts.

import { applyDecorOpacity, loadDecorFile, nextDecorId, type DecorImage } from '../render/decor';
import { showError, errorText } from '../ui/errors';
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
