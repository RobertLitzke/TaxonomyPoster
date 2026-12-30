// Saved layouts in the repo's local/ folder, through the endpoints that
// local-folder.mjs adds to `npm run dev` and `npm run preview`. A static build has
// no such server, so `writable` stays false there and the File menu offers downloads only.

import { layoutJson } from '../render/export';
import { errorText, showError, showStatus } from '../ui/errors';
import { markSaved } from './history';
import { savedLayoutMeta, session, state } from './state';

export interface SavedLayout {
  name: string;
  modified: string;
}

let writable = false;

/** Whether the open poster's layout can be saved in local/. */
export const canSaveLocal = () => writable && state.dataset !== null;

/** Ask once, at boot, whether there is a server that can save. */
export async function probeLocalFolder(): Promise<void> {
  try {
    const r = await fetch('local/status');
    writable = r.ok && (await r.json() as { writable?: boolean }).writable === true;
  } catch { writable = false; }
}

const layoutUrl = (poster: string, name = '') =>
  `local/layouts/${encodeURIComponent(poster)}/${name ? `${encodeURIComponent(name)}.json` : ''}`;

/** The server's own explanation of a failure, or its status. */
async function failure(r: Response): Promise<string> {
  try { return (await r.json() as { error?: string }).error ?? `HTTP ${r.status}`; } catch { return `HTTP ${r.status}`; }
}

let saved: SavedLayout[] = [];

/** Refresh the File menu's list of layouts saved for the current poster. */
export async function refreshSavedLayouts(): Promise<void> {
  const poster = state.dataset?.entry.id;
  let list: SavedLayout[] = [];
  if (writable && poster) {
    try {
      const r = await fetch(layoutUrl(poster));
      if (r.ok) list = await r.json() as SavedLayout[];
    } catch { /* the list is a convenience; saving reports its own errors */ }
  }
  if (poster !== state.dataset?.entry.id) return;   // switched while loading
  saved = list;
  session.controls?.setSavedLayouts({ writable, names: list.map((l) => l.name) });
}

/** Save the current layout under local/layouts/<poster>/<name>.json. Returns
 *  whether it was saved, and why not when there is something to say. */
export async function saveLayoutToLocal(rawName: string): Promise<{ saved: boolean; problem?: string }> {
  const result = session.lastResult;
  const poster = state.dataset?.entry.id;
  const name = rawName.trim();
  if (!result || !poster) return { saved: false, problem: 'There is no poster open to save.' };
  if (!name) return { saved: false, problem: 'Give the layout a name first.' };
  // The disk may be case-insensitive, so "Final" would replace "final".
  const clash = saved.find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (clash && !confirm(`Replace the saved layout “${clash.name}”?`)) return { saved: false };
  try {
    const r = await fetch(layoutUrl(poster, name), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: layoutJson(result, savedLayoutMeta()),
    });
    if (r.status === 404) throw new Error('use letters, digits, spaces, dots, dashes or brackets in the name');
    if (!r.ok) throw new Error(await failure(r));
    markSaved();
    showStatus(`Saved “${name}” to local/layouts/${poster}/.`);
    await refreshSavedLayouts();
    return { saved: true };
  } catch (e) {
    return { saved: false, problem: `Could not save “${name}”: ${errorText(e)}` };
  }
}

/** The text of one saved layout, or null after reporting why it could not be read. */
export async function readSavedLayout(name: string): Promise<string | null> {
  const poster = state.dataset?.entry.id;
  if (!poster || !name) return null;
  try {
    const r = await fetch(layoutUrl(poster, name));
    if (!r.ok) throw new Error(await failure(r));
    return await r.text();
  } catch (e) {
    showError(`Could not open “${name}”: ${errorText(e)}`);
    return null;
  }
}
