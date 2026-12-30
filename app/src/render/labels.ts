// Shared label-fitting math so the layout (circle sizing) and the renderer
// (actual <text>) agree on how an intermediate family/genus name is packed
// inside its circle. Kept font-agnostic via a single average-advance factor;
// Caveat is a condensed handwriting face, so ~0.40em per glyph is a good fit.

const CHAR_ADVANCE = 0.40;   // average Caveat glyph width as a fraction of font-size
const LINE_HEIGHT = 1.02;    // line box height as a fraction of font-size
const PAD = 0.85;            // fraction of the radius the text half-diagonal may occupy

export interface CircleLabel {
  lines: string[];
  fontSize: number;
  /** Circle radius needed to enclose the text with a little padding. */
  radius: number;
}

/** Width of a string at a given font size, in px. */
export function textWidth(s: string, fs: number): number {
  return s.length * fs * CHAR_ADVANCE;
}

/** Label for an intermediate node: informal name plus scientific in parens when
 *  a common name exists (e.g. "Swifts (Apodidae)"), else just the scientific. */
export function circleLabelText(common: string | undefined, name: string): string {
  return common ? `${common} (${name})` : name;
}

/** Labels longer than this take two lines on a two-name leaf. */
const LEAF_WRAP_CHARS = 44;

/** Lines of a two-name leaf label, "Swifts (Apodidae)": one, wrapped only when long,
 *  so a run of them keeps the rhythm of the single-name lists on the other posters. */
export function leafLabelLines(common: string, name: string): string[] {
  const text = circleLabelText(common, name);
  return text.length > LEAF_WRAP_CHARS ? wrap(text) : [text];
}

/** Split only on natural separators (space/hyphen), balanced around the middle.
 *  Single tokens (scientific genus/family names) stay on one line — a mid-word
 *  hard split reads badly on a handwriting poster. */
function wrap(name: string): string[] {
  const tokens = name.split(/(?<=[ -])/); // keep separators attached to the left token
  if (tokens.length < 2) return [name];
  const total = name.length;
  let acc = 0, brk = 1;
  for (let i = 0; i < tokens.length - 1; i++) {
    acc += tokens[i].length;
    brk = i + 1;
    if (acc >= total / 2) break;
  }
  return [tokens.slice(0, brk).join('').trim(), tokens.slice(brk).join('').trim()];
}

function radiusFor(lines: string[], fs: number): number {
  const w = Math.max(...lines.map((l) => textWidth(l, fs)));
  const h = lines.length * fs * LINE_HEIGHT;
  return Math.hypot(w / 2, h / 2) / PAD;
}

/**
 * Choose a font size (and, for multi-word names, a wrap) to fit `name` inside a
 * modestly-sized circle, and report the radius that circle needs. We shrink the
 * font from `preferredFs` toward `minFs` to hit `maxRadius`, and only grow the
 * circle past `maxRadius` if even the smallest font won't fit.
 */
export function fitCircleLabel(
  name: string,
  preferredFs = 12,
  minFs = 8,
  maxRadius = 22,
): CircleLabel {
  const lines = wrap(name);
  let best: CircleLabel | null = null;
  for (let fs = preferredFs; fs >= minFs; fs -= 0.5) {
    const radius = radiusFor(lines, fs);
    if (radius <= maxRadius) return { lines, fontSize: fs, radius };
    best = { lines, fontSize: fs, radius };
  }
  return best!; // didn't fit at minFs — circle grows to hold it
}
