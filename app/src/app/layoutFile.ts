// Saving and loading a hand-tuned layout as JSON.

import { exportJson, importJson } from '../render/export';
import { insertSuperfamilies, reconcileLayout } from '../layout/reconcile';
import { paletteById } from '../render/palette';
import { ladder, setLadder } from '../taxonomy/ranks';
import { parseSpeciesList } from '../taxonomy/resolver';
import { countLeaves } from '../util/layout-tree';
import { showError, errorText } from '../ui/errors';
import { loadDataset, syncDatasetControls } from './datasets';
import { hasEdits, markSaved, markUnsaved } from './history';
import { refreshSavedLayouts } from './localFolder';
import { renderFrom } from './poster';
import { applySavedMeta, controlValues, savedLayoutMeta, session, state, type SavedMeta } from './state';

/** Download the current layout with every saved setting. */
export function exportLayoutJson(): void {
  const result = session.lastResult;
  if (!result) return;
  exportJson(result, savedLayoutMeta());
  markSaved();
}

/** Load a previously-exported layout JSON, restoring its render settings and
 *  positions verbatim (no re-layout). Replaces the current poster. When
 *  `reconcile` is set, the loaded layout is instead corrected against the current
 *  species list: birds missing from the layout are added (parked outside the
 *  frame) and birds not in the list are removed — every kept node stays put.
 *  Returns whether the layout is now on screen. */
export async function loadJson(text: string, reconcile = false): Promise<boolean> {
  const ladderBefore = ladder();
  let imported: ReturnType<typeof importJson>;
  try {
    imported = importJson(text);
  } catch (e) {
    showError(`Could not load layout JSON: ${errorText(e)}`);
    return false;
  }
  if (hasEdits() && !confirm('Open this layout? Your unsaved edits to the current poster will be discarded.')) {
    setLadder(ladderBefore);
    return false;
  }
  const { result } = imported;
  const meta: SavedMeta = imported.meta;

  // A saved layout belongs to a poster, and importJson has already installed the
  // ladder it was built with. Load that poster's dataset too, or `state.master`
  // still points at whatever was on screen before — which would make Reconcile
  // check a bird layout against, say, the whale tree. Saves made before datasets
  // existed carry no id and are always bird layouts.
  const savedId = meta.dataset?.id ?? state.manifest.find((d) => d.file === 'taxonomy.na.json')?.id;
  let missingPoster = false;
  if (savedId && savedId !== state.dataset?.entry.id) {
    const entry = state.manifest.find((d) => d.id === savedId);
    if (entry) {
      try {
        const ds = await loadDataset(entry);
        syncDatasetControls(ds);
      } catch (e) {
        setLadder(ladderBefore);
        showError(`Could not load layout JSON: its poster “${entry.label}” failed to load. ${errorText(e)}`);
        return false;
      }
      // loadDataset installs the dataset's ladder; the layout's own ladder wins.
      setLadder(imported.ladder);
    } else {
      missingPoster = true;
    }
  }
  if (missingPoster || !savedId) {
    // The layout still draws from its own nodes, but there is no species list or
    // taxonomy behind it, and the poster that was open is not its poster.
    state.dataset = null;
    state.master = null;
    void refreshSavedLayouts();
    showError(`This layout belongs to a poster${savedId ? ` (“${savedId}”)` : ''} that is not in local/, so its species list, Render and Reconcile are unavailable. Dragging, styling and export work.`);
  }

  // Splice in the superfamily tier for pre-superfamily saves, without disturbing
  // any already-positioned node (no-op once the save already has superfamilies).
  // Bird-specific by nature — only the AOS ladder has a superfamily rank at all.
  if (state.master && ladder().index.superfamily !== undefined) {
    insertSuperfamilies(result, state.master);
  }
  applySavedMeta(meta);
  session.selectedDecorId = null;
  const controls = session.controls;
  controls?.sync(controlValues());

  // Reconcile the loaded layout against the current species list, if requested.
  let recon: ReturnType<typeof reconcileLayout> | null = null;
  if (reconcile && state.master) {
    const names = parseSpeciesList(state.speciesText);
    recon = reconcileLayout(result, state.master, names, state.frame, state.foldMonotypic);
  }
  session.lastResult = result;
  session.view = null;
  renderFrom(result, paletteById(state.paletteId));
  controls?.showWarnings(countLeaves(result), recon?.notFound ?? [], state.dataset?.unit.many);
  controls?.setDecorList(state.decor, session.selectedDecorId);
  if (recon) {
    if (recon.added || recon.removed) markUnsaved();
    alert(
      `Reconciled to the species list:\n` +
      `  + ${recon.added} added (parked just outside the frame — drag them in)\n` +
      `  − ${recon.removed} removed\n` +
      (recon.notFound.length ? `  ! ${recon.notFound.length} list name(s) not found in the taxonomy` : `  ✓ every list name resolved`),
    );
  }
  return true;
}
