// Physical print geometry: turning "this artwork, on an 18 × 24 in sheet" into
// the four nested boxes a print job is actually described by.
//
//   doc    the whole file — trim + bleed, plus a blank slug when crop marks are on
//   bleed  trim + bleed: the area that must carry ink, so a drifting knife still
//          cuts through printed colour instead of paper
//   trim   where the knife falls; the poster's stated size
//   safe   trim minus a keep-clear margin; where type and detail belong
//
// Everything is returned in the artwork's own user units *and* in inches, because
// the caller needs both: user units to position rectangles inside the SVG, inches
// to write `width="24in"` and to tell a preflight check how large 8 units of type
// really sets.
//
// No DOM, no SVG — this module only does arithmetic, so it serves a consumer that
// mutates live elements and one that concatenates strings equally well.

/** An axis-aligned box in the artwork's user units. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** How the artwork meets the trim when their aspect ratios differ. */
export type PrintFit = 'contain' | 'cover';

/** Print/artboard settings for a physically-sized export. `null` (or omitted)
 *  keeps the on-screen sizing. */
export interface PrintOptions {
  /** Trim size in inches, before orientation is applied. */
  sizeIn: [number, number];
  orientation: 'portrait' | 'landscape';
  /** Bleed margin in inches added on every side (0 for none). */
  bleedIn: number;
  cropMarks: boolean;
  /**
   * - `contain` letterboxes: the whole artwork fits inside the trim and the
   *   background fills the leftover bars. Nothing is lost, but the composition
   *   floats in a band unless the aspects already agree.
   * - `cover` bleeds: the artwork is scaled to fill trim + bleed and whatever
   *   overhangs is trimmed off. This is what "full bleed" actually means, and the
   *   only fit where artwork — not just flat background — runs off the edge.
   *
   * Defaults to `contain`, which loses nothing.
   */
  fit?: PrintFit;
  /** Keep-clear margin inside the trim, in inches. Advisory: it is never drawn,
   *  and exists so a preflight pass can flag artwork sitting too near the knife. */
  safeMarginIn?: number;
}

/** Trim-relative gap before a crop mark starts. Marks are held off the bleed edge
 *  as well, so a mark never prints inside the live area. */
export const MARK_GAP_IN = 0.0625;   // 1/16"
/** How far each crop-mark arm runs outward from where it starts. */
export const MARK_LEN_IN = 0.25;     // 1/4"
/** Blank slug kept beyond the marks so they aren't flush with the document edge. */
export const MARK_CLEAR_IN = 0.0625;

/** Bleed a commercial printer expects for a trimmed poster. */
export const RECOMMENDED_BLEED_IN = 0.125;

/** Resolved physical geometry for a print export — every box in artwork user units,
 *  plus the inch dimensions a print shop asks for. */
export interface PrintGeometry {
  /** Artwork user units per inch at this trim size and fit. The conversion factor
   *  behind every physical question: `userUnits / uPerIn` is inches, and
   *  `userUnits * 72 / uPerIn` is points. */
  uPerIn: number;
  /** Trim box: where the knife cuts. */
  trim: Box;
  /** Trim plus bleed: the area that must carry ink. */
  bleed: Box;
  /** Trim minus the safe margin: keep type and detail inside this. */
  safe: Box;
  /** The whole document, including any slug the crop marks need. */
  doc: Box;
  /** What the artwork should be clipped to — the crop in `contain` (a no-op when
   *  the artwork already ends there), the bleed box in `cover`. */
  clip: Box;
  /** Trim size in inches, after orientation. */
  trimWIn: number;
  trimHIn: number;
  /** Document size in inches — what the file's width/height attributes carry. */
  docWIn: number;
  docHIn: number;
  fit: PrintFit;
  /** Letterbox bar thickness in inches on each axis (`contain` only; 0 when the
   *  artwork aspect already matches the trim). */
  barsIn: { x: number; y: number };
}

/** Grow (negative `d`) or shrink (positive `d`) a box on every side. */
export function inset(b: Box, d: number): Box {
  return { x: b.x + d, y: b.y + d, w: Math.max(0, b.w - 2 * d), h: Math.max(0, b.h - 2 * d) };
}

/** The trim size in inches with the orientation applied, longest side following
 *  whichever way round was asked for. */
export function orientedSizeIn(
  sizeIn: readonly [number, number],
  orientation: 'portrait' | 'landscape',
): [number, number] {
  let [w, h] = sizeIn;
  if (orientation === 'landscape' && h > w) [w, h] = [h, w];
  if (orientation === 'portrait' && w > h) [w, h] = [h, w];
  return [w, h];
}

/** Total margin outside the trim, in inches: the bleed, or — with crop marks on —
 *  the bleed plus enough slug for the marks to run into. */
export function outerMarginIn(print: PrintOptions): number {
  const bleedIn = Math.max(0, print.bleedIn);
  if (!print.cropMarks) return bleedIn;
  return cropMarkGapIn(bleedIn) + MARK_LEN_IN + MARK_CLEAR_IN;
}

/** Where a crop mark starts, measured out from the trim. Never inside the bleed:
 *  a mark that printed on the live area would be trimmed into the poster. */
export function cropMarkGapIn(bleedIn: number): number {
  return Math.max(MARK_GAP_IN, Math.max(0, bleedIn));
}

/**
 * Work out every print box for fitting `crop` — the artwork canvas, or the
 * interior of a crop frame — onto a physical sheet.
 *
 * Share this between the exporter and any preflight check, so the warnings
 * describe exactly the file that gets written.
 */
export function printGeometry(crop: Box, print: PrintOptions): PrintGeometry {
  const [tw, th] = orientedSizeIn(print.sizeIn, print.orientation);

  const fit = print.fit ?? 'contain';
  const bleedIn = Math.max(0, print.bleedIn);
  const outerIn = outerMarginIn(print);

  // Units-per-inch: small enough that the crop fits inside the trim (contain), or
  // large enough that the crop covers trim + bleed with something to spare (cover).
  // Both are expressed as user-units-per-inch, so the comparison inverts: a bigger
  // uPerIn means the sheet takes up *less* of the artwork.
  const uPerIn = fit === 'cover'
    ? Math.min(crop.w / (tw + 2 * bleedIn), crop.h / (th + 2 * bleedIn))
    : Math.max(crop.w / tw, crop.h / th);

  const trimW = tw * uPerIn;
  const trimH = th * uPerIn;
  // Centre the trim on the crop, whichever way round the two sizes came out.
  const trim: Box = {
    x: crop.x + (crop.w - trimW) / 2,
    y: crop.y + (crop.h - trimH) / 2,
    w: trimW,
    h: trimH,
  };

  const bleed = inset(trim, -bleedIn * uPerIn);
  const doc = inset(trim, -outerIn * uPerIn);
  const safe = inset(trim, Math.max(0, print.safeMarginIn ?? 0) * uPerIn);

  return {
    uPerIn,
    trim,
    bleed,
    safe,
    doc,
    clip: fit === 'cover' ? bleed : crop,
    trimWIn: tw,
    trimHIn: th,
    docWIn: tw + 2 * outerIn,
    docHIn: th + 2 * outerIn,
    fit,
    barsIn: fit === 'cover'
      ? { x: 0, y: 0 }
      : {
        x: Math.max(0, (trimW - crop.w) / 2 / uPerIn),
        y: Math.max(0, (trimH - crop.h) / 2 / uPerIn),
      },
  };
}

/** User units → points at this trim size. What a preflight check measures type and
 *  stroke weight with. */
export function pointsPerUnit(geo: PrintGeometry): number {
  return 72 / geo.uPerIn;
}
