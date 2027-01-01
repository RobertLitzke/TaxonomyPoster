// Color palettes. Each palette provides a background, ink, a dark hub color,
// and a ring of muted hues assigned one-per-order. Descendant nodes use lighter
// tints of their order's hue, so each cluster reads as a color family.

import { K100_HEX } from './cmyk';
import { clamp01 } from '../util/math';
import { parseHex, toHex } from '../util/color';

export interface Palette {
  id: string;
  label: string;
  background: string;
  ink: string;          // primary text
  inkSoft: string;      // secondary text
  hub: string;          // center node fill
  hubText: string;
  hues: string[];       // one per order (cycled)
}

export const PALETTES: Palette[] = [
  {
    id: 'forest-earth',
    label: 'Forest & Earth',
    background: '#f4f1e9',
    ink: '#3a352c',
    inkSoft: '#7d7565',
    hub: '#2f3b2f',
    hubText: '#f4f1e9',
    hues: [
      '#5a7052', // moss
      '#a5745a', // clay
      '#6d7b8a', // stone-blue
      '#b0894a', // ochre
      '#4f7c6b', // spruce-teal
      '#9c5f4e', // brick / red-tan
      '#94a37d', // lichen
      '#8f7a9c', // muted plum
      '#41693f', // fern
      '#c09a5e', // warm straw
      '#5c6f66', // slate-green
      '#8a6d4b', // bark
      '#7d8c5a', // olive
      '#7a6f9a', // dusk violet
      '#b07d64', // terracotta
      '#4d6f86', // deep denim
      '#a8996a', // dry grass
      '#66896f', // sage
    ],
  },
  {
    id: 'frost-sage',
    label: 'Frost & Sage',
    background: '#eef1f0',
    ink: '#31403f',
    inkSoft: '#6f8281',
    hub: '#2b3d40',
    hubText: '#eef1f0',
    hues: [
      '#6f8f88', '#9a8390', '#9db69f', '#5f7d84', '#b3a58c',
      '#7d94a6', '#6d8c7a', '#a98d84', '#82977f', '#5c7a76',
      '#8b8fae', '#748a95', '#8aa0a6', '#a7b0a0', '#7f6f83',
      '#a0aab2', '#6b8a6a', '#c0a596',
    ],
  },
  {
    id: 'coastal-pnw',
    label: 'Coastal PNW',
    background: '#f0ede6',
    ink: '#39383a',
    inkSoft: '#7c7a78',
    hub: '#33413f',
    hubText: '#f0ede6',
    hues: [
      '#5f7d7a', // tidepool teal
      '#a08a6f', // wet bark
      '#7b8a86', // fog grey-green
      '#9c6f60', // madrona bark (red-tan)
      '#b0a084', // pale sand
      '#587571', // deep spruce
      '#8a8296', // sea-lavender
      '#c0a071', // sunlit sand
      '#6b8079', // kelp
      '#94897a', // silt
      '#5b6f74', // slate
      '#7f8a70', // beach grass
      '#6d7b78', // cedar shadow
      '#9a8c78', // driftwood
      '#4f6e88', // sound blue
      '#8a9490', // stone
      '#a97f6c', // rust
      '#728f6f', // salal
    ],
  },
];

export function paletteById(id: string): Palette {
  return PALETTES.find((p) => p.id === id) ?? PALETTES[0];
}

// --- text ink ---------------------------------------------------------------

/** How the poster's neutral type is inked. `'black'` puts it on the black plate
 *  alone; `'palette'` leaves it in the palette's own near-black. */
export type TextInk = 'palette' | 'black';

/**
 * The palette as the *text* should be inked, given the chosen mode.
 *
 * Only the two ink fields move. Background, hub and the whole hue ring come back
 * untouched, so switching to black-only re-inks the type and recolors nothing —
 * the colored order and superfamily labels keep their hues too, since they carry
 * the poster's color coding and are display sizes that four-color black suits.
 *
 * `inkSoft` collapsing into `ink` is deliberate rather than lazy. A lighter grey
 * is a *screen* of the black plate, and screening 5 pt scientific names is very
 * nearly the failure K-only exists to avoid. So black-only mode trades the ink's
 * tonal step for one solid black and lets size and weight carry the hierarchy.
 */
export function withTextInk(palette: Palette, mode: TextInk = 'palette'): Palette {
  if (mode !== 'black') return palette;
  return { ...palette, ink: K100_HEX, inkSoft: K100_HEX };
}

// --- color math -------------------------------------------------------------

/** How much paler than its order a superfamily added to an old save is drawn. */
export const SPLICED_TINT = 0.4;

/** Mix a color toward white (amount 0..1) — for lighter tints. */
export function tint(hex: string, amount: number): string {
  const [r, g, b] = parseHex(hex);
  return toHex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
}

/** Mix a color toward black (amount 0..1) — for darker strokes. */
export function shade(hex: string, amount: number): string {
  const [r, g, b] = parseHex(hex);
  return toHex(r * (1 - amount), g * (1 - amount), b * (1 - amount));
}

/** Linear RGB mix of two colors: amount 0 → `a`, amount 1 → `b`. Handy for
 *  compositing a semi-transparent color over a background into a solid hex. */
export function mix(a: string, b: string, amount: number): string {
  const [ar, ag, ab] = parseHex(a);
  const [br, bg, bb] = parseHex(b);
  const m = clamp01(amount);
  return toHex(ar + (br - ar) * m, ag + (bg - ag) * m, ab + (bb - ab) * m);
}

// --- HSL helpers (hue-aware recoloring) -------------------------------------
// tint/shade above move toward white/black in RGB; these let the color engine
// rotate hue (for per-family variation) and nudge saturation/lightness while
// staying anchored to a palette hue's mood.

/** hex → [hue 0..360, saturation 0..1, lightness 0..1]. */
function hexToHsl(hex: string): [number, number, number] {
  const [r0, g0, b0] = parseHex(hex);
  const r = r0 / 255, g = g0 / 255, b = b0 / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}

/** [hue, saturation, lightness] → hex. Hue wraps; s/l are clamped. */
function hslToHex(h: number, s: number, l: number): string {
  h = ((h % 360) + 360) % 360;
  s = clamp01(s); l = clamp01(l);
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return toHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/** Rotate hue by `dh` degrees and nudge saturation/lightness (all optional). */
export function adjustHsl(hex: string, { dh = 0, ds = 0, dl = 0 }: { dh?: number; ds?: number; dl?: number }): string {
  const [h, s, l] = hexToHsl(hex);
  return hslToHex(h + dh, s + ds, l + dl);
}

/** Perceptual-ish color distance (redmean-weighted RGB). Used by the order
 *  contrast solver to decide which palette hues read as most-different. */
export function colorDistance(a: string, b: string): number {
  const [r1, g1, b1] = parseHex(a);
  const [r2, g2, b2] = parseHex(b);
  const rm = (r1 + r2) / 2;
  const dr = r1 - r2, dg = g1 - g2, db = b1 - b2;
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}
