// Small numeric helpers shared across the renderer, exporter and layout code.

/** An axis-aligned box: top-left corner plus size, in poster user units. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

/** Round to `dp` decimal places (default 1), for tidy SVG attribute values. */
export function round(v: number, dp = 1): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

/** Parse an SVG `viewBox` string. Null unless all four numbers are finite and
 *  the size is positive. */
export function parseViewBox(vb: string | null | undefined): Rect | null {
  if (!vb) return null;
  const [x, y, w, h] = vb.trim().split(/[\s,]+/).map(Number);
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

/** The intersection of two boxes (zero-sized when they do not overlap). */
export function intersectRect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  const r = Math.min(a.x + a.w, b.x + b.w), btm = Math.min(a.y + a.h, b.y + b.h);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, btm - y) };
}
