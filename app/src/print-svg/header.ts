// The spec block at the top of a print export.
//
// An SVG carries its trim size in `width`/`height` and nothing else. Everything a
// print shop asks for next — how much bleed is there, is that slug intentional,
// what colour space is this — has to be written down somewhere, and an XML comment
// at the head of the file is the one place it survives being emailed around and
// opened in whatever the shop uses.

import { orientedSizeIn, type PrintGeometry, type PrintOptions } from './geometry';

function round(v: number, dp = 4): number {
  const f = 10 ** dp;
  return Math.round(v * f) / f;
}

/**
 * Build the header comment for a print export, or `''` when there is nothing to
 * say (no physical size and no caller notes).
 *
 * `extraLines` is appended verbatim — for anything that is specific to one app's
 * artwork, such as which runs must print on the black plate alone. Callers are
 * responsible for keeping those lines free of `--`, which cannot appear inside an
 * XML comment.
 */
export function printHeaderComment(
  geo: PrintGeometry | null,
  print: PrintOptions | null,
  extraLines: string[] = [],
): string {
  const lines: string[] = [];

  if (geo && print) {
    const bars = geo.fit === 'contain' && (geo.barsIn.x > 0.01 || geo.barsIn.y > 0.01)
      ? ` (letterboxed ${round(geo.barsIn.x)} x ${round(geo.barsIn.y)} in bars)`
      : '';
    lines.push(
      `Trim size:  ${round(geo.trimWIn)} x ${round(geo.trimHIn)} in`,
      `Bleed:      ${round(Math.max(0, print.bleedIn))} in on every side`,
      `Document:   ${round(geo.docWIn)} x ${round(geo.docHIn)} in${print.cropMarks ? ' (includes slug for crop marks)' : ''}`,
      `Safe area:  ${round(Math.max(0, print.safeMarginIn ?? 0))} in inside trim`,
      `Fit:        ${geo.fit}${bars}`,
      "Color:      RGB artwork — convert to the printer's CMYK profile before output",
    );
  }

  lines.push(...extraLines);
  if (!lines.length) return '';
  // Two spaces of indent so the block reads as a block when the file is opened in
  // a text editor, which is the only place it will ever be read.
  return `<!--\n  ${lines.join('\n  ')}\n-->\n`;
}

/**
 * A one-line summary of what a print setting will physically produce, for a live
 * readout next to the controls. Deliberately takes the raw options rather than a
 * resolved geometry: a picker should be able to say what the sheet will be before
 * there is any artwork to fit onto it.
 */
export function printSizeSummary(print: PrintOptions | null): string {
  if (!print) return 'Screen sizing — the export carries no physical size.';
  const [tw, th] = orientedSizeIn(print.sizeIn, print.orientation);
  const n = (v: number) => round(v, 2);
  return `Trim ${n(tw)} × ${n(th)} in · ratio ${(tw / th).toFixed(3)}`;
}
