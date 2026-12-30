// Which poster is loaded: the list in local/posters.json, fetching and installing a
// dataset, switching between them, and opening a taxonomy file from disk.

import { parseDataset, allLeafNames, type Dataset, type DatasetEntry, type DatasetManifest } from '../taxonomy/dataset';
import { assertLadderCovers, setLadder } from '../taxonomy/ranks';
import { showError, errorText } from '../ui/errors';
import type { Frame } from '../interaction/frame';
import { hasEdits } from './history';
import { refreshSavedLayouts } from './localFolder';
import { render } from './poster';
import { session, state } from './state';

const DATA_DIR = 'local/data/';
const MANIFEST_URL = 'local/posters.json';
/** Remembers the last poster across reloads; overridden by ?dataset=<id>. */
const DATASET_STORAGE_KEY = 'taxonomyposter.dataset';
const DEFAULT_SOURCE = 'GBIF Backbone Taxonomy';

/** Fetch a data file as text, failing with a readable message on a bad status. */
async function fetchText(url: string): Promise<string> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not load ${url} (HTTP ${r.status}).`);
  return r.text();
}

/** Fetch and parse a JSON data file. A dev server answers a missing file with its
 *  HTML page and a 200, so a parse failure is reported as a missing file. */
async function fetchJson<T>(url: string): Promise<T> {
  const text = await fetchText(url);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`Could not load ${url}: the server did not return JSON (is the file missing?).`);
  }
}

/** localStorage, but blocked storage (some private modes) reads as empty
 *  instead of throwing. */
function readStored(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStored(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* not remembered; harmless */ }
}

/** The poster list. No list is a normal state, a fresh clone with nothing in
 *  local/ yet: a 404, or the HTML page some static hosts answer with instead. */
export async function fetchManifest(): Promise<DatasetManifest> {
  const none: DatasetManifest = { version: 1, default: '', datasets: [] };
  const r = await fetch(MANIFEST_URL);
  if (r.status === 404) return none;
  if (!r.ok) throw new Error(`Could not load ${MANIFEST_URL} (HTTP ${r.status}).`);
  const text = await r.text();
  if (text.trimStart().startsWith('<')) return none;
  let m: DatasetManifest;
  try { m = JSON.parse(text) as DatasetManifest; } catch (e) { throw new Error(`${MANIFEST_URL} is not valid JSON: ${errorText(e)}`); }
  if (!Array.isArray(m.datasets)) throw new Error(`${MANIFEST_URL} has no "datasets" list.`);
  return m;
}

/** Taxonomy files opened from disk this session, by poster id. Their entries have
 *  no file to fetch. */
const opened = new Map<string, unknown>();

/** Which poster to open: an explicit URL param, then the last one used, then the
 *  manifest default. */
export function initialDatasetId(manifest: DatasetManifest): string {
  const known = new Set(manifest.datasets.map((d) => d.id));
  const wanted = new URLSearchParams(location.search).get('dataset') ?? readStored(DATASET_STORAGE_KEY);
  return wanted && known.has(wanted) ? wanted : manifest.default;
}

/**
 * Fetch one dataset and install it: its rank ladder becomes the app-wide ladder
 * (see taxonomy/ranks.ts), and its title/unit/depth defaults replace the previous
 * poster's. Must run before anything reads a rank. Every file is fetched before
 * any state changes, so a failed load leaves the current poster intact.
 */
export async function loadDataset(entry: DatasetEntry): Promise<Dataset> {
  const raw = opened.get(entry.id) ?? await fetchJson<unknown>(`${DATA_DIR}${entry.file}`);
  const preset = entry.preset ? await fetchText(`${DATA_DIR}${entry.preset}`) : null;
  const dataset = parseDataset(raw, entry);
  setLadder(dataset.ladder);
  assertLadderCovers(dataset.tree);

  state.dataset = dataset;
  state.master = dataset.tree;
  // A dataset with no curated preset is already exactly the poster set, so seed
  // the box with everything in it.
  state.presetText = preset ?? allLeafNames(dataset.tree, dataset.ladder.leaf).join('\n');
  state.speciesText = state.presetText;
  state.depth = dataset.defaultDepth;
  state.titleCfg = { ...state.titleCfg, ...dataset.title };
  state.layoutStyle = entry.layoutStyle ?? 'radial';
  state.fillAlgorithm = entry.fillAlgorithm ?? 'compact';
  return dataset;
}

/** The crop frame a poster opens with. Entries give theirs in hub-and-spoke
 *  coordinates, so the top-down tree starts without one. */
export function openingFrame(entry: DatasetEntry | undefined): Frame | null {
  return entry?.frame && state.layoutStyle === 'radial' ? { ...entry.frame } : null;
}

/** Labels for the panel that name the loaded dataset. */
export function datasetLabels(ds: Dataset | null): { exampleLabel: string; sourceLabel: string } {
  if (!ds) return { exampleLabel: 'the full list', sourceLabel: 'no poster open' };
  return { exampleLabel: ds.entry.exampleLabel ?? ds.entry.label, sourceLabel: ds.source ?? DEFAULT_SOURCE };
}

/** Point the panel at the newly loaded dataset: labels, depth options, and the
 *  values loadDataset replaced. */
export function syncDatasetControls(ds: Dataset): void {
  const c = session.controls;
  if (!c) return;
  c.setDatasetLabels({ ...datasetLabels(ds), depth: state.depth });
  c.sync({
    datasetId: ds.entry.id,
    speciesText: state.speciesText,
    depth: state.depth,
    title: state.titleCfg,
    layoutStyle: state.layoutStyle,
    fillAlgorithm: state.fillAlgorithm,
  });
  void refreshSavedLayouts();
}

/**
 * Switch to another poster. Everything hand-tuned belongs to the old dataset —
 * positions, tilts, curve handles — so this is a full reset, confirmed first
 * whenever there is unsaved work on screen to lose.
 */
export async function switchDataset(id: string): Promise<void> {
  const entry = state.manifest.find((d) => d.id === id);
  const currentId = state.dataset?.entry.id ?? '';
  if (!entry || entry.id === currentId) return;
  if (hasEdits() && !confirm(`Switch to “${entry.label}”? Your unsaved edits to the current poster will be discarded.`)) {
    session.controls?.sync({ datasetId: currentId });
    return;
  }

  let dataset: Dataset;
  try {
    dataset = await loadDataset(entry);
  } catch (e) {
    session.controls?.sync({ datasetId: currentId });
    showError(`Could not open “${entry.label}”: ${errorText(e)}`);
    return;
  }
  if (!opened.has(entry.id)) writeStored(DATASET_STORAGE_KEY, entry.id);
  session.lastResult = null;
  session.view = null;
  state.frame = openingFrame(entry);

  // The panel was built against the first dataset, so relabel it: the depth
  // dropdown, the unit noun, the example button and the credit line all come
  // from the new dataset.
  syncDatasetControls(dataset);
  render();
}

/** Is this parsed JSON a taxonomy tree (either schema), rather than a saved layout? */
function isTaxonomy(raw: unknown): boolean {
  const tree = (raw as { tree?: unknown } | null)?.tree ?? raw;
  const t = tree as { name?: unknown; rank?: unknown; children?: unknown } | null;
  return !!t && typeof t === 'object' && typeof t.name === 'string' && typeof t.rank === 'string' && Array.isArray(t.children);
}

/**
 * Open a taxonomy file picked from disk as a poster of its own, for this session.
 * Returns false when the JSON is not a taxonomy, so the caller can try it as a layout.
 */
export async function openTaxonomy(raw: unknown, fileName: string): Promise<boolean> {
  if (!isTaxonomy(raw)) return false;
  const meta = (raw as { meta?: { title?: unknown } }).meta;
  const id = `opened-${fileName.replace(/\.json$/i, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'file'}`;
  const label = `${typeof meta?.title === 'string' && meta.title ? meta.title : fileName} (opened)`;
  const before = opened.get(id);
  const wasListed = state.manifest.some((d) => d.id === id);
  opened.set(id, raw);
  if (!wasListed) state.manifest = [...state.manifest, { id, label, file: '' }];
  session.controls?.setDatasets(state.manifest, state.dataset?.entry.id ?? '');
  // Opening the same file again means "read it again", which a switch would skip.
  const previous = state.dataset;
  if (previous?.entry.id === id) state.dataset = null;
  await switchDataset(id);
  if (!state.dataset && previous) {   // declined or failed: the old reading stays on screen
    state.dataset = previous;
    if (before) opened.set(id, before);
    session.controls?.sync({ datasetId: id });
    return true;
  }
  if ((state.dataset as Dataset | null)?.entry.id !== id) {   // likewise, with another poster on screen
    if (before) opened.set(id, before); else opened.delete(id);
    if (!wasListed) state.manifest = state.manifest.filter((d) => d.id !== id);
    session.controls?.setDatasets(state.manifest, state.dataset?.entry.id ?? '');
  }
  return true;
}
