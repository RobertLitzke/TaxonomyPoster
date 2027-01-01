// Dataset loading: the manifest of available posters, and the on-disk file
// format that carries a tree plus the rank ladder it was built with.
//
// Two file shapes are supported. Schema 2 wraps the tree in provenance and a
// ladder; schema 1 is a bare TaxonNode, which is what taxonomy.na.json (the
// original bird build) still is and will stay. `parseDataset` normalises both,
// taking the ladder from the manifest entry when the file itself has none.

import type { LayoutStyle, Rank, TaxonNode, TitleConfig } from '../types';
import type { Frame } from '../interaction/frame';
import type { PerimeterOptions } from '../layout/perimeter';
import type { DrawnOptions } from '../layout/drawn';
import { BIRD_LADDER, isLeafNode, makeLadder, pluralLabel, type Ladder, type RankDef } from './ranks';

export interface TitleDefaults {
  title: string;
  subtitle?: string;
  region?: string;
  source?: string;
  show?: boolean;
  corner?: TitleConfig['corner'];
}

export type FillAlgorithm = 'compact' | 'classic' | 'perimeter' | 'drawn';

/** Singular/plural noun for what the poster counts ("species", "families"). */
export interface Unit {
  one: string;
  many: string;
}

export interface DatasetEntry {
  id: string;
  label: string;
  /** Data file, relative to local/data/. */
  file: string;
  /** Optional species list to seed the textarea; every leaf if absent. */
  preset?: string;
  /** Button text for "Load <…>". */
  exampleLabel?: string;
  defaultDepth?: Rank;
  unit?: Unit;
  title?: TitleDefaults;
  /** Ladder + roles. Required for schema-1 files, which carry none; for schema-2
   *  files this is a partial override, so a display choice like "colour by order,
   *  not by class" can be retuned without rebuilding the data. */
  meta?: LadderSpec;
  /** Display order for the first ring, and for any deeper siblings it names. */
  ringOrder?: string[];
  /** Per-dataset layout tweaks merged over DEFAULT_CONFIG. */
  layout?: { nodeScale?: number; hubRadius?: number; firstRing?: number; gapFrac?: number };
  /** Per-dataset Compact-fill tweaks merged over COMPACT_DEFAULTS. The defaults
   *  are tuned for the bird tree; a shallower ladder (whales run
   *  order -> family -> genus -> species) wants its first ring pushed further
   *  out or the artwork bunches up in the middle of the frame. */
  compact?: Record<string, number>;
  /** Show the scientific name beside the English name on every leaf. */
  leafScientific?: boolean;
  /** Layout this poster opens with; hub-and-spoke unless set. */
  layoutStyle?: LayoutStyle;
  /** Fill algorithm this poster opens with, and its options. */
  fillAlgorithm?: FillAlgorithm;
  perimeter?: Partial<PerimeterOptions>;
  drawn?: Partial<DrawnOptions>;
  /** Crop frame the poster opens with, in poster units. */
  frame?: Frame;
}

export interface LadderSpec {
  /** Omit to keep the ladder the data file was built with and override only roles. */
  ladder?: RankDef[];
  roles?: Partial<Omit<Ladder, 'ranks' | 'index'>>;
}

export interface DatasetManifest {
  version: number;
  default: string;
  datasets: DatasetEntry[];
}

/** Everything the app needs about the loaded dataset. */
export interface Dataset {
  entry: DatasetEntry;
  tree: TaxonNode;
  ladder: Ladder;
  unit: Unit;
  title: TitleDefaults;
  defaultDepth: Rank;
  ringOrder: string[];
  source?: string;
}

interface Schema2File {
  schema: number;
  meta: {
    id?: string;
    title?: string;
    source?: string;
    sourceUrl?: string;
    retrieved?: string;
    region?: { id?: string; label?: string };
    ladder: RankDef[];
    roles?: Partial<Omit<Ladder, 'ranks' | 'index'>>;
    unit?: Unit;
    defaultDepth?: Rank;
    ringOrder?: string[];
  };
  tree: TaxonNode;
}

function isSchema2(raw: unknown): raw is Schema2File {
  return !!raw && typeof raw === 'object' && 'tree' in raw && 'meta' in raw;
}

/** The bird dataset's ladder, used when a schema-1 file arrives without one. */
const BIRD_META: LadderSpec = {
  ladder: BIRD_LADDER.ranks,
  roles: {
    hub: BIRD_LADDER.hub,
    leaf: BIRD_LADDER.leaf,
    colorRoots: BIRD_LADDER.colorRoots,
    blob: BIRD_LADDER.blob,
    italic: BIRD_LADDER.italic,
    linkWidth: BIRD_LADDER.linkWidth,
  },
};

/**
 * Normalise a fetched data file against its manifest entry.
 * The manifest wins over the file, so display choices (ring order, titles) can
 * be tuned without rebuilding the data.
 */
export function parseDataset(raw: unknown, entry: DatasetEntry): Dataset {
  const wrapped = isSchema2(raw);
  const fileMeta = wrapped ? raw.meta : undefined;
  // The manifest overrides the file, field by field, so an entry can retune one
  // role without restating the whole ladder.
  const base: LadderSpec = fileMeta
    ? { ladder: fileMeta.ladder, roles: fileMeta.roles }
    : BIRD_META;
  const ranks = entry.meta?.ladder ?? base.ladder ?? BIRD_META.ladder!;
  const roles = { ...(base.roles ?? {}), ...(entry.meta?.roles ?? {}) };

  const ladder = makeLadder({ ranks, ...roles });
  const tree = wrapped ? raw.tree : (raw as TaxonNode);
  const source = entry.title?.source ?? fileMeta?.source;

  return {
    entry,
    tree,
    ladder,
    unit: entry.unit ?? fileMeta?.unit ?? { one: ladder.leaf, many: pluralLabel(ladder.leaf) },
    title: {
      title: entry.title?.title ?? fileMeta?.title ?? entry.label,
      subtitle: entry.title?.subtitle ?? '',
      region: entry.title?.region ?? fileMeta?.region?.label ?? '',
      source: source ?? '',
      show: entry.title?.show ?? false,
      corner: entry.title?.corner ?? 'bottom-left',
    },
    defaultDepth: entry.defaultDepth ?? fileMeta?.defaultDepth ?? ladder.leaf,
    ringOrder: entry.ringOrder ?? fileMeta?.ringOrder ?? [],
    source,
  };
}

/** Every leaf name in the tree — the fallback when a dataset ships no preset. */
export function allLeafNames(tree: TaxonNode, leafRank: string): string[] {
  const out: string[] = [];
  const walk = (n: TaxonNode) => {
    if (isLeafNode(n, leafRank)) { out.push(n.name); return; }
    n.children!.forEach(walk);
  };
  walk(tree);
  return out;
}
