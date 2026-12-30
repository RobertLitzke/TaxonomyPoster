// Hex color parsing, shared by the palette math, the renderer and the CMYK model
// so every module agrees on what a color string means.

/** Strict `#rgb` / `#rrggbb`, case-insensitive. */
export const HEX_RE = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;

export function isHex(s: unknown): s is string {
  return typeof s === 'string' && HEX_RE.test(s.trim());
}

/** `#rrggbb` or `#rgb` -> [r, g, b] in 0..255. Anything unparseable reads as
 *  black, so callers that must not guess should check {@link isHex} first. */
export function parseHex(hex: string): [number, number, number] {
  let h = hex.trim().replace('#', '');
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  const n = parseInt(h.slice(0, 6), 16);
  if (Number.isNaN(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** [r, g, b] in 0..255 (clamped, rounded) -> `#rrggbb`. */
export function toHex(r: number, g: number, b: number): string {
  const c = (n: number) => Math.round(Math.max(0, Math.min(255, n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}
