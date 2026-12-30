// print-svg — physical print geometry for SVG export.
//
// VENDORED from the author's print-svg library. Change it there and
// copy it back rather than editing it here. Being a copy of a whole library, it
// keeps exports this app does not call (cropMarksFor, printSizeSummary,
// pointsPerUnit's siblings, downloadSvgText, the size-preset helpers).
//
// Pure functions and types with no DOM access (download.ts is the one
// exception, kept in its own module), so it also runs under Node.

export {
  MARK_CLEAR_IN, MARK_GAP_IN, MARK_LEN_IN, RECOMMENDED_BLEED_IN,
  cropMarkGapIn, inset, orientedSizeIn, outerMarginIn, pointsPerUnit, printGeometry,
  type Box, type PrintFit, type PrintGeometry, type PrintOptions,
} from './geometry';

export {
  CUSTOM_PRINT_SIZE_ID, NO_PRINT_SIZE_ID, PRINT_SIZES, printSizeOf, printSizePreset,
  type PrintSizePreset,
} from './sizes';

export {
  cropMarkSegments, cropMarkStrokeWidth, cropMarksFor,
  type MarkSegment,
} from './marks';

export { printHeaderComment, printSizeSummary } from './header';

// Deliberately NOT re-exported: `./download`, which needs a DOM. Import it
// directly (`print-svg/download`) from browser code, so a Node consumer
// pulling in the geometry never drags `document` in behind it.
