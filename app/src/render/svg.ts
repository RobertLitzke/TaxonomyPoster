import type { CurveHandle, LayoutLink, LayoutNode, LayoutResult } from '../types';
import { mix, shade, withTextInk, type Palette, type TextInk } from './palette';
import { K_ONLY_CHROMA, chromaHue, hexToLab } from './cmyk';
import { circleLabelText, fitCircleLabel, leafLabelLines, textWidth } from './labels';
import { buildDecorLayers, type DecorImage } from './decor';
import { isColorRoot, isItalic, ladder, linkWidthFor } from '../taxonomy/ranks';
import { HEX_RE, parseHex } from '../util/color';
import type { Rect } from '../util/math';
import { labelBaselineAngle, leafLabelOffset } from '../layout/geometry';

const SVGNS = 'http://www.w3.org/2000/svg';

/** Every label rotation snaps to a bucket of this many degrees — no fractional
 *  angles, so hand-tuned tilts stay tidy and consistent. */
export const ROTATE_BUCKET_DEG = 3;

/** Halo (knockout) stroke width in user units. This is the "padding" that hides
 *  connector lines passing under/between label text; it's rendered as an inline
 *  stroke on each text run, so it exports with the SVG. Doubled from the original
 *  3 for more aggressive coverage, especially between the lines of wrapped text. */
const HALO_WIDTH = 6;

/** Weight of leaf names and the title block's smaller lines. It was 500, but no
 *  bundled or system font offers a 500 face, so every renderer fell back to the
 *  400 one; saying 400 keeps that exact look now that Caveat's variable file is
 *  declared once for its whole 400-700 range (which would honor a real 500), and
 *  stops Illustrator from picking a Medium instance the screen never showed. */
const BODY_WEIGHT = 400;

/** Opacity connector lines are drawn at. Order labels are colored to match the
 *  ON-SCREEN appearance of their spokes, so this factors into their fill too. */
const LINK_OPACITY = 0.72;

/** The solid color an order's connector lines appear as: the link hue (the order
 *  hue, faintly shaded — see applyColoring) composited over the poster background
 *  at {@link LINK_OPACITY}. Using this for the order label makes the text read as
 *  the same soft color as its spokes, rather than the darker full-opacity hue. */
function orderLineColor(hue: string, palette: Palette): string {
  return mix(shade(hue, 0.05), palette.background, 1 - LINK_OPACITY);
}

/** Text-style fill for an intermediate (non-leaf) node below the order, by rank —
 *  building a legible three-tone hierarchy on top of the colored orders:
 *   • superfamily — a color root like the order, so its sub-fan reads as colored,
 *     matched to its own spokes;
 *   • family — near-black, the strong anchor level;
 *   • deeper (subfamily/genus/…) — soft grey ink, receding beneath the family.
 *  Leaves (species) use {@link Palette.ink} too, so everything below family shares
 *  the same quiet grey. */
function intermediateFill(n: LayoutNode, palette: Palette, kOnly = false): string {
  if (isColorRoot(n.rank, n.depth)) return orderLineColor(n.hue, palette);
  // The family tier normally anchors the page by going darker than the base ink.
  // In black-only mode the base ink IS solid black, so there is nothing darker to
  // go to — shading it would ask for an ink density no plate can lay down. The
  // tier keeps the solid instead and separates on size and position.
  if (n.rank === ladder().blob) return kOnly ? palette.ink : shade(palette.ink, 0.5);
  return palette.ink;
}

/** Add a background-colored knockout halo to a text element so connectors passing
 *  under it are hidden. Inline attributes ⇒ preserved in the exported SVG. */
function applyHalo(attrs: Record<string, string | number>, color: string): void {
  attrs.stroke = color;
  attrs['stroke-width'] = HALO_WIDTH;
  attrs['stroke-linejoin'] = 'round';
  attrs['paint-order'] = 'stroke';
}

/** Lightness above which a neutral text fill is paper showing through (type
 *  knocked out of a dark fill), not ink. */
const PAPER_TEXT_L = 90;

/**
 * Tag every text run that black-only mode actually re-inked, so the exporter can
 * name them in the file header and the preflight can audit them as one plate.
 *
 * The test is the definition rather than a list of call sites: a run is on the
 * black plate alone exactly when its fill is neutral and is not the paper-colored
 * knockout used for type sitting on a dark fill. Hue-carrying labels (orders,
 * superfamilies) fail it and keep their four-ink build, and any tone derived later
 * from the ink is caught without anyone remembering to add it here.
 */
function markSingleInkText(root: Element, background: string): void {
  const paper = background.toLowerCase();
  for (const t of Array.from(root.querySelectorAll<SVGTextElement>('text'))) {
    if (t.closest('.frame, .edit-only')) continue;
    const fill = (t.getAttribute('fill') ?? '').toLowerCase();
    // Strict hex only. An unparseable fill reads as Lab [0,0,0] — perfectly
    // neutral and perfectly black — which would quietly promote a broken color
    // onto the black plate and hide the breakage behind a plausible result.
    if (!HEX_RE.test(fill) || fill === paper) continue;
    const lab = hexToLab(fill);
    // The same chroma bound the color audit holds K-only declarations to, so a
    // run tagged here can never fail that audit for having a hue.
    if (lab[0] < PAPER_TEXT_L && chromaHue(lab).c <= K_ONLY_CHROMA) t.setAttribute('data-ink', 'k');
  }
}

/** Intermediate (non-leaf, below order) nodes carry their name in-circle. */
function showsInCircleName(n: LayoutNode): boolean {
  return n.depth >= 2 && (n.node.children?.length ?? 0) > 0;
}

/** What {@link PosterHandles.updateLinks} should redraw. Omit the whole thing to
 *  redraw every connector. `nodes` = the nodes that moved (their incident links
 *  are redrawn); `links` = specific links whose shape changed (a curve edit). */
export interface LinkUpdateScope {
  nodes?: Iterable<LayoutNode>;
  links?: Iterable<LayoutLink>;
}

/** The render-only effect settings that can be changed on the live SVG without
 *  rebuilding it (see {@link PosterHandles.updateEffects}). */
export type EffectOptions = Pick<RenderOptions, 'vignette' | 'grain' | 'border' | 'borderColor' | 'borderInset'>;

export interface PosterHandles {
  svg: SVGSVGElement;
  nodeEls: Map<string, SVGGElement>;
  /** Live group for each decorative image, keyed by its DecorImage id. */
  decorEls: Map<string, SVGGElement>;
  /** Live path element for each link, keyed by link id (for hit-testing / selection). */
  linkEls: Map<string, SVGPathElement>;
  /** Recompute connector paths from current node positions (call during drag).
   *  With a `scope`, only the connectors touching the moved nodes / listed links
   *  are rewritten — on a 500-link poster that is the difference between a
   *  handful of attribute writes per pointer move and a full style/layout flush.
   *  Hub spokes are always re-spread together when any of them moves. */
  updateLinks(scope?: LinkUpdateScope): void;
  /** Register a callback run after every {@link updateLinks} (e.g. to reposition
   *  curve-edit handles while a node is dragged). It receives the ids of the
   *  links that were rewritten, or `null` when every link was. */
  onUpdate(cb: (changed: ReadonlySet<string> | null) => void): void;
  /** Retune the vignette / grain / border in place (slider drags). Returns false
   *  when the change needs an element added or removed — an effect switching
   *  between off and on — in which case the caller must re-render instead. */
  updateEffects(next: EffectOptions): boolean;
  /** Rebuild only the corner title block, in place, so typing in the title
   *  fields does not re-render the poster. `undefined` (or a blank title)
   *  removes it. */
  updateTitle(tb: TitleBlock | undefined): void;
}

/** An optional title/attribution block drawn in a corner of the poster. */
export interface TitleBlock {
  title: string;
  subtitle?: string;
  region?: string;
  source?: string;
  date?: string;
  count?: number;
  /** Noun for what `count` counts — "species", "families". */
  unit?: { one: string; many: string };
  corner?: 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right' | 'top-center' | 'bottom-center';
  /** Frame drawn around the text: none, an outline, or a paper-filled panel. */
  box?: 'none' | 'outline' | 'panel';
  /** Anchor the block to these bounds (e.g. an applied crop frame) instead of
   *  the whole poster canvas. */
  bounds?: Rect;
}

export interface RenderOptions {
  /** Draw leaf labels with a leader line only — no circle, no in-circle count. */
  hideLeafCircles?: boolean;
  /** Render intermediate names as wrapped text with a knockout halo and no
   *  circle (compact), instead of a fitted circle. */
  intermediateTextStyle?: boolean;
  /** Give a leaf with an English name its scientific name too, the way family
   *  labels already read: "Swifts (Apodidae)". Off, a leaf shows just the one name. */
  leafScientific?: boolean;
  /** CSS font-family for all poster text. */
  fontFamily?: string;
  /** Optional corner title/attribution block. */
  titleBlock?: TitleBlock;
  /** Taper the primary branch spokes (hub→order, order→superfamily): each leaves
   *  its source thicker in proportion to the number of species it carries, then
   *  narrows to the normal width at the labelled node. */
  taperBranches?: boolean;
  /** Radial corner-darkening vignette centered on the hub. 0 (or absent) = off;
   *  1 = strongest. Stays subtle even at 1. */
  vignette?: number;
  /** Paper-grain noise overlay strength. 0 (or absent) = off; 1 = strongest
   *  (still subtle). */
  grain?: number;
  /** Draw a narrow inset border rectangle around the poster/frame. */
  border?: boolean;
  /** Border stroke color (defaults to the palette ink). */
  borderColor?: string;
  /** Blank margin between the frame and the border, as a multiple of the border's
   *  own width (default ≈ 4). */
  borderInset?: number;
  /** The poster area the vignette/grain/border are scoped to — a crop frame's
   *  interior when one is set, else the full canvas. */
  frameBounds?: Rect;
  /** Free-floating decorative images (silhouettes). Drawn behind the artwork, or
   *  above it for the ones marked `front`; they take part in no layout pass. */
  decor?: DecorImage[];
  /** How neutral type is inked. `'black'` re-inks every near-black label as one
   *  solid black and tags it `data-ink="k"` so the export and the preflight can
   *  treat it as a K-only run. Artwork colors are untouched either way. */
  textInk?: TextInk;
}

/** Italicize scientific names at the ranks the dataset marks italic — genus and
 *  species, per taxonomic convention. Family and order names, and English common
 *  names, stay upright. */
function scientificItalic(rank: string, displayed: string, n: LayoutNode): boolean {
  const isScientific = displayed === n.node.name && n.node.name !== n.node.common;
  return isScientific && isItalic(rank);
}

function el<K extends keyof SVGElementTagNameMap>(name: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

/** Rec. 709 luma of the gamma-encoded channels: a cheap light/dark test for
 *  picking text color on a fill, not a colorimetric luminance. */
function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

interface SrcAnchor { x: number; y: number; angle: number; }

export interface LinkControls {
  sx: number; sy: number;
  c1x: number; c1y: number;
  c2x: number; c2y: number;
  tx: number; ty: number;
}

/** Snapped label baseline angle (radians) for a node, matching how
 *  {@link orientLabel} rotates the text, or null if the node has no tilt. */
function baselineAngle(n: LayoutNode): number | null {
  return labelBaselineAngle(n, ROTATE_BUCKET_DEG);
}

/** Whichever of `angle` / `angle+π` points the same way as vector (ox, oy). */
function orientAngle(angle: number, ox: number, oy: number): number {
  return Math.cos(angle) * ox + Math.sin(angle) * oy >= 0 ? angle : angle + Math.PI;
}

/** Convert an absolute point into a link's segment-relative (t, u) frame. */
export function pointToRel(px: number, py: number, sx: number, sy: number, dx: number, dy: number): CurveHandle {
  const len2 = dx * dx + dy * dy || 1;
  const rx = px - sx, ry = py - sy;
  return { t: (rx * dx + ry * dy) / len2, u: (rx * -dy + ry * dx) / len2 };
}

/** Inverse of {@link pointToRel}: segment-relative (t, u) → absolute point. */
function relToPoint(h: CurveHandle, sx: number, sy: number, dx: number, dy: number): { x: number; y: number } {
  return { x: sx + h.t * dx + h.u * -dy, y: sy + h.t * dy + h.u * dx };
}

/** How far towards the ring of groups it passes a leaf's connector turns. */
const PASSING_BEND = 0.35;

/**
 * Absolute cubic-Bezier control points for a link. A hand-edited `curve`
 * (segment-relative) wins; otherwise it's the classic radial elbow (control
 * points at the mean radius along each endpoint's angle), EXCEPT the target-side
 * point is re-locked to a tilted leaf label's baseline so the connector flows
 * parallel into the text instead of arriving at a crooked radial angle. `src`
 * optionally overrides where the link leaves the source (a hub-perimeter point).
 * `bendEarly` makes the sideways move near the source and runs straight after it.
 * `passing` is the ring of groups a leaf's connector has to get past: it turns before
 * they do and runs out beside them, instead of swinging back across them.
 */

function linkControls(lk: LayoutLink, cx: number, cy: number, src?: SrcAnchor, bendEarly = false, passing?: LayoutNode[]): LinkControls {
  const s = lk.source, t = lk.target;
  const sx = src ? src.x : s.x, sy = src ? src.y : s.y;
  const tx = t.x, ty = t.y;
  const dx = tx - sx, dy = ty - sy;

  if (lk.curve) {
    const c1 = relToPoint(lk.curve.c1, sx, sy, dx, dy);
    const c2 = relToPoint(lk.curve.c2, sx, sy, dx, dy);
    return { sx, sy, c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y, tx, ty };
  }

  if (bendEarly) {
    const bendY = sy + dy * 0.25;
    return { sx, sy, c1x: sx, c1y: bendY, c2x: tx, c2y: bendY, tx, ty };
  }

  const sr = Math.hypot(sx - cx, sy - cy);
  const tr = Math.hypot(tx - cx, ty - cy);
  let mr = (sr + tr) / 2;
  if (passing) {
    const ring = Math.min(...passing.map((n) => Math.hypot(n.x - cx, n.y - cy)));
    mr = sr + Math.max(0, Math.min(tr, ring) - sr) * PASSING_BEND;
  }
  const sa = src ? src.angle : Math.atan2(sy - cy, sx - cx);
  const c1x = cx + mr * Math.cos(sa), c1y = cy + mr * Math.sin(sa);

  const base = baselineAngle(t);
  let c2x: number, c2y: number;
  if (base !== null) {
    // Lock the target tangent to the label baseline → parallel flow into text.
    const ta = orientAngle(base, dx, dy);
    const handle = Math.max(10, passing ? tr - mr : Math.abs(tr - sr) / 2);
    c2x = tx - handle * Math.cos(ta);
    c2y = ty - handle * Math.sin(ta);
  } else {
    const ta = Math.atan2(ty - cy, tx - cx);
    c2x = cx + mr * Math.cos(ta);
    c2y = cy + mr * Math.sin(ta);
  }
  return { sx, sy, c1x, c1y, c2x, c2y, tx, ty };
}

function pathFromControls(k: LinkControls): string {
  return `M${k.sx.toFixed(1)},${k.sy.toFixed(1)} C${k.c1x.toFixed(1)},${k.c1y.toFixed(1)} ${k.c2x.toFixed(1)},${k.c2y.toFixed(1)} ${k.tx.toFixed(1)},${k.ty.toFixed(1)}`;
}

/** Least gap between spokes that face their targets, as a share of even spacing. */
const FACING_GAP = 0.5;

/** The angles nearest to `angles` (ascending) that keep `gap` between neighbours, all the
 *  way round: each run that is too tight is spaced out about its own middle. */
export function spreadApart(angles: number[], gap: number): number[] {
  const n = angles.length;
  // Start after the widest opening, so the two ends of the circle stay apart.
  let first = 0, widest = -1;
  for (let i = 0; i < n; i++) {
    const open = i ? angles[i] - angles[i - 1] : angles[0] + Math.PI * 2 - angles[n - 1];
    if (open > widest) { widest = open; first = i; }
  }
  const runs: { sum: number; count: number }[] = [];
  for (let k = 0; k < n; k++) {
    const i = (first + k) % n;
    let run = { sum: angles[i] + (i < first ? Math.PI * 2 : 0) - k * gap, count: 1 };
    while (runs.length && runs[runs.length - 1].sum / runs[runs.length - 1].count > run.sum / run.count) {
      const prev = runs.pop()!;
      run = { sum: prev.sum + run.sum, count: prev.count + run.count };
    }
    runs.push(run);
  }
  const out = new Array<number>(n);
  let k = 0;
  for (const { sum, count } of runs) for (let j = 0; j < count; j++, k++) out[(first + k) % n] = sum / count + k * gap;
  return out;
}

/**
 * Spread the hub's outgoing links to evenly-spaced points on the hub's
 * perimeter, ordered by each target's current angle so no two ever cross.
 * The even ring is rotated to best-fit the targets, so a well-distributed set
 * of orders barely bends while a clustered one still leaves the hub at regular
 * intervals. Recomputed on every link update, so it tracks nodes as they drag.
 * A hub marked `spokes: 'facing'` sends each link off towards its target instead.
 */
export function hubAnchors(hub: LayoutNode, hubLinks: LayoutLink[]): Map<string, SrcAnchor> {
  const out = new Map<string, SrcAnchor>();
  const n = hubLinks.length;
  if (!n) return out;
  const withA = hubLinks
    .map((lk) => ({ lk, a: Math.atan2(lk.target.y - hub.y, lk.target.x - hub.x) }))
    .sort((p, q) => p.a - q.a);
  const step = (Math.PI * 2) / n;
  const put = (lk: LayoutLink, ang: number): void => {
    out.set(lk.id, { x: hub.x + hub.r * Math.cos(ang), y: hub.y + hub.r * Math.sin(ang), angle: ang });
  };
  if (hub.spokes === 'facing') {
    spreadApart(withA.map((p) => p.a), step * FACING_GAP).forEach((ang, i) => put(withA[i].lk, ang));
    return out;
  }
  // Circular mean of (targetAngle_i - i*step) → best rotation for the even ring.
  let mx = 0, my = 0;
  withA.forEach((p, i) => { const d = p.a - i * step; mx += Math.cos(d); my += Math.sin(d); });
  const a0 = Math.atan2(my, mx);
  withA.forEach((p, i) => {
    put(p.lk, a0 + i * step);
  });
  return out;
}

function textColorOn(fill: string, palette: Palette): string {
  return luminance(fill) < 0.55 ? palette.background : palette.ink;
}

/** Normal stroke width for a connector, weighted by the target's rank: order
 *  spokes thickest, family medium, everything else (incl. superfamily) thin. This
 *  is also the width a tapered branch narrows down to at its labelled end. */
function baseLinkWidth(lk: LayoutLink): number {
  return linkWidthFor(lk.target.rank, 1.3);
}

/** Extra source-end thickness per unit of species-share, as a multiple of the
 *  branch's normal width: source width = w1·(1 + TAPER_GAIN·f), f = count/maxCount.
 *  Steep (tripled from the original 3) so mid/small branches differentiate clearly. */
const TAPER_GAIN = 9;
/** Hard cap on that multiple: 25% beyond the 4× the richest branch (Passeriformes)
 *  used to reach — keeps the steep gain from ballooning the biggest spokes. */
const TAPER_MAX_CAP = 5;

/** Sample a cubic Bézier at `n+1` evenly-spaced parameter values, returning each
 *  point plus the unit normal there (for offsetting a ribbon to either side). */
function sampleCubic(k: LinkControls, n: number): { x: number; y: number; nx: number; ny: number }[] {
  const pts: { x: number; y: number; nx: number; ny: number }[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, mt = 1 - t;
    const a = mt * mt * mt, b = 3 * mt * mt * t, c = 3 * mt * t * t, d = t * t * t;
    const x = a * k.sx + b * k.c1x + c * k.c2x + d * k.tx;
    const y = a * k.sy + b * k.c1y + c * k.c2y + d * k.ty;
    const da = 3 * mt * mt, db = 6 * mt * t, dc = 3 * t * t;
    let dx = da * (k.c1x - k.sx) + db * (k.c2x - k.c1x) + dc * (k.tx - k.c2x);
    let dy = da * (k.c1y - k.sy) + db * (k.c2y - k.c1y) + dc * (k.ty - k.c2y);
    let len = Math.hypot(dx, dy);
    if (len < 1e-6) { dx = k.tx - k.sx; dy = k.ty - k.sy; len = Math.hypot(dx, dy) || 1; }
    pts.push({ x, y, nx: -dy / len, ny: dx / len });
  }
  return pts;
}

/** A closed tapered-ribbon path hugging a cubic centerline: half-width `w0/2` at
 *  the source end, `w1/2` at the target end, linearly interpolated between. */
function ribbonPath(k: LinkControls, w0: number, w1: number): string {
  const pts = sampleCubic(k, 20);
  const n = pts.length - 1;
  const left: string[] = [], right: string[] = [];
  pts.forEach((p, i) => {
    const h = (w0 + (w1 - w0) * (i / n)) / 2;
    left.push(`${(p.x + p.nx * h).toFixed(1)},${(p.y + p.ny * h).toFixed(1)}`);
    right.push(`${(p.x - p.nx * h).toFixed(1)},${(p.y - p.ny * h).toFixed(1)}`);
  });
  right.reverse();
  return `M${left.join(' L')} L${right.join(' L')} Z`;
}

/** Vignette gradient stops as [offset, opacity]: flat through the middle
 *  (content), then easing in toward the corners. Shared by the initial build and
 *  the in-place slider update so both produce the identical gradient. */
function vignetteStops(strength: number): Array<[number, number]> {
  const maxOpacity = 0.38 * Math.max(0, Math.min(1, strength));
  return ([[0, 0], [0.5, 0], [0.72, 0.18], [0.88, 0.5], [1, 1]] as const).map(([off, k]) => [off, k * maxOpacity]);
}

/** Grain rect opacity for a slider strength (0..1). */
function grainOpacity(strength: number): number {
  return 0.15 * Math.max(0, Math.min(1, strength));
}

/** Radial corner-darkening vignette centered on the hub, reaching the far corner
 *  of `bounds`. Kept clear through the middle (content) and ramping up toward the
 *  corners on an ease-in curve, so only the empty corners darken. */
function buildVignette(defs: SVGDefsElement, bounds: Rect, hubX: number, hubY: number, strength: number, palette: Palette): SVGRectElement {
  let r = 0;
  for (const [x, y] of [[bounds.x, bounds.y], [bounds.x + bounds.w, bounds.y], [bounds.x, bounds.y + bounds.h], [bounds.x + bounds.w, bounds.y + bounds.h]]) {
    r = Math.max(r, Math.hypot(x - hubX, y - hubY));
  }
  const grad = el('radialGradient', { id: 'vignette-grad', gradientUnits: 'userSpaceOnUse', cx: hubX.toFixed(1), cy: hubY.toFixed(1), r: Math.max(1, r).toFixed(1) });
  const dark = shade(palette.ink, 0.35);
  for (const [off, opacity] of vignetteStops(strength)) {
    grad.appendChild(el('stop', { offset: String(off), 'stop-color': dark, 'stop-opacity': opacity.toFixed(3) }));
  }
  defs.appendChild(grad);
  const rect = el('rect', { x: bounds.x.toFixed(1), y: bounds.y.toFixed(1), width: bounds.w.toFixed(1), height: bounds.h.toFixed(1), fill: 'url(#vignette-grad)', 'pointer-events': 'none' });
  rect.dataset.effect = 'vignette';
  return rect;
}

/** Fine fractal-noise "paper grain" as a faint black speckle overlay. The color
 *  matrix turns the turbulence's red channel into a low, per-pixel-varying alpha
 *  over black; the rect's `opacity` scales the whole thing down to subtle. */
function buildGrain(defs: SVGDefsElement, bounds: Rect, strength: number): SVGRectElement {
  const filter = el('filter', { id: 'paper-grain', x: '0%', y: '0%', width: '100%', height: '100%' });
  filter.appendChild(el('feTurbulence', { type: 'fractalNoise', baseFrequency: '0.75', numOctaves: '2', seed: '7', stitchTiles: 'stitch', result: 'noise' }));
  filter.appendChild(el('feColorMatrix', { in: 'noise', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.6 0 0 0 0' }));
  defs.appendChild(filter);
  const rect = el('rect', {
    x: bounds.x.toFixed(1), y: bounds.y.toFixed(1), width: bounds.w.toFixed(1), height: bounds.h.toFixed(1),
    filter: 'url(#paper-grain)', opacity: grainOpacity(strength).toFixed(3),
    'pointer-events': 'none',
  });
  rect.dataset.effect = 'grain';
  return rect;
}

/** Attributes of the border rectangle for `bounds`: a narrow stroke inset by a
 *  blank margin of `insetFactor`× its own width (default look ≈ 4×). */
function borderAttrs(bounds: Rect, color: string, insetFactor: number): Record<string, string> {
  const b = Math.max(2, Math.min(bounds.w, bounds.h) * 0.004);
  const inset = insetFactor * b + b / 2; // insetFactor·b blank gap to the border's outer edge + half the (centered) stroke
  return {
    x: (bounds.x + inset).toFixed(1),
    y: (bounds.y + inset).toFixed(1),
    width: Math.max(0, bounds.w - 2 * inset).toFixed(1),
    height: Math.max(0, bounds.h - 2 * inset).toFixed(1),
    stroke: color,
    'stroke-width': b.toFixed(2),
  };
}

/** A narrow solid border rectangle (see {@link borderAttrs}). */
function buildBorder(bounds: Rect, color: string, insetFactor: number): SVGRectElement {
  const rect = el('rect', { ...borderAttrs(bounds, color, insetFactor), fill: 'none', 'pointer-events': 'none' });
  rect.dataset.effect = 'border';
  return rect;
}

export function renderPoster(mount: HTMLElement, result: LayoutResult, palette: Palette, opts: RenderOptions = {}): PosterHandles {
  mount.innerHTML = '';
  const { width, height, cx, cy, nodes, links } = result;

  // Two palettes, deliberately: `palette` inks the artwork — background, hues, the
  // vignette's tint, the default border — and `typeInk` inks the neutral text. They
  // are the same object unless black-only mode is on, which is what lets the switch
  // re-ink every label without touching a single color on the page.
  const kOnly = opts.textInk === 'black';
  const typeInk = withTextInk(palette, opts.textInk);
  const fontFamily = opts.fontFamily ?? "'Caveat', 'Segoe Print', cursive";

  const svg = el('svg', {
    viewBox: `0 0 ${width} ${height}`,
    width: '100%',
    height: '100%',
    xmlns: SVGNS,
    'font-family': fontFamily,
    // Glyph widths that don't round to the on-screen scale: the fills measure labels
    // here, and the same fill must not depend on the size of the window.
    'text-rendering': 'geometricPrecision',
  });
  svg.style.display = 'block';
  svg.dataset.fullVb = `0 0 ${width} ${height}`; // remembered for export/reset

  // --- background ---
  svg.appendChild(el('rect', { x: 0, y: 0, width, height, fill: palette.background }));

  // --- decorative images (behind the artwork) ---
  // Their own top-level layers, deliberately OUTSIDE g.links / g.nodes: the SVG
  // exporter and the preflight treat every child of those two layers as a
  // connector path or a node group.
  const decorLayers = buildDecorLayers(opts.decor ?? []);
  const decorEls = new Map<string, SVGGElement>();
  const indexDecor = (layer: SVGGElement | null) => {
    if (!layer) return;
    for (const g of Array.from(layer.children) as SVGGElement[]) {
      const id = g.dataset.decorId;
      if (id) decorEls.set(id, g);
    }
  };
  if (decorLayers.back) { svg.appendChild(decorLayers.back); indexDecor(decorLayers.back); }

  // --- layers ---
  const linkLayer = el('g', { class: 'links', fill: 'none', 'stroke-linecap': 'round' });
  const nodeLayer = el('g', { class: 'nodes' });
  svg.appendChild(linkLayer);
  svg.appendChild(nodeLayer);

  // --- connectors ---
  const hub = nodes.find((n) => n.depth === 0 && !n.parent);
  const hubLinks = hub ? links.filter((lk) => lk.source === hub) : [];
  // Spokes spread round the hub only when they leave in every direction; in the
  // top-down tree they all leave from its centre, heading down.
  const spreadSpokes = () => (hub && result.flow !== 'down' ? hubAnchors(hub, hubLinks) : new Map<string, SrcAnchor>());
  let anchors = spreadSpokes();
  // In the top-down tree a leaf hung high up (a genus of one, say) drops past the
  // rows between, so its connector gets clear of their labels first.
  const lowestGroup = result.flow === 'down'
    ? Math.max(...nodes.filter((n) => n.node.children?.length).map((n) => n.y)) : -Infinity;
  const passesRows = (lk: LayoutLink): boolean => !lk.target.node.children?.length && lk.source.y < lowestGroup - 1;

  // The groups under each node, which the connectors of its own leaves have to get past.
  const groupsOf = new Map<LayoutNode, LayoutNode[]>();
  for (const n of nodes) {
    if (n.parent && n.depth > 1 && n.node.children?.length) groupsOf.set(n.parent, [...(groupsOf.get(n.parent) ?? []), n]);
  }
  const passing = (lk: LayoutLink): LayoutNode[] | undefined => (lk.target.node.children?.length ? undefined : groupsOf.get(lk.source));

  // When tapering, size each branch's thick (source) end by the species it
  // carries, relative to the richest tapered branch → that one hits TAPER_MAX_CAP.
  const isBranch = (lk: LayoutLink): boolean => isColorRoot(lk.target.rank, lk.target.depth);
  let maxBranchCount = 1;
  if (opts.taperBranches) {
    for (const lk of links) if (isBranch(lk)) maxBranchCount = Math.max(maxBranchCount, lk.target.node.count || 1);
  }
  /** Tapered {source, target} widths for a branch spoke, or null (drawn as a plain
   *  uniform stroke). */
  const taperWidths = (lk: LayoutLink): { w0: number; w1: number } | null => {
    if (!opts.taperBranches || !isBranch(lk)) return null;
    const w1 = baseLinkWidth(lk);
    const f = Math.min(1, (lk.target.node.count || 1) / maxBranchCount);
    return { w0: w1 * Math.min(TAPER_MAX_CAP, 1 + TAPER_GAIN * f), w1 };
  };

  const linkEls = new Map<string, SVGPathElement>();
  for (const lk of links) {
    const k = linkControls(lk, cx, cy, anchors.get(lk.id), passesRows(lk), passing(lk));
    const centerD = pathFromControls(k);
    const tw = taperWidths(lk);
    const path = el('path', {});
    if (tw) {
      // Filled tapering ribbon around the centerline (a stroke can't vary in width).
      path.setAttribute('d', ribbonPath(k, tw.w0, tw.w1));
      path.setAttribute('fill', lk.color);
      path.setAttribute('fill-opacity', String(LINK_OPACITY));
    } else {
      path.setAttribute('d', centerD);
      path.setAttribute('stroke', lk.color);
      path.setAttribute('stroke-width', String(baseLinkWidth(lk)));
      path.setAttribute('stroke-opacity', String(LINK_OPACITY));
    }
    path.dataset.linkId = lk.id;
    // Always keep the plain centerline around so hit-testing and curve editing
    // (which parse `M..C..`) work even when the visible path is a ribbon.
    path.dataset.centerD = centerD;
    linkLayer.appendChild(path);
    linkEls.set(lk.id, path);
  }

  // --- nodes ---
  const nodeEls = new Map<string, SVGGElement>();
  for (const n of nodes) {
    const g = el('g', { class: `node rank-${n.rank}`, 'data-id': n.id, transform: `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})` });
    g.style.cursor = 'grab';

    const childCount = n.node.children?.length ?? 0;
    const isLeaf = childCount === 0;
    const leafNoCircle = isLeaf && n.depth > 0 && !!opts.hideLeafCircles;
    const nameCircleNode = showsInCircleName(n);                        // depth ≥ 2 non-leaf
    const nameTextNode = nameCircleNode && !!opts.intermediateTextStyle;
    // In text style the first tier below the hub (orders) is circle-less too.
    const orderTextNode = !!opts.intermediateTextStyle && n.depth === 1 && !isLeaf;
    const noCircle = leafNoCircle || nameTextNode || orderTextNode;

    // circle (omitted for circle-less leaves and text-style intermediates/orders)
    if (!noCircle) {
      g.appendChild(el('circle', { r: n.r, fill: n.color, stroke: n.stroke, 'stroke-width': n.depth === 0 ? 2.5 : 1.6 }));
    }

    // count / name inside (or over) the circle
    const countColor = textColorOn(n.color, typeInk);
    if (n.depth === 0) {
      // hub: the root taxon's own name, centered — "Aves", "Cetacea", "Trees".
      // Deliberately the scientific name, not the common one: it matches how
      // every other scientific name on the poster is written, and a synthetic
      // root (the trees poster) is already given a readable name by the builder.
      const title = el('text', { 'text-anchor': 'middle', y: 0, 'dominant-baseline': 'central', fill: palette.hubText, 'font-size': 34, 'font-weight': 700, 'letter-spacing': '1.5' });
      title.textContent = n.node.name;
      g.appendChild(title);
    } else if (nameCircleNode) {
      // Intermediate: informal + scientific ("Swifts (Apodidae)"), or just scientific.
      const fit = fitCircleLabel(circleLabelText(n.node.common, n.node.name));
      const italic = !n.node.common && isItalic(n.rank);
      // Text style: intermediates are colored by rank (see intermediateFill) so the
      // hierarchy reads — colored superfamily, black family, grey below.
      const grp = nameTextNode
        ? buildCenteredLabel(fit.lines, Math.max(fit.fontSize, 12), { fill: intermediateFill(n, typeInk, kOnly), halo: palette.background, italic })
        : buildCenteredLabel(fit.lines, fit.fontSize, { fill: countColor, italic });
      orientLabel(grp, n);
      g.appendChild(grp);
    } else if (orderTextNode) {
      // Text style: order (e.g. "Swifts & Hummingbirds (Apodiformes)") as a label, no count.
      const fit = fitCircleLabel(circleLabelText(n.node.common, n.node.name));
      const grp = buildCenteredLabel(fit.lines, Math.max(fit.fontSize, 13) * 1.15, { fill: orderLineColor(n.hue, palette), halo: palette.background });
      orientLabel(grp, n);
      g.appendChild(grp);
    } else if (!leafNoCircle && n.node.count > 1) {
      // Counts of 1 (species, monotypic genera) are uninformative — omit them.
      const fs = Math.max(12, Math.min(26, n.r * 1.05));
      const count = el('text', { 'text-anchor': 'middle', y: fs * 0.35, fill: countColor, 'font-size': fs, 'font-weight': 700 });
      count.textContent = String(n.node.count);
      g.appendChild(count);
    }

    // Order label: placed inward into the open gap between hub and node. Shown
    // for every order in circle style; in text style the order carries its own
    // circle-less label above instead.
    if (n.depth === 1 && !isLeaf && !opts.intermediateTextStyle) {
      const inw = radialOffset(n, -(n.r + 9), cx, cy);
      // Grow the label toward the hub so it clears the node itself.
      // In the top-down tree "inward" is straight up: centered above the node, or
      // ending just above it when the label is written downward.
      const anchor = result.flow === 'down' ? (n.tilt === undefined ? 'middle' : 'end')
        : n.labelSide === 'right' ? 'end' : 'start';
      const orderAttrs: Record<string, string | number> = {
        class: 'node-label',
        'text-anchor': anchor,
        x: inw.dx.toFixed(1),
        y: inw.dy.toFixed(1),
        fill: orderLineColor(n.hue, palette),
        'font-size': 17,
        'font-weight': 700,
        'letter-spacing': '0.3',
        'dominant-baseline': 'middle',
      };
      applyHalo(orderAttrs, palette.background);
      const label = el('text', orderAttrs);
      label.dataset.ax = inw.dx.toFixed(1);
      label.dataset.ay = inw.dy.toFixed(1);
      label.dataset.anchor = anchor;
      orientLabel(label, n);
      label.textContent = circleLabelText(n.node.common, n.node.name).toUpperCase();
      g.appendChild(label);
    }
    if (isLeaf && n.depth > 0) {
      const anchor = n.labelSide === 'right' ? 'start' : 'end';
      const name = n.node.common ?? n.node.name;
      const leafItalic = scientificItalic(n.rank, name, n);
      const twoNames = opts.leafScientific && n.node.common
        ? leafLabelLines(n.node.common, n.node.name) : null;
      if (twoNames) {
        const pos = radialOffset(n, leafLabelOffset(n, leafNoCircle), cx, cy);
        const grp = buildLeafLabel(twoNames, pos, anchor, leafNoCircle ? 15 : 14, typeInk.ink, palette.background);
        orientLabel(grp, n);
        g.appendChild(grp);
      } else {
        // Without a circle the leader line reaches the node center, so the name
        // sits just past it and a touch larger.
        const pos = radialOffset(n, leafLabelOffset(n, leafNoCircle), cx, cy);
        const leafAttrs: Record<string, string | number> = {
          class: 'node-label',
          'text-anchor': anchor,
          x: pos.dx.toFixed(1),
          y: pos.dy.toFixed(1),
          fill: typeInk.ink,
          'font-size': leafNoCircle ? 15 : 14,
          'font-weight': BODY_WEIGHT,
          'dominant-baseline': 'middle',
          ...(leafItalic ? { 'font-style': 'italic' } : {}),
        };
        applyHalo(leafAttrs, palette.background);
        const label = el('text', leafAttrs);
        label.dataset.ax = pos.dx.toFixed(1);
        label.dataset.ay = pos.dy.toFixed(1);
        label.dataset.anchor = anchor;
        orientLabel(label, n);
        label.textContent = name;
        g.appendChild(label);
      }
    }

    nodeLayer.appendChild(g);
    nodeEls.set(n.id, g);
  }

  // --- decorative images marked "front" (above the artwork, below the effects) ---
  if (decorLayers.front) { svg.appendChild(decorLayers.front); indexDecor(decorLayers.front); }

  // --- framing / texture effects, scoped to the crop frame (or the whole canvas) ---
  // Stacked over the artwork; the title block sits above them so it stays legible,
  // and the border is topmost. Each is a top-level element the SVG exporter folds
  // into the clipped artwork group, so they crop with everything else.
  const bounds: Rect = opts.frameBounds ?? { x: 0, y: 0, w: width, h: height };
  let defs: SVGDefsElement | null = null;
  const ensureDefs = (): SVGDefsElement => {
    if (!defs) { defs = el('defs'); svg.insertBefore(defs, svg.firstChild); }
    return defs;
  };
  let vignetteRect: SVGRectElement | null = null;
  let grainRect: SVGRectElement | null = null;
  let borderRect: SVGRectElement | null = null;
  if (opts.vignette && opts.vignette > 0) {
    const focus = result.flow === 'down' ? { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 }
      : hub ?? { x: cx, y: cy };
    vignetteRect = buildVignette(ensureDefs(), bounds, focus.x, focus.y, opts.vignette, palette);
    svg.appendChild(vignetteRect);
  }
  if (opts.grain && opts.grain > 0) {
    grainRect = buildGrain(ensureDefs(), bounds, opts.grain);
    svg.appendChild(grainRect);
  }

  // --- optional title / attribution block (its own top-level layer) ---
  // Everything up to here is what the title sits directly above; updateTitle
  // re-inserts it at the same spot.
  const titleAnchor: Element = svg.lastElementChild ?? nodeLayer;
  let titleEl: SVGGElement | null = null;
  if (opts.titleBlock && opts.titleBlock.title.trim()) {
    titleEl = buildTitleBlock(opts.titleBlock, width, height, typeInk, fontFamily);
    svg.appendChild(titleEl);
    const built = titleEl;
    requestAnimationFrame(() => fitTitleBox(built));
  }

  if (opts.border) {
    borderRect = buildBorder(bounds, opts.borderColor || palette.ink, opts.borderInset ?? 4);
    svg.appendChild(borderRect);
  }

  // Everything is on the page now, so the K-only tagging can be a single sweep
  // over the finished text rather than an attribute threaded through every label
  // construction site (and forgotten at the next one).
  if (kOnly) markSingleInkText(svg, palette.background);

  mount.appendChild(svg);

  // Links touching each node, so a drag only rewrites the connectors that moved.
  const linksByNode = new Map<LayoutNode, LayoutLink[]>();
  for (const lk of links) {
    for (const n of [lk.source, lk.target]) {
      const list = linksByNode.get(n);
      if (list) list.push(lk); else linksByNode.set(n, [lk]);
    }
  }

  const redraw = (lk: LayoutLink) => {
    const path = linkEls.get(lk.id)!;
    const k = linkControls(lk, cx, cy, anchors.get(lk.id), passesRows(lk), passing(lk));
    const centerD = pathFromControls(k);
    const tw = taperWidths(lk);
    path.setAttribute('d', tw ? ribbonPath(k, tw.w0, tw.w1) : centerD);
    path.dataset.centerD = centerD;
  };

  const updateCbs: Array<(changed: ReadonlySet<string> | null) => void> = [];
  const updateLinks = (scope?: LinkUpdateScope) => {
    if (!scope) {
      anchors = spreadSpokes(); // re-spread as nodes move
      for (const lk of links) redraw(lk);
      for (const cb of updateCbs) cb(null);
      return;
    }
    const affected = new Set<LayoutLink>();
    if (scope.links) for (const lk of scope.links) affected.add(lk);
    if (scope.nodes) for (const n of scope.nodes) for (const lk of linksByNode.get(n) ?? []) affected.add(lk);
    // A leaf's connector bends by the groups beside it, so moving one redraws those too.
    for (const n of scope.nodes ?? []) {
      if (!n.parent || !groupsOf.get(n.parent)?.includes(n)) continue;
      for (const lk of linksByNode.get(n.parent) ?? []) if (lk.source === n.parent && passing(lk)) affected.add(lk);
    }
    // The hub's spokes leave evenly-spread perimeter points ordered by target
    // angle, so moving any one order re-anchors every spoke.
    if (hub && hubLinks.some((lk) => affected.has(lk))) {
      anchors = spreadSpokes();
      for (const lk of hubLinks) affected.add(lk);
    }
    const changed = new Set<string>();
    for (const lk of affected) { redraw(lk); changed.add(lk.id); }
    for (const cb of updateCbs) cb(changed);
  };

  const updateEffects = (next: EffectOptions): boolean => {
    const wantVignette = (next.vignette ?? 0) > 0;
    const wantGrain = (next.grain ?? 0) > 0;
    if (wantVignette !== !!vignetteRect || wantGrain !== !!grainRect || !!next.border !== !!borderRect) return false;
    if (vignetteRect) {
      const stops = svg.querySelectorAll('#vignette-grad stop');
      vignetteStops(next.vignette ?? 0).forEach(([, opacity], i) => stops[i]?.setAttribute('stop-opacity', opacity.toFixed(3)));
    }
    if (grainRect) grainRect.setAttribute('opacity', grainOpacity(next.grain ?? 0).toFixed(3));
    if (borderRect) {
      for (const [k, v] of Object.entries(borderAttrs(bounds, next.borderColor || palette.ink, next.borderInset ?? 4))) borderRect.setAttribute(k, v);
    }
    return true;
  };

  const updateTitle = (tb: TitleBlock | undefined): void => {
    const next = tb && tb.title.trim() ? buildTitleBlock(tb, width, height, typeInk, fontFamily) : null;
    if (next && kOnly) markSingleInkText(next, palette.background);
    if (titleEl && next) titleEl.replaceWith(next);
    else if (titleEl) titleEl.remove();
    else if (next) titleAnchor.after(next);
    titleEl = next;
    if (next) fitTitleBox(next);
  };

  return { svg, nodeEls, linkEls, decorEls, updateLinks, updateEffects, updateTitle, onUpdate: (cb) => { updateCbs.push(cb); } };
}

/** A point offset from a node along its radial direction (+out / -in). */
function radialOffset(n: LayoutNode, dist: number, cx: number, cy: number): { dx: number; dy: number } {
  const a = Math.atan2(n.y - cy, n.x - cx);
  return { dx: dist * Math.cos(a), dy: dist * Math.sin(a) };
}

/** A centered, vertically-balanced multi-line `.node-label` group. `halo`, when
 *  set, knocks the text out of underlying connectors with a stroke of that color. */
function buildCenteredLabel(
  lines: string[],
  fs: number,
  o: { fill: string; halo?: string; italic?: boolean },
): SVGGElement {
  const grp = el('g', { class: 'node-label' });
  grp.dataset.ax = '0';
  grp.dataset.ay = '0';
  const lineGap = fs * 1.02;
  const y0 = -((lines.length - 1) / 2) * lineGap + fs * 0.34;

  // For wrapped (multi-line) labels the per-line halo strokes don't quite meet,
  // so connector lines can show through the seam between rows. Fill that seam
  // with a solid knockout rectangle spanning line-center to line-center — as wide
  // as the NARROWEST row so it never pokes past a shorter line's own halo. Added
  // first ⇒ it sits beneath the halos and glyphs (incl. after halo flattening on
  // export). The baselines are centered so each line's visual center is at
  // (baseline − fs*0.34), i.e. symmetric about y=0.
  if (lines.length > 1 && o.halo) {
    const span = (lines.length - 1) * lineGap;               // top-center → bottom-center
    const w = Math.min(...lines.map((l) => textWidth(l, fs)));
    grp.appendChild(el('rect', {
      x: (-w / 2).toFixed(1),
      y: (-span / 2).toFixed(1),
      width: w.toFixed(1),
      height: span.toFixed(1),
      fill: o.halo,
    }));
  }

  lines.forEach((line, i) => {
    const attrs: Record<string, string | number> = {
      'text-anchor': 'middle',
      y: (y0 + i * lineGap).toFixed(1),
      'font-size': fs,
      'font-weight': 600,
      fill: o.fill,
    };
    if (o.italic) attrs['font-style'] = 'italic';
    if (o.halo) applyHalo(attrs, o.halo);
    const t = el('text', attrs);
    t.textContent = line;
    grp.appendChild(t);
  });
  return grp;
}

/** A two-name leaf label, centred on the pivot where the leader line arrives. Each
 *  line is its own `<text>` so the halo flattening, black-only sweep and preflight
 *  see all of them; the anchor sits on the group, where orientLabel's flip can swap
 *  it for every line. */
function buildLeafLabel(
  lines: string[],
  pos: { dx: number; dy: number },
  anchor: string,
  fs: number,
  fill: string,
  halo: string,
): SVGGElement {
  const grp = el('g', { class: 'node-label', 'text-anchor': anchor });
  grp.dataset.ax = pos.dx.toFixed(1);
  grp.dataset.ay = pos.dy.toFixed(1);
  grp.dataset.anchor = anchor;
  const lineGap = fs * 0.98;
  lines.forEach((line, i) => {
    const attrs: Record<string, string | number> = {
      x: pos.dx.toFixed(1),
      y: (pos.dy + (i - (lines.length - 1) / 2) * lineGap).toFixed(1),
      fill,
      'font-size': fs,
      'font-weight': BODY_WEIGHT,
      'dominant-baseline': 'middle',
    };
    applyHalo(attrs, halo);
    const t = el('text', attrs);
    t.textContent = line;
    grp.appendChild(t);
  });
  return grp;
}

/** A corner title/attribution block: title, optional subtitle/region, and a
 *  metadata line (source · N species · date). Left/right-aligned to its corner,
 *  each line knocked out with a background-colored halo so it reads over art. */
function buildTitleBlock(tb: TitleBlock, width: number, height: number, palette: Palette, fontFamily: string): SVGGElement {
  const g = el('g', { id: 'title-block' });
  const box = tb.box ?? 'none';
  // A boxed block keeps the box's outer edge where unboxed text would sit and
  // moves the text inward by the box padding.
  const boxPadX = 26, boxPadY = 20;
  const pad = 46 + (box === 'none' ? 0 : boxPadX);
  const padY = 46 + (box === 'none' ? 0 : boxPadY);
  // Anchor to the crop frame when one is supplied, else the whole canvas.
  const bx = tb.bounds?.x ?? 0, by = tb.bounds?.y ?? 0;
  const bw = tb.bounds?.w ?? width, bh = tb.bounds?.h ?? height;
  const corner = tb.corner ?? 'bottom-left';
  const center = corner.includes('center');
  const left = corner.includes('left');
  const x = center ? bx + bw / 2 : left ? bx + pad : bx + bw - pad;
  const anchor = center ? 'middle' : left ? 'start' : 'end';

  const unit = tb.count === 1 ? (tb.unit?.one ?? 'species') : (tb.unit?.many ?? 'species');
  const meta = [tb.source, tb.count != null ? `${tb.count} ${unit}` : null, tb.date]
    .filter(Boolean).join('  ·  ');
  const lines: { text: string; size: number; weight: number; fill: string; gap: number }[] = [];
  lines.push({ text: tb.title, size: 34, weight: 700, fill: palette.ink, gap: 30 });
  if (tb.subtitle?.trim()) lines.push({ text: tb.subtitle, size: 18, weight: BODY_WEIGHT, fill: palette.ink, gap: 23 });
  if (tb.region?.trim()) lines.push({ text: tb.region, size: 15, weight: BODY_WEIGHT, fill: palette.inkSoft, gap: 21 });
  if (meta) lines.push({ text: meta, size: 13, weight: BODY_WEIGHT, fill: palette.inkSoft, gap: 0 });

  // Cumulative baseline offsets, then anchor the stack to the chosen corner.
  const cum = [0];
  for (let i = 1; i < lines.length; i++) cum.push(cum[i - 1] + lines[i - 1].gap);
  const stackH = cum[cum.length - 1];
  const lastDescent = lines[lines.length - 1].size * TITLE_DESCENT;
  const top0 = box === 'none' ? lines[0].size : lines[0].size * TITLE_ASCENT;
  const bottom0 = box === 'none' ? 0 : lastDescent;
  const firstBaseline = corner.includes('top') ? by + padY + top0 : by + bh - padY - stackH - bottom0;

  lines.forEach((ln, i) => {
    const titleAttrs: Record<string, string | number> = {
      x: x.toFixed(1),
      y: (firstBaseline + cum[i]).toFixed(1),
      'text-anchor': anchor,
      'font-size': ln.size,
      'font-weight': ln.weight,
      fill: ln.fill,
    };
    applyHalo(titleAttrs, palette.background);
    const t = el('text', titleAttrs);
    t.textContent = ln.text;
    g.appendChild(t);
  });

  if (box !== 'none') {
    const textW = Math.max(...lines.map((ln) => measureText(ln.text, ln.size, ln.weight, fontFamily)));
    const w = textW + 2 * boxPadX;
    const left0 = anchor === 'start' ? x - boxPadX : anchor === 'end' ? x - textW - boxPadX : x - w / 2;
    const top = firstBaseline - lines[0].size * TITLE_ASCENT - boxPadY;
    const bottom = firstBaseline + stackH + lastDescent + boxPadY;
    const rect = el('rect', {
      x: left0.toFixed(1), y: top.toFixed(1), width: w.toFixed(1), height: (bottom - top).toFixed(1),
      rx: 6, fill: box === 'panel' ? palette.background : 'none',
      stroke: palette.ink, 'stroke-width': 2,
    });
    rect.setAttribute('class', 'title-box');
    rect.dataset.padX = String(boxPadX);
    g.insertBefore(rect, g.firstChild);
  }
  return g;
}

/** Once the block is on the page, size its box from the text as actually drawn:
 *  the canvas estimate can run a few px wide, which shows as uneven padding. */
function fitTitleBox(g: SVGGElement): void {
  const rect = g.querySelector<SVGRectElement>('rect.title-box');
  if (!rect || !g.isConnected) return;
  const texts = [...g.querySelectorAll<SVGTextElement>('text')];
  let minX = Infinity, maxX = -Infinity;
  for (const t of texts) {
    let b: DOMRect;
    try { b = t.getBBox(); } catch { return; }
    if (!b.width) return; // not laid out yet (hidden stage)
    minX = Math.min(minX, b.x); maxX = Math.max(maxX, b.x + b.width);
  }
  const padX = Number(rect.dataset.padX ?? '0');
  rect.setAttribute('x', (minX - padX).toFixed(1));
  rect.setAttribute('width', (maxX - minX + 2 * padX).toFixed(1));
}

/** Ascent and descent of the title lettering as fractions of font size: enough
 *  for the tall loops of the handwriting faces. */
const TITLE_ASCENT = 0.85;
const TITLE_DESCENT = 0.3;

let measureCtx: CanvasRenderingContext2D | null | undefined;

/** Advance width of a line of text in the poster's font, from a canvas; falls
 *  back to the average-glyph estimate when no canvas is available. */
function measureText(s: string, size: number, weight: number, family: string): number {
  if (measureCtx === undefined) measureCtx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (!measureCtx) return textWidth(s, size);
  measureCtx.font = `${weight} ${size}px ${family}`;
  return measureCtx.measureText(s).width;
}

/** Orient a node's primary label: rotate it about its anchor by the node's tilt
 *  (radians, from the fill algorithm or arrow-key rotation) plus a 180° flip when
 *  `n.flipped` is set. Flipping also swaps a side-anchored label's text-anchor
 *  (start↔end) so it still reads on the same spoke, mirrored across the pivot.
 *
 *  Reads the pivot from `data-ax`/`data-ay` and the un-flipped anchor from
 *  `data-anchor` (set at render), so both the initial render and the live drag
 *  handler can call it without threading geometry through. */
export function orientLabel(label: SVGGraphicsElement, n: LayoutNode): void {
  const ax = Number(label.dataset.ax ?? '0');
  const ay = Number(label.dataset.ay ?? '0');
  const raw = ((n.tilt ?? 0) * 180) / Math.PI + (n.flipped ? 180 : 0);
  // Lock rotation to fixed buckets — no fractional degrees between them.
  const deg = Math.round(raw / ROTATE_BUCKET_DEG) * ROTATE_BUCKET_DEG;
  const s = n.fontScale ?? 1;
  // Compose rotation and label-scale, both about the label's pivot (ax, ay), so
  // resized labels stay anchored where their leader line meets them.
  const parts: string[] = [];
  if (Math.abs(deg) >= 1e-2) parts.push(`rotate(${deg.toFixed(2)} ${ax.toFixed(1)} ${ay.toFixed(1)})`);
  if (Math.abs(s - 1) > 1e-3) parts.push(`translate(${ax.toFixed(1)} ${ay.toFixed(1)}) scale(${s.toFixed(3)}) translate(${(-ax).toFixed(1)} ${(-ay).toFixed(1)})`);
  if (parts.length) label.setAttribute('transform', parts.join(' '));
  else label.removeAttribute('transform');

  const base = label.dataset.anchor;
  if (base) {
    const flipped = base === 'start' ? 'end' : base === 'end' ? 'start' : base;
    label.setAttribute('text-anchor', n.flipped ? flipped : base);
  }
}
