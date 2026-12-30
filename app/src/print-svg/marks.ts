// Crop marks, as coordinates rather than elements.
//
// Four L-shaped corner pairs showing where the knife falls. Each arm starts
// `gapIn` out from the trim — clear of the bleed, so a mark never prints inside
// the live area — and runs MARK_LEN_IN further out into the slug.
//
// Returning plain segments is what lets both consumers share this: one builds
// <line> elements with createElementNS, the other concatenates markup, and
// neither has to reimplement where the arms go.

import { MARK_LEN_IN, type Box, type PrintGeometry } from './geometry';

/** A crop-mark arm, in artwork user units. */
export interface MarkSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/**
 * The eight arms — two per corner — for a trim box.
 *
 * `gapIn` should come from `cropMarkGapIn(bleedIn)` so the marks clear the bleed;
 * passing a smaller value puts them on the poster.
 */
export function cropMarkSegments(trim: Box, uPerIn: number, gapIn: number): MarkSegment[] {
  const { x: left, y: top, w, h } = trim;
  const right = left + w;
  const bottom = top + h;
  const len = uPerIn * MARK_LEN_IN;
  const gap = uPerIn * gapIn;

  const out: MarkSegment[] = [];
  for (const [cx, cy, sx, sy] of [
    [left, top, -1, -1], [right, top, 1, -1],
    [left, bottom, -1, 1], [right, bottom, 1, 1],
  ] as const) {
    // Horizontal arm, then vertical, both running away from the corner.
    out.push({ x1: cx + sx * gap, y1: cy, x2: cx + sx * (gap + len), y2: cy });
    out.push({ x1: cx, y1: cy + sy * gap, x2: cx, y2: cy + sy * (gap + len) });
  }
  return out;
}

/**
 * A hairline that survives platemaking at this scale: 0.008 in ≈ 0.58 pt, the
 * usual weight for a registration mark. Floored at 0.5 user units so a mark is
 * still visible in a small on-screen artwork.
 */
export function cropMarkStrokeWidth(uPerIn: number): number {
  return Math.max(0.5, uPerIn * 0.008);
}

/** Convenience for the common case: the arms for a resolved geometry. */
export function cropMarksFor(geo: PrintGeometry, gapIn: number): MarkSegment[] {
  return cropMarkSegments(geo.trim, geo.uPerIn, gapIn);
}
