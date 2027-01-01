import type { LayoutLink, LayoutNode, LayoutResult, TaxonNode } from '../types';
import { isColorRoot as rankIsColorRoot, ladder } from '../taxonomy/ranks';
import type { Palette } from '../render/palette';
import { adjustHsl, colorDistance, shade, tint } from '../render/palette';
import { clampToGamut } from '../render/cmyk';
import { circleLabelText, fitCircleLabel } from '../render/labels';
import { spreadLabels } from './spread';
import { inSequence, singlesInMiddle } from './tree';

/** Intermediate (non-leaf, below order) nodes show their name in-circle; report
 *  whether a node is one of those so radius and render stay in agreement. */
export function showsInCircleName(node: TaxonNode, depth: number): boolean {
  return depth >= 2 && !!node.children && node.children.length > 0;
}

export interface LayoutConfig {
  width: number;
  height: number;
  hubRadius: number;
  firstRing: number;   // radius of the order ring
  outerRing: number;   // radius of the deepest ring
  gapFrac: number;     // fraction of a span reserved as gaps between siblings
  minNodeR: number;
  maxNodeR: number;
  nodeScale: number;   // sqrt(count) -> radius
}

export const DEFAULT_CONFIG: LayoutConfig = {
  width: 1600,
  height: 1240,
  hubRadius: 60,
  firstRing: 242,
  outerRing: 432,
  gapFrac: 0.26,
  minNodeR: 7,
  maxNodeR: 58,
  nodeScale: 2.9,
};

// How strongly order wedges follow species count vs. an equal share.
const ORDER_SPECIES_WEIGHT = 0.76;
// Alternating radial offset applied to leaf nodes in busy fans (reduces label pileup).
const LEAF_STAGGER = 28;

interface Interim {
  node: TaxonNode;
  leaves: number;
  depth: number;
  a0: number;
  a1: number;
  angle: number;
  children: Interim[];
}

function buildInterim(node: TaxonNode, depth: number, ringOrder?: string[]): Interim {
  const taxa = node.children ?? [];
  const named = taxa.some((t) => ringOrder?.includes(t.name));
  const fan = !depth ? taxa : named ? inSequence(taxa, ringOrder) : singlesInMiddle(taxa);
  const children = fan.map((c) => buildInterim(c, depth + 1, ringOrder));
  const leaves = children.length ? children.reduce((s, c) => s + c.leaves, 0) : 1;
  return { node, depth, leaves, a0: 0, a1: 0, angle: 0, children };
}

// Partition each node's angular span among its children in proportion to leaf
// count, reserving a gap between siblings so clusters read as separate fans.
function assignAngles(it: Interim, a0: number, a1: number, gapFrac: number): void {
  it.a0 = a0; it.a1 = a1; it.angle = (a0 + a1) / 2;
  const kids = it.children;
  if (!kids.length) return;

  const span = a1 - a0;
  const gaps = kids.length > 1 ? kids.length : 0;
  const gap = gaps ? (span * gapFrac) / gaps : 0;
  const usable = span - gap * gaps;

  // Orders (partitioning the hub) are sized by species count, blended with an
  // equal share so small orders still get breathing room. Deeper levels split
  // evenly by leaf count for tidy, readable fans.
  const n = kids.length;
  const isOrderLevel = it.depth === 0;
  const totalCount = kids.reduce((s, c) => s + Math.max(1, c.node.count), 0) || 1;
  const totalLeaves = kids.reduce((s, c) => s + c.leaves, 0) || 1;
  const shareOf = (c: Interim): number =>
    isOrderLevel
      ? ORDER_SPECIES_WEIGHT * (Math.max(1, c.node.count) / totalCount) + (1 - ORDER_SPECIES_WEIGHT) * (1 / n)
      : c.leaves / totalLeaves;

  let cursor = a0 + gap / 2;
  for (const c of kids) {
    const w = usable * shareOf(c);
    assignAngles(c, cursor, cursor + w, gapFrac);
    cursor += w + gap;
  }
}

function maxDepth(it: Interim): number {
  return it.children.reduce((m, c) => Math.max(m, maxDepth(c)), it.depth);
}

export interface LayoutOptions {
  /** Render intermediate names as wrapped text (small circle) instead of a
   *  fitted circle, so they take much less space. */
  intermediateTextStyle?: boolean;
  /** Neighbor-aware coloring options resolved after layout (see {@link applyColoring}). */
  color?: ColorOpts;
  /** Display sequence for the first ring, coarse to fine (see {@link orderOrders}), and
   *  for any deeper siblings it names.
   *  Supplied per dataset; falls back to the curated bird sequence. */
  ringOrder?: string[];
  /** Leaves carry both names, so their labels are longer. */
  leafScientific?: boolean;
}

/** Neighbor-aware color settings. All three are resolved by {@link applyColoring}
 *  over an already-positioned layout, so any of them can change via the no-relayout
 *  recolor path (drags/tilts/curves survive). */
export interface ColorOpts {
  /** Reassign the palette's hues so ring-adjacent orders get the most-different ones. */
  contrastOrders?: boolean;
  /** Give each family within an order a bounded hue variation (max local contrast). */
  familyColors?: boolean;
  /** Root→leaf fade strength, 0 (flat) .. 1 (strong). */
  depthFade?: number;
  /** Bumped by "Recompute colors" — reseeds the contrast solver's restarts so a
   *  new (still deterministic, still savable) arrangement comes out each press. */
  colorSeed?: number;
  /** Pull every resolved color inside the coated-CMYK gamut, so the screen shows
   *  what a four-color press can actually reach instead of a color that will
   *  shift on output. Applied last, after fade and hue variation. */
  cmykSafe?: boolean;
}

const DEFAULT_COLOR_OPTS: Required<ColorOpts> = { contrastOrders: true, familyColors: false, depthFade: 0.6, colorSeed: 0, cmykSafe: false };

/** Climb to the node's COLOR ROOT — the nearest ancestor-or-self that owns a base
 *  hue. For birds that is a `superfamily` if the node is inside one, else the
 *  enclosing `order`; which ranks qualify comes from the dataset's ladder.
 *  (null only above the first ring, i.e. at the hub.) */
function colorRootOf(n: LayoutNode): LayoutNode | null {
  let cur: LayoutNode | undefined = n;
  while (cur && !rankIsColorRoot(cur.rank, cur.depth)) cur = cur.parent;
  return cur ?? null;
}

/** Fill + stroke for a node given its branch hue and its depth BELOW the branch's
 *  color root (0 = the color root itself). Measuring from the color root — an order,
 *  or a passerine superfamily — means a superfamily reads as saturated as an order,
 *  with its families/genera/species fading from its own hue. */
function resolveNodeColor(relDepth: number, isHub: boolean, baseHue: string, palette: Palette, depthFade: number): { color: string; stroke: string } {
  if (isHub) return { color: palette.hub, stroke: shade(palette.hub, 0.2) };
  if (relDepth <= 0) return { color: baseHue, stroke: shade(baseHue, 0.28) };
  // Fade toward white with depth, scaled by the slider; slightly desaturate deeper
  // rings so leaves read paler while the color-root core stays saturated.
  const t = Math.min(0.86, depthFade * (0.73 + (relDepth - 1) * 0.27));
  const ds = -Math.min(0.4, depthFade * relDepth * 0.06);
  return { color: tint(adjustHsl(baseHue, { ds }), t), stroke: shade(baseHue, 0.2) };
}

/** Small deterministic PRNG so a given colorSeed always reproduces its arrangement
 *  (posters must reload identically) while a new seed genuinely reshuffles. */
function mulberry32(seed: number): () => number {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One distinct swatch a color root can own: a palette hue slot plus the rotation /
 *  lightness offset that separates repeated uses of that slot from each other. */
interface Swatch { slot: number; dh: number; dl: number; color: string; }

// Successive reuses of the same palette slot are pushed apart in hue and lightness,
// so two orders sharing slot 3 don't read as the same color.
const SLOT_VARIANTS: Array<{ dh: number; dl: number }> = [
  { dh: 0, dl: 0 },
  { dh: 15, dl: 0.06 },
  { dh: -16, dl: -0.05 },
  { dh: 27, dl: -0.03 },
  { dh: -27, dl: 0.04 },
];

/** Expand a palette's hue list into exactly `n` visually distinct swatches, cycling
 *  slots and applying a fresh {@link SLOT_VARIANTS} offset on each wrap. */
function buildSwatches(hues: string[], n: number): Swatch[] {
  const out: Swatch[] = [];
  for (let i = 0; i < n; i++) {
    const slot = i % hues.length;
    const v = SLOT_VARIANTS[Math.floor(i / hues.length) % SLOT_VARIANTS.length];
    out.push({ slot, dh: v.dh, dl: v.dl, color: adjustHsl(hues[slot], { dh: v.dh, dl: v.dl }) });
  }
  return out;
}

// Neighbours two steps around the ring still read as "near each other" on the
// poster, so they get a smaller but non-zero say in the cost.
const RING_NEIGHBOR_WEIGHTS = [1, 0.34];

/** Cost of a swatch pairing. Reciprocal (not linear) so the solver is dominated by
 *  its WORST neighbour pair: maximising the sum of distances happily tolerates a
 *  couple of near-identical neighbours as long as some other pair is extreme, which
 *  is exactly how runs of similar greens/tans survived the old solver. */
function pairCost(a: string, b: string): number {
  return 1 / (colorDistance(a, b) + 24);
}

/** Permute `swatches` onto the angle-ordered ring so neighbours (and near-neighbours)
 *  are as different as possible. Seeded random restarts + steepest-descent swaps;
 *  same seed → same result, new seed → a genuinely different arrangement. */
function solveOrderContrast(ringSize: number, swatches: Swatch[], seed: number): number[] {
  const N = ringSize;
  const identity = swatches.map((_, i) => i);
  if (N < 3) return identity;

  const cost = (perm: number[]): number => {
    let total = 0;
    for (let k = 0; k < RING_NEIGHBOR_WEIGHTS.length; k++) {
      const step = k + 1;
      const w = RING_NEIGHBOR_WEIGHTS[k];
      for (let i = 0; i < N; i++) {
        total += w * pairCost(swatches[perm[i]].color, swatches[perm[(i + step) % N]].color);
      }
    }
    return total;
  };

  // Only edges touching i or j change under a swap, so score those locally.
  const localCost = (perm: number[], i: number, j: number): number => {
    let total = 0;
    for (let k = 0; k < RING_NEIGHBOR_WEIGHTS.length; k++) {
      const step = k + 1;
      const w = RING_NEIGHBOR_WEIGHTS[k];
      for (const idx of [i, j]) {
        for (const other of [(idx + step) % N, (idx - step + N) % N]) {
          total += w * pairCost(swatches[perm[idx]].color, swatches[perm[other]].color);
        }
      }
    }
    return total;
  };

  const rand = mulberry32(seed * 2654435761 + 12345);
  let best: number[] | null = null;
  let bestCost = Infinity;

  const RESTARTS = 8;
  for (let r = 0; r < RESTARTS; r++) {
    const perm = identity.slice();
    if (r > 0) {
      for (let i = N - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [perm[i], perm[j]] = [perm[j], perm[i]];
      }
    }
    let improved = true;
    let guard = 0;
    while (improved && guard++ < 60) {
      improved = false;
      for (let i = 0; i < N; i++) {
        for (let j = i + 1; j < N; j++) {
          const before = localCost(perm, i, j);
          [perm[i], perm[j]] = [perm[j], perm[i]];
          if (localCost(perm, i, j) < before - 1e-12) improved = true;
          else [perm[i], perm[j]] = [perm[j], perm[i]]; // revert
        }
      }
    }
    const c = cost(perm);
    if (c < bestCost) { bestCost = c; best = perm; }
  }
  return best ?? identity;
}

/** Resolve every node/link color over an already-positioned layout. This is the
 *  single source of truth for coloring — used at layout time and by every
 *  recolor path (palette swap, toggles, slider, Recompute) — so it never moves a
 *  node. Reads only node angles + parent links, both present after layout.
 *
 *  Order hues: contrast-permuted (or the palette-stable per-order hueIndex when
 *  off). Family variation: each order's direct children (depth-2) get a bounded
 *  hue band, slot-interleaved so ADJACENT families sit at opposite ends of the
 *  band for max local contrast. Both survive palette swaps via stored ingredients
 *  (hueIndex + hueShift/lightJog). */
export function applyColoring(result: LayoutResult, palette: Palette, opts: ColorOpts = {}): void {
  const o = { ...DEFAULT_COLOR_OPTS, ...opts };
  const hues = palette.hues;
  const nodes = result.nodes;

  // 1–2. Base-hue assignment per COLOR ROOT. A color root owns a distinct palette
  //   hue and its subtree tints from it. Roots are every order (also the fallback
  //   hue for families not in a superfamily) plus every superfamily — so the big
  //   passerine clade reads as many distinctly-colored groups, like the other
  //   orders, instead of one. Pre-order keeps non-passerine orders on their
  //   familiar slots (superfamilies, nested under Passeriformes, take later ones).
  const isColorRoot = (n: LayoutNode): boolean => rankIsColorRoot(n.rank, n.depth);
  const roots = nodes.filter(isColorRoot);
  // The ring is ordered by ANGLE, not by taxonomic order, because "adjacent" means
  // adjacent on the poster — the two branches leaving the hub side by side.
  const ring = [...roots].sort((a, b) => a.angle - b.angle);
  const swatches = buildSwatches(hues, ring.length);
  const swatchOf = new Map<LayoutNode, Swatch>();
  if (o.contrastOrders && ring.length >= 3) {
    const perm = solveOrderContrast(ring.length, swatches, o.colorSeed!);
    ring.forEach((n, i) => swatchOf.set(n, swatches[perm[i]]));
  } else {
    ring.forEach((n, i) => swatchOf.set(n, swatches[i]));
  }

  // 3. Family variation band, grouped under each color root (a superfamily, or the
  //    order for families that aren't in one), ordered around the fan.
  const blobRank = ladder().blob;
  const shiftOf = new Map<LayoutNode, number>();
  const jogOf = new Map<LayoutNode, number>();
  // The band is the BLOB rank (family, in every dataset so far) — not simply
  // "direct child of a color root", because collapsing and monotypic folding
  // leave plenty of genera and species hanging straight off an order too.
  // A rank that is already a color root is skipped: it owns a hue outright.
  const familiesOf = new Map<LayoutNode, LayoutNode[]>();
  for (const n of nodes) {
    if (n.rank !== blobRank || isColorRoot(n)) continue;
    const root = colorRootOf(n);
    if (!root) continue;
    const list = familiesOf.get(root);
    if (list) list.push(n); else familiesOf.set(root, [n]);
  }
  for (const root of roots) {
    const families = (familiesOf.get(root) ?? []).sort((a, b) => a.angle - b.angle);
    const M = families.length;
    // Families vary AROUND their color root's own swatch, so the root's variant
    // offset has to be carried into their shift rather than replacing it.
    const base = swatchOf.get(root) ?? { slot: 0, dh: 0, dl: 0, color: hues[0] };
    families.forEach((fam, p) => {
      if (o.familyColors && M > 1) {
        const spread = Math.min(48, M * 10);
        // Interleave so neighbours land far apart: evens fill the low half, odds
        // the high half. Always a permutation of 0..M-1, and for odd M it is the
        // same order as the older (p * ceil(M/2)) % M, which repeated for even M.
        const half = Math.ceil(M / 2);
        const slot = p % 2 === 0 ? p / 2 : half + (p - 1) / 2;
        shiftOf.set(fam, base.dh - spread / 2 + slot * (spread / (M - 1)));
        jogOf.set(fam, base.dl + (p % 2 ? 1 : -1) * 0.04);
      } else {
        shiftOf.set(fam, base.dh);
        jogOf.set(fam, base.dl);
      }
    });
  }

  // 4–5. Propagate ingredients down (nodes are pre-order: parent before child), resolve color.
  //   hub (class) → no hue; a color root (order / superfamily) → its own assigned
  //   hue; family → its color root's hue + band shift; deeper ranks inherit their
  //   parent. Fade is measured from the color root, so a superfamily core stays
  //   as saturated as an order's.
  for (const n of nodes) {
    if (n.depth === 0) {
      n.hueIndex = -1; n.hueShift = 0; n.lightJog = 0;
    } else if (isColorRoot(n)) {
      const sw = swatchOf.get(n);
      n.hueIndex = sw?.slot ?? 0; n.hueShift = sw?.dh ?? 0; n.lightJog = sw?.dl ?? 0;
    } else if (shiftOf.has(n)) {
      n.hueIndex = n.parent?.hueIndex ?? 0;
      n.hueShift = shiftOf.get(n) ?? 0;
      n.lightJog = jogOf.get(n) ?? 0;
    } else {
      n.hueIndex = n.parent?.hueIndex ?? 0;
      n.hueShift = n.parent?.hueShift ?? 0;
      n.lightJog = n.parent?.lightJog ?? 0;
    }
    const rootHue = hues[(n.hueIndex >= 0 ? n.hueIndex : 0) % hues.length];
    const baseHue = adjustHsl(rootHue, { dh: n.hueShift ?? 0, dl: n.lightJog ?? 0 });
    n.hue = baseHue;
    const root = colorRootOf(n);
    const relDepth = root ? n.depth - root.depth : n.depth;
    const { color, stroke } = resolveNodeColor(relDepth, n.depth === 0, baseHue, palette, o.depthFade!);
    n.color = o.cmykSafe ? clampToGamut(color) : color;
    n.stroke = o.cmykSafe ? clampToGamut(stroke) : stroke;
  }

  // 6. Links inherit their child's (family) hue, solid as before.
  for (const lk of result.links) {
    const c = shade(lk.target.hue, 0.05);
    lk.color = o.cmykSafe ? clampToGamut(c) : c;
  }
}

// Ecological/roughly-phylogenetic display sequence for bird orders, so similar
// clusters sit together (waterfowl → waterbirds → shorebirds → landbirds →
// raptors → perching birds). Branches not listed fall to the end in tree order.
//
// This is the bird dataset's sequence and lives here only as the fallback for
// layouts saved before datasets carried their own; every dataset supplies its
// own via `LayoutOptions.ringOrder` (see local/posters.json). A dataset
// with no sequence simply sorts by count, which is the sensible default when
// there is no curated grouping to honour.
const DEFAULT_RING_ORDER: string[] = [
  'Anseriformes',      // waterfowl
  'Galliformes',       // landfowl
  'Gaviiformes',       // loons
  'Podicipediformes',  // grebes
  'Procellariiformes', // tubenoses (shearwaters, fulmars)
  'Suliformes',        // boobies, cormorants
  'Pelecaniformes',    // pelicans, herons, ibises
  'Ciconiiformes',     // storks
  'Gruiformes',        // rails, cranes
  'Charadriiformes',   // shorebirds, gulls, auks
  'Columbiformes',     // pigeons, doves
  'Cuculiformes',      // cuckoos
  'Caprimulgiformes',  // nightjars
  'Apodiformes',       // swifts, hummingbirds
  'Cathartiformes',    // New World vultures
  'Accipitriformes',   // hawks, eagles, kites
  'Strigiformes',      // owls
  'Coraciiformes',     // kingfishers
  'Piciformes',        // woodpeckers
  'Falconiformes',     // falcons
  'Passeriformes',     // perching birds
];

/** Order the hub's order-children by ecological grouping, then break up any
 *  circular runs of two large orders (they'd fight for the same boundary space)
 *  by sliding a small order between them. Grouping is primary; the de-clustering
 *  only makes minimal local moves. */
function orderOrders(orders: Interim[], sequence: string[] = DEFAULT_RING_ORDER): Interim[] {
  const seqIndex = (o: Interim): number => {
    const i = sequence.indexOf(o.node.name);
    return i < 0 ? sequence.length : i;
  };
  const grouped = [...orders].sort((a, b) => seqIndex(a) - seqIndex(b) || b.node.count - a.node.count);
  const n = grouped.length;
  if (n < 4) return grouped;

  const mean = grouped.reduce((s, o) => s + o.node.count, 0) / n;
  const isLarge = (o: Interim): boolean => o.node.count >= mean * 1.8;
  const firstClash = (a: Interim[]): number => {
    for (let i = 0; i < a.length; i++) if (isLarge(a[i]) && isLarge(a[(i + 1) % a.length])) return i;
    return -1;
  };

  const arr = grouped;
  for (let guard = 0; guard < n; guard++) {
    const bad = firstClash(arr);
    if (bad < 0) break;
    // find a small order to relocate whose removal won't merge two larges
    let pick = -1;
    for (let d = 1; d < arr.length && pick < 0; d++) {
      for (const j of [(bad + 1 + d) % arr.length, (bad - d + arr.length) % arr.length]) {
        if (isLarge(arr[j]) || j === bad || j === (bad + 1) % arr.length) continue;
        const prev = arr[(j - 1 + arr.length) % arr.length];
        const next = arr[(j + 1) % arr.length];
        if (isLarge(prev) && isLarge(next)) continue;
        pick = j; break;
      }
    }
    if (pick < 0) break;
    const [mover] = arr.splice(pick, 1);
    const insertAt = firstClash(arr);
    if (insertAt < 0) { arr.push(mover); break; }
    arr.splice(insertAt + 1, 0, mover);
  }
  return arr;
}

/** Sequential-placement angle offset that centers order `k` at due east. */
function startAngleForCenter(orders: Interim[], k: number, gapFrac: number): number {
  const n = orders.length;
  const total = orders.reduce((s, c) => s + Math.max(1, c.node.count), 0) || 1;
  const usable = Math.PI * 2 * (1 - gapFrac);
  const gap = (Math.PI * 2 * gapFrac) / n;
  const wedge = (c: Interim): number =>
    usable * (ORDER_SPECIES_WEIGHT * (Math.max(1, c.node.count) / total) + (1 - ORDER_SPECIES_WEIGHT) * (1 / n));
  let before = 0;
  for (let i = 0; i < k; i++) before += wedge(orders[i]) + gap;
  return -(gap / 2 + before + wedge(orders[k]) / 2);
}

/** Circle radius for a node: grows with the square root of its count, clamped, and
 *  (in circle style) big enough for an intermediate node's in-circle name. */
export function nodeRadius(n: TaxonNode, depth: number, cfg: LayoutConfig, intermediateTextStyle = false): number {
  if (depth === 0) return cfg.hubRadius;
  const r = cfg.minNodeR + Math.sqrt(n.count) * cfg.nodeScale;
  const base = Math.max(cfg.minNodeR, Math.min(cfg.maxNodeR, r));
  // Intermediate nodes carry their (compact scientific) name. In circle style
  // the circle grows to fit the text; in text style it stays small (the wrapped
  // text sits over it), so the tree packs tighter.
  if (showsInCircleName(n, depth) && !intermediateTextStyle) {
    const fit = fitCircleLabel(circleLabelText(n.common, n.name));
    return Math.max(base, fit.radius);
  }
  return base;
}

/** Recompute every node's radius in place (after the intermediate-text toggle, say)
 *  without moving anything. */
export function resizeNodes(result: LayoutResult, opts: { intermediateTextStyle?: boolean }, cfg: LayoutConfig = DEFAULT_CONFIG): void {
  for (const n of result.nodes) n.r = nodeRadius(n.node, n.depth, cfg, opts.intermediateTextStyle);
}

export function layout(root: TaxonNode, palette: Palette, cfg: LayoutConfig = DEFAULT_CONFIG, opts: LayoutOptions = {}): LayoutResult {
  const it = buildInterim(root, 0, opts.ringOrder);

  // Reorder the orders by ecological grouping (spreading large branches), then
  // center the largest order due east so its big fan opens into the wide side.
  const orders = orderOrders(it.children, opts.ringOrder?.length ? opts.ringOrder : DEFAULT_RING_ORDER);
  it.children = orders;
  let startAngle = 0;               // no first ring: nothing to place
  if (orders.length) {
    let largest = 0;
    for (let i = 1; i < orders.length; i++) if (orders[i].node.count > orders[largest].node.count) largest = i;
    startAngle = startAngleForCenter(orders, largest, cfg.gapFrac);
  }

  assignAngles(it, startAngle, startAngle + Math.PI * 2, cfg.gapFrac);

  const depthMax = Math.max(1, maxDepth(it));
  const ringR = (depth: number): number => {
    if (depth <= 0) return 0;
    if (depthMax <= 1) return cfg.firstRing;
    const step = (cfg.outerRing - cfg.firstRing) / (depthMax - 1);
    return cfg.firstRing + (depth - 1) * step;
  };

  const cx = cfg.width / 2;
  const cy = cfg.height / 2;
  const nodes: LayoutNode[] = [];
  const links: LayoutLink[] = [];

  // Colors are left blank here: applyColoring() (called at the end of layout)
  // resolves every one over the positioned tree. The count of color roots seen so
  // far is still kept, because it is part of each node's id.
  let rootCount = 0;
  const walk = (cur: Interim, parent: LayoutNode | undefined, sibIndex: number, sibCount: number): LayoutNode => {
    if (rankIsColorRoot(cur.node.rank, cur.depth)) rootCount++;

    // In busy fans, alternate leaf nodes in/out so their labels don't collide.
    const isLeaf = cur.children.length === 0;
    const stagger = isLeaf && sibCount > 5 ? (sibIndex % 2) * LEAF_STAGGER : 0;
    // Leaves sit on the outer ring regardless of branch depth, so shallow
    // branches (e.g. pigeons) reach the perimeter with everything else instead
    // of stranding their labels in empty mid-space. Intermediates keep their ring.
    const baseR = isLeaf && cur.depth > 1 ? cfg.outerRing : ringR(cur.depth);
    const R = baseR + stagger;

    const ln: LayoutNode = {
      id: `${cur.node.rank}:${cur.node.name}:${cur.depth}:${rootCount}:${cur.angle.toFixed(4)}`,
      node: cur.node,
      rank: cur.node.rank,
      depth: cur.depth,
      x: cx + R * Math.cos(cur.angle),
      y: cy + R * Math.sin(cur.angle),
      r: nodeRadius(cur.node, cur.depth, cfg, opts.intermediateTextStyle),
      angle: cur.angle,
      hue: '',
      hueIndex: -1,
      color: '',
      stroke: '',
      parent,
      labelSide: Math.cos(cur.angle) >= 0 ? 'right' : 'left',
    };
    nodes.push(ln);

    if (parent) links.push({ id: `link:${ln.id}`, source: parent, target: ln, color: '' });

    cur.children.forEach((c, i) => walk(c, ln, i, cur.children.length));
    return ln;
  };

  walk(it, undefined, 0, 1);

  const result: LayoutResult = { nodes, links, width: cfg.width, height: cfg.height, cx, cy };
  spreadLabels(result, { textStyle: !!opts.intermediateTextStyle, bothNames: !!opts.leafScientific });
  applyColoring(result, palette, opts.color);
  return result;
}
