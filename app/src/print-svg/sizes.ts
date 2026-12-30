// Standard trim sizes, as poster printers actually stock them: US frame sizes,
// the ISO A series, and the two common architectural/movie formats.
//
// Every size is listed portrait (width ≤ height); `orientedSizeIn` in geometry.ts
// turns one landscape. ISO sizes are the millimetre standard converted to inches
// and rounded to 0.01 in, which is under a third of a millimetre — well inside the
// tolerance of any trim.

/** One entry in a print-size picker. `sizeIn` of `null` means "no physical size":
 *  the export keeps screen sizing and a printer has to be told the scale. */
export interface PrintSizePreset {
  id: string;
  label: string;
  sizeIn: [number, number] | null;
}

export const PRINT_SIZES: PrintSizePreset[] = [
  { id: 'match', label: 'Match artwork (screen sizing)', sizeIn: null },
  { id: '8.5x11', label: '8.5 × 11 in (letter — proof)', sizeIn: [8.5, 11] },
  { id: '11x14', label: '11 × 14 in', sizeIn: [11, 14] },
  { id: '11x17', label: '11 × 17 in (tabloid)', sizeIn: [11, 17] },
  { id: '12x18', label: '12 × 18 in', sizeIn: [12, 18] },
  { id: '16x20', label: '16 × 20 in', sizeIn: [16, 20] },
  { id: '18x24', label: '18 × 24 in', sizeIn: [18, 24] },
  { id: '20x30', label: '20 × 30 in', sizeIn: [20, 30] },
  { id: '24x30', label: '24 × 30 in', sizeIn: [24, 30] },
  { id: '24x36', label: '24 × 36 in', sizeIn: [24, 36] },
  { id: '27x40', label: '27 × 40 in (one-sheet)', sizeIn: [27, 40] },
  { id: '30x40', label: '30 × 40 in', sizeIn: [30, 40] },
  { id: '36x48', label: '36 × 48 in', sizeIn: [36, 48] },
  { id: 'a4', label: 'A4 (210 × 297 mm — proof)', sizeIn: [8.27, 11.69] },
  { id: 'a3', label: 'A3 (297 × 420 mm)', sizeIn: [11.69, 16.54] },
  { id: 'a2', label: 'A2 (420 × 594 mm)', sizeIn: [16.54, 23.39] },
  { id: 'a1', label: 'A1 (594 × 841 mm)', sizeIn: [23.39, 33.11] },
  { id: 'a0', label: 'A0 (841 × 1189 mm)', sizeIn: [33.11, 46.81] },
  { id: 'b2', label: 'B2 (500 × 707 mm)', sizeIn: [19.69, 27.83] },
  { id: 'custom', label: 'Custom…', sizeIn: [24, 36] },
];

/** The id every picker should start on: no physical size, nothing claimed. */
export const NO_PRINT_SIZE_ID = 'match';
/** The id whose size comes from the caller's own two fields. */
export const CUSTOM_PRINT_SIZE_ID = 'custom';

export function printSizePreset(id: string): PrintSizePreset | undefined {
  return PRINT_SIZES.find((s) => s.id === id);
}

/**
 * Resolve a picker's state to a trim size in inches, honouring a custom entry.
 *
 * Returns `null` for "match artwork" and for any unknown id — both mean the same
 * thing to a caller, which is "do not apply a physical size".
 */
export function printSizeOf(
  sizeId: string,
  customIn?: [number, number] | null,
): [number, number] | null {
  if (sizeId === CUSTOM_PRINT_SIZE_ID) return customIn ?? null;
  return printSizePreset(sizeId)?.sizeIn ?? null;
}
