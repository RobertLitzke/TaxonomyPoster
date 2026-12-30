// The bar across the top: the File menu, the poster picker, the four stages of making
// a poster, undo and redo, and help. Choosing a stage shows its settings in the sidebar.

import type { DatasetEntry } from '../taxonomy/dataset';
import { helpDialog, saveDialog } from './dialogs';
import { button, selectInput, setOptions } from './widgets';

export const STAGES = [
  ['species', 'Species'], ['arrange', 'Arrange'], ['style', 'Style'], ['print', 'Print'],
] as const;
export type StageId = typeof STAGES[number][0];
export const panelId = (stage: StageId) => `panel-${stage}`;
const tabId = (stage: StageId) => `tab-${stage}`;

export interface ToolbarCallbacks {
  onDatasetChange: (id: string) => void;
  /** A taxonomy or layout JSON picked from disk. */
  onOpenFile: (file: File, reconcile: boolean) => void;
  /** Open a layout saved in local/ (false if it did not open), or save the one on
   *  screen there. */
  onOpenSaved: (name: string, reconcile: boolean) => Promise<boolean>;
  onSaveLocal: (name: string) => Promise<{ saved: boolean; problem?: string }>;
  onExportJson: () => void;
  onExport: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const ICONS = {
  undo: 'M6 3 2.5 6.5 6 10M2.5 6.5H10a3.5 3.5 0 0 1 0 7H6',
  redo: 'M10 3l3.5 3.5L10 10M13.5 6.5H6a3.5 3.5 0 0 0 0 7h4',
};

function iconButton(icon: keyof typeof ICONS, label: string, hint: string, onClick: () => void): HTMLButtonElement {
  const b = button('', 'ghost icon', onClick);
  b.innerHTML = `<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[icon]}"/></svg>`;
  b.setAttribute('aria-label', label);
  b.title = `${label} (${hint})`;
  return b;
}

/** Move focus along a row or column of controls. Returns false for other keys. */
function rove(ev: KeyboardEvent, items: HTMLElement[], prev: string, next: string): boolean {
  const i = items.indexOf(document.activeElement as HTMLElement);
  const n = items.length;
  const to = ev.key === next ? (i + 1) % n
    : ev.key === prev ? (i <= 0 ? n - 1 : i - 1)
      : ev.key === 'Home' ? 0
        : ev.key === 'End' ? n - 1 : -1;
  if (to < 0 || !n) return false;
  ev.preventDefault();
  ev.stopPropagation();   // the same keys rotate the label selected on the poster
  items[to].focus();
  return true;
}

export function buildToolbar(
  mount: HTMLElement,
  init: { datasets: DatasetEntry[]; datasetId: string },
  cb: ToolbarCallbacks,
  onStage: (stage: StageId) => void,
) {
  mount.innerHTML = '';
  let reconcile = false;
  let writable = false;
  let saved: string[] = [];
  let status = { canUndo: false, canRedo: false, hasPoster: false, canSave: false };
  /** The layout last opened or saved, offered as the name to save under. */
  let layoutName = '';
  let poster = init.datasetId;

  const left = document.createElement('div');
  left.className = 'bar-left';
  const title = document.createElement('h1');
  title.textContent = 'Taxonomy Poster';
  left.appendChild(title);

  // --- File menu -------------------------------------------------------------
  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = 'application/json,.json';
  fileInput.hidden = true;
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';   // allow re-opening the same file
    if (!file) return;
    layoutName = '';
    cb.onOpenFile(file, reconcile);
  });

  const askName = saveDialog(async (name) => {
    const outcome = await cb.onSaveLocal(name);
    if (outcome.saved) layoutName = name.trim();
    return outcome;
  });

  const wrap = document.createElement('div');
  wrap.className = 'menu-wrap';
  const fileBtn = button('File', 'ghost', () => (menu.hidden ? openMenu() : closeMenu()));
  fileBtn.setAttribute('aria-haspopup', 'menu');
  fileBtn.setAttribute('aria-expanded', 'false');
  fileBtn.setAttribute('aria-controls', 'file-menu');
  const menu = document.createElement('div');
  menu.id = 'file-menu';
  menu.className = 'menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'File');
  menu.hidden = true;
  wrap.append(fileBtn, menu);

  const menuItems = () => [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const closeMenu = (refocus = true) => {
    if (menu.hidden) return;
    menu.hidden = true;
    fileBtn.setAttribute('aria-expanded', 'false');
    if (refocus) fileBtn.focus();
  };
  const item = (label: string, enabled: boolean, onClick: () => void, key = ''): HTMLButtonElement => {
    const b = button(label, '', () => { if (b.getAttribute('role') === 'menuitem') closeMenu(); onClick(); });
    b.className = 'menu-item';
    b.setAttribute('role', 'menuitem');
    b.tabIndex = -1;
    b.disabled = !enabled;
    if (key) {
      const k = document.createElement('span');
      k.className = 'menu-key';
      k.setAttribute('aria-hidden', 'true');
      k.textContent = key;
      b.appendChild(k);
      b.setAttribute('aria-keyshortcuts', key.replace('Ctrl', 'Control'));
    }
    return b;
  };
  const divider = () => {
    const d = document.createElement('div');
    d.className = 'menu-divider';
    d.setAttribute('role', 'separator');
    return d;
  };

  /** Fill the menu for the moment it opens, so nothing in it can be out of date. */
  const fillMenu = () => {
    const open = item('Open file…', true, () => fileInput.click());
    open.title = 'A taxonomy file built by taxonomy-data, or a layout JSON';
    // Toggling leaves the menu open: the layout it applies to is chosen next.
    const check = item('Reconcile layouts to the species list', true, () => {
      reconcile = !reconcile;
      check.setAttribute('aria-checked', String(reconcile));
    });
    check.setAttribute('role', 'menuitemcheckbox');
    check.setAttribute('aria-checked', String(reconcile));
    check.title = 'When a layout opens, add the names it lacks beside the frame and remove the ones not in the list';
    menu.replaceChildren(open, check);
    if (writable && poster) {
      const list = document.createElement('div');
      list.className = 'menu-list';
      list.setAttribute('role', 'group');
      const head = document.createElement('div');
      head.className = 'menu-title';
      head.id = 'saved-layouts-title';
      head.textContent = 'Saved layouts';
      list.setAttribute('aria-labelledby', head.id);
      for (const name of saved) {
        list.appendChild(item(name, true, async () => { if (await cb.onOpenSaved(name, reconcile)) layoutName = name; }));
      }
      if (!saved.length) {
        const none = document.createElement('div');
        none.className = 'menu-none';
        none.textContent = 'None for this poster yet';
        list.appendChild(none);
      }
      menu.append(divider(), head, list);
    }
    menu.appendChild(divider());
    if (writable) menu.appendChild(item('Save layout…', status.canSave, () => askName(layoutName), 'Ctrl+S'));
    menu.append(
      item('Download layout JSON', status.hasPoster, cb.onExportJson, status.canSave || !status.hasPoster ? '' : 'Ctrl+S'),
      item('Export SVG', status.hasPoster, cb.onExport),
    );
  };
  const openMenu = () => {
    fillMenu();
    menu.hidden = false;
    fileBtn.setAttribute('aria-expanded', 'true');
    menuItems()[0]?.focus();
  };
  fileBtn.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' || !menu.hidden) return;
    ev.preventDefault();
    ev.stopPropagation();
    openMenu();
  });
  menu.addEventListener('keydown', (ev) => {
    if (rove(ev, menuItems(), 'ArrowUp', 'ArrowDown')) return;
    if (ev.key === 'Escape') { ev.stopPropagation(); closeMenu(); } else if (ev.key === 'Tab') closeMenu();
    else if (/^(Arrow|Delete|Backspace)/.test(ev.key)) ev.stopPropagation();
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!menu.hidden && !wrap.contains(ev.target as Node)) closeMenu(false);
  }, true);

  // --- poster picker -----------------------------------------------------------
  const dsSel = selectInput(init.datasets.map((d) => [d.id, d.label]), init.datasetId, left, { id: 'dataset' });
  dsSel.setAttribute('aria-label', 'Poster');
  dsSel.title = 'Poster';
  dsSel.addEventListener('change', () => { cb.onDatasetChange(dsSel.value); });
  dsSel.hidden = !init.datasets.length;
  left.insertBefore(wrap, dsSel);
  left.appendChild(fileInput);

  // --- stages ------------------------------------------------------------------
  const tabs = document.createElement('div');
  tabs.className = 'stages';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Stages');
  const tabBtns = STAGES.map(([id, label]) => {
    const b = button(label, '', () => showStage(id));
    b.className = 'stage-tab';
    b.id = tabId(id);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-controls', panelId(id));
    tabs.appendChild(b);
    return b;
  });
  tabs.addEventListener('keydown', (ev) => {
    if (rove(ev, tabBtns, 'ArrowLeft', 'ArrowRight')) (document.activeElement as HTMLElement).click();
  });
  const showStage = (stage: StageId) => {
    STAGES.forEach(([id], i) => {
      tabBtns[i].setAttribute('aria-selected', String(id === stage));
      tabBtns[i].tabIndex = id === stage ? 0 : -1;
    });
    onStage(stage);
  };
  /** Names the poster could not place, counted on the tab that lists them. */
  const badge = document.createElement('span');
  badge.className = 'stage-badge';
  badge.hidden = true;
  tabBtns[0].appendChild(badge);

  // --- undo, redo, help --------------------------------------------------------
  const right = document.createElement('div');
  right.className = 'bar-right';
  const undoBtn = iconButton('undo', 'Undo', 'Ctrl+Z', cb.onUndo);
  const redoBtn = iconButton('redo', 'Redo', 'Ctrl+Y', cb.onRedo);
  const openHelp = helpDialog();
  const helpBtn = button('Keyboard and mouse', 'ghost', openHelp);
  helpBtn.classList.add('help-open');
  helpBtn.setAttribute('aria-label', 'Keyboard and mouse');
  helpBtn.setAttribute('aria-haspopup', 'dialog');
  right.append(undoBtn, redoBtn, helpBtn);

  mount.append(left, tabs, right);

  window.addEventListener('keydown', (ev) => {
    if (!(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey || ev.key.toLowerCase() !== 's') return;
    ev.preventDefault();   // never the browser's "save page"
    closeMenu();
    if (status.canSave) askName(layoutName);
    else if (status.hasPoster) cb.onExportJson();
  });

  const setStatus = (s: Partial<typeof status>) => {
    status = { ...status, ...s };
    undoBtn.disabled = !status.canUndo;
    redoBtn.disabled = !status.canRedo;
  };
  setStatus({});

  return {
    showStage,
    setStatus,
    openFile: () => fileInput.click(),
    selectDataset(id: string) {
      dsSel.value = id;   // blank when the open layout has no poster here
      if (id !== poster) layoutName = '';
      poster = id;
    },
    setDatasets(datasets: DatasetEntry[], selected: string) {
      setOptions(dsSel, datasets.map((d) => [d.id, d.label]), selected);
      dsSel.value = selected;
      dsSel.hidden = !datasets.length;
    },
    setSavedLayouts(d: { writable: boolean; names: string[] }) {
      writable = d.writable;
      saved = d.names;
    },
    setUnresolved(count: number) {
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const text = `${count} name${count === 1 ? '' : 's'} not placed`;
      badge.title = text;
      badge.setAttribute('aria-label', text);
    },
  };
}
