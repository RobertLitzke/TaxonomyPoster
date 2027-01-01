// print-svg — physical print geometry for SVG export.
//
// A dependency-free library, copied into this repo so it builds on its own.
// Being a whole library, it exports a few things this app does not call.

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
