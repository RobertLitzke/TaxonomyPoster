// Print-color support: sRGB ↔ CIELAB, an approximate coated-offset CMYK gamut,
// gamut clamping, ink-coverage estimation and a preflight audit over a poster's
// colors.
//
// Scope and honesty about it: a real soft proof needs the printer's ICC profile.
// Everything here is a *generic coated-stock estimate* built from the ISO 12647-2
// aim values, which is enough to catch the failures that actually bite — a hue no
// four-color press can hit, a dark that exceeds the ink limit, a tint too light to
// hold, small text set in four-color black. It is not a substitute for a proof.

// --- sRGB ↔ CIELAB (D50) ----------------------------------------------------
// D50 throughout, because the ISO 12647-2 aim values below are specified for
// D50/2° — the print world's illuminant. Using the ICC sRGB matrices (which are
// already chromatically adapted to D50) keeps the two ends in the same space.

import { HEX_RE, parseHex as parseHex255, toHex as toHex255 } from '../util/color';
import { clamp } from '../util/math';

const D50 = { x: 0.96422, y: 1.0, z: 0.82521 };

const RGB_TO_XYZ_D50 = [
  [0.4360747, 0.3850649, 0.1430804],
  [0.2225045, 0.7168786, 0.0606169],
  [0.0139322, 0.0971045, 0.7141733],
];
const XYZ_D50_TO_RGB = [
  [3.1338561, -1.6168667, -0.4906146],
  [-0.9787684, 1.9161415, 0.0334540],
  [0.0719453, -0.2289914, 1.4052427],
];

const LAB_E = 216 / 24389;
const LAB_K = 24389 / 27;

export type Lab = [number, number, number];

/** '#rrggbb' (or '#rgb') → three 0..1 channels. */
function parseHex(hex: string): [number, number, number] {
  const [r, g, b] = parseHex255(hex);
  return [r / 255, g / 255, b / 255];
}

/** Three 0..1 channels → '#rrggbb'. */
function toHex(r: number, g: number, b: number): string {
  return toHex255(r * 255, g * 255, b * 255);
}

/** sRGB transfer function (gamma-encoded → linear light). */
function linearize(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
/** Inverse sRGB transfer function (linear light → gamma-encoded). */
function encode(c: number): number {
  return c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
}

export function hexToLab(hex: string): Lab {
  const [r, g, b] = parseHex(hex).map(linearize);
  const m = RGB_TO_XYZ_D50;
  const X = m[0][0] * r + m[0][1] * g + m[0][2] * b;
  const Y = m[1][0] * r + m[1][1] * g + m[1][2] * b;
  const Z = m[2][0] * r + m[2][1] * g + m[2][2] * b;
  const f = (t: number) => (t > LAB_E ? Math.cbrt(t) : (LAB_K * t + 16) / 116);
  const fx = f(X / D50.x), fy = f(Y / D50.y), fz = f(Z / D50.z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

/**
 * Lab (D50) → '#rrggbb'. Channels outside sRGB are clipped, so a Lab value the
 * monitor can't show comes back as its nearest displayable neighbor.
 */
function labToHex(lab: Lab): string {
  const [rl, gl, bl] = labToLinearRgb(lab);
  return toHex(encode(clamp(rl, 0, 1)), encode(clamp(gl, 0, 1)), encode(clamp(bl, 0, 1)));
}

function labToLinearRgb([L, a, b]: Lab): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (f: number) => (f ** 3 > LAB_E ? f ** 3 : (116 * f - 16) / LAB_K);
  const X = inv(fx) * D50.x;
  const Y = (L > LAB_K * LAB_E ? ((L + 16) / 116) ** 3 : L / LAB_K) * D50.y;
  const Z = inv(fz) * D50.z;
  const m = XYZ_D50_TO_RGB;
  return [
    m[0][0] * X + m[0][1] * Y + m[0][2] * Z,
    m[1][0] * X + m[1][1] * Y + m[1][2] * Z,
    m[2][0] * X + m[2][1] * Y + m[2][2] * Z,
  ];
}

/** Chroma (distance from the neutral axis) and hue angle in degrees. */
export function chromaHue([, a, b]: Lab): { c: number; h: number } {
  const c = Math.hypot(a, b);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { c, h };
}

// --- CIEDE2000 --------------------------------------------------------------

/** CIEDE2000 color difference. ~1.0 is the classic just-noticeable threshold;
 *  print shops commonly accept ΔE00 ≤ 2 for a match and flag ≥ 5 as a miss. */
function deltaE2000(lab1: Lab, lab2: Lab): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;
  const rad = Math.PI / 180, deg = 180 / Math.PI;

  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2);
  const Cbar = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cbar ** 7 / (Cbar ** 7 + 25 ** 7)));
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);

  const hp = (b: number, ap: number): number => {
    if (b === 0 && ap === 0) return 0;
    const h = Math.atan2(b, ap) * deg;
    return h < 0 ? h + 360 : h;
  };
  const h1p = hp(b1, a1p), h2p = hp(b2, a2p);

  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp: number;
  if (C1p * C2p === 0) dhp = 0;
  else if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
  else dhp = h2p - h1p > 180 ? h2p - h1p - 360 : h2p - h1p + 360;
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin((dhp * rad) / 2);

  const Lbp = (L1 + L2) / 2;
  const Cbp = (C1p + C2p) / 2;
  let hbp: number;
  if (C1p * C2p === 0) hbp = h1p + h2p;
  else if (Math.abs(h1p - h2p) <= 180) hbp = (h1p + h2p) / 2;
  else hbp = h1p + h2p < 360 ? (h1p + h2p + 360) / 2 : (h1p + h2p - 360) / 2;

  const T = 1
    - 0.17 * Math.cos((hbp - 30) * rad)
    + 0.24 * Math.cos(2 * hbp * rad)
    + 0.32 * Math.cos((3 * hbp + 6) * rad)
    - 0.20 * Math.cos((4 * hbp - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(Cbp ** 7 / (Cbp ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2);
  const Sc = 1 + 0.045 * Cbp;
  const Sh = 1 + 0.015 * Cbp * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;

  return Math.sqrt(
    (dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh),
  );
}

// --- Coated-offset gamut ----------------------------------------------------
// ISO 12647-2 colorimetric aim values for the solid primaries and overprints on
// premium coated stock (paper type 1/2), D50/2°. These are the published press
// aims a commercial four-color job is expected to hit, which makes them a
// reasonable stand-in for "what a poster printer can reproduce".

const PAPER: Lab = [95, 0, -2];
const SOLID_K: Lab = [16, 0, 0];

/** The six chromatic solids, in hue order around the neutral axis. */
const RING: { name: string; lab: Lab }[] = [
  { name: 'Red (M+Y)', lab: [47, 68, 48] },
  { name: 'Yellow', lab: [89, -5, 93] },
  { name: 'Green (C+Y)', lab: [50, -65, 27] },
  { name: 'Cyan', lab: [55, -37, -50] },
  { name: 'Blue (C+M)', lab: [24, 22, -46] },
  { name: 'Magenta', lab: [48, 74, -3] },
];

/** Lightest and darkest the stock can go — paper white and solid black. */
const GAMUT_L_MAX = PAPER[0];
const GAMUT_L_MIN = SOLID_K[0];

/**
 * Screen stand-in for 100% K: the ISO 12647-2 solid-black aim shown in sRGB.
 *
 * Two things make it the right value for K-only text. It is exactly neutral, which
 * is what makes a single-ink separation legitimate at all — one black plate can
 * only print greys. And it previews at the density solid black really reaches on
 * coated stock (L* 16), rather than the #000 a screen would happily show and no
 * press can hit.
 *
 * Note what it is *not*: a hex that {@link separate} turns into C0 M0 Y0 K100.
 * No hex does — a naive RGB→CMYK of any dark neutral comes back as rich black
 * (this one estimates at C65 M65 Y65 K70). K-only is an instruction carried
 * alongside the color, not a property of the color; see {@link ColorUse.ink}.
 */
export const K100_HEX = labToHex(SOLID_K);

/**
 * The gamut boundary as a closed triangle mesh: a hexagonal bipyramid whose ring
 * is the six chromatic solids and whose apexes are paper white and solid black.
 * That is the standard coarse gamut-boundary descriptor — it is star-shaped about
 * the neutral axis (the six solids surround it), so a horizontal ray outward from
 * the axis crosses the surface exactly once, and the crossing distance is the
 * maximum chroma available at that lightness and hue.
 */
const HULL: [Lab, Lab, Lab][] = (() => {
  const tris: [Lab, Lab, Lab][] = [];
  for (let i = 0; i < RING.length; i++) {
    const p = RING[i].lab;
    const q = RING[(i + 1) % RING.length].lab;
    tris.push([PAPER, p, q]);
    tris.push([SOLID_K, p, q]);
  }
  return tris;
})();

/** Möller–Trumbore, in (L, a, b) treated as a Euclidean 3-space. Returns the ray
 *  parameter t ≥ 0 at the hit, or null. */
function rayTriangle(
  origin: Lab, dir: Lab, [v0, v1, v2]: [Lab, Lab, Lab],
): number | null {
  const e1: Lab = [v1[0] - v0[0], v1[1] - v0[1], v1[2] - v0[2]];
  const e2: Lab = [v2[0] - v0[0], v2[1] - v0[1], v2[2] - v0[2]];
  const cross = (a: Lab, b: Lab): Lab => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const dot = (a: Lab, b: Lab): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const p = cross(dir, e2);
  const det = dot(e1, p);
  if (Math.abs(det) < 1e-9) return null;        // ray parallel to the triangle
  const invDet = 1 / det;
  const tv: Lab = [origin[0] - v0[0], origin[1] - v0[1], origin[2] - v0[2]];
  const u = dot(tv, p) * invDet;
  if (u < -1e-6 || u > 1 + 1e-6) return null;
  const q = cross(tv, e1);
  const v = dot(dir, q) * invDet;
  if (v < -1e-6 || u + v > 1 + 1e-6) return null;
  const t = dot(e2, q) * invDet;
  return t >= 0 ? t : null;
}

/**
 * Largest chroma the coated gamut offers at lightness `L` and hue angle `h`
 * (degrees). 0 when `L` is outside the paper-white..solid-black range, where no
 * chromatic color exists at all.
 */
function maxChroma(L: number, h: number): number {
  if (L >= GAMUT_L_MAX || L <= GAMUT_L_MIN) return 0;
  const rad = (h * Math.PI) / 180;
  const origin: Lab = [L, 0, 0];
  const dir: Lab = [0, Math.cos(rad), Math.sin(rad)];
  let best = 0;
  for (const tri of HULL) {
    const t = rayTriangle(origin, dir, tri);
    if (t !== null && t > best) best = t;
  }
  return best;
}

interface GamutResult {
  /** Reproducible on a generic coated four-color press. */
  inGamut: boolean;
  /** Nearest in-gamut color: hue kept, lightness kept where possible, chroma cut. */
  clamped: string;
  /** CIEDE2000 between the original and the clamped proof (0 when in gamut). */
  deltaE: number;
  /** How far past the boundary the chroma sits, in Lab units (0 when in gamut). */
  chromaExcess: number;
  /** Set when the color is lighter than paper white or darker than solid black. */
  lightnessIssue: 'lighter-than-paper' | 'darker-than-ink' | null;
}

/** A hair inside the boundary, so a clamped color round-trips as in-gamut. */
const GAMUT_EPS = 0.35;

/**
 * Check a color against the coated gamut and compute its nearest printable
 * neighbor. Clamping preserves hue angle (a shifted hue is the most visible kind
 * of error), pulls lightness inside the paper/ink range first if it is outside,
 * then cuts chroma to the boundary.
 */
function checkGamut(hex: string): GamutResult {
  const lab = hexToLab(hex);
  const [L] = lab;
  const { c, h } = chromaHue(lab);

  let lightnessIssue: GamutResult['lightnessIssue'] = null;
  let L2 = L;
  if (L > GAMUT_L_MAX) { lightnessIssue = 'lighter-than-paper'; L2 = GAMUT_L_MAX - GAMUT_EPS; }
  else if (L < GAMUT_L_MIN) { lightnessIssue = 'darker-than-ink'; L2 = GAMUT_L_MIN + GAMUT_EPS; }

  const limit = Math.max(0, maxChroma(L2, h) - GAMUT_EPS);
  const excess = Math.max(0, c - limit);
  const inGamut = !lightnessIssue && excess <= 0;
  if (inGamut) return { inGamut: true, clamped: hex, deltaE: 0, chromaExcess: 0, lightnessIssue: null };

  const c2 = Math.min(c, limit);
  const rad = (h * Math.PI) / 180;
  const proof: Lab = [L2, c2 * Math.cos(rad), c2 * Math.sin(rad)];
  return {
    inGamut: false,
    clamped: labToHex(proof),
    deltaE: deltaE2000(lab, proof),
    chromaExcess: excess,
    lightnessIssue,
  };
}

/** The nearest coated-gamut color, or the input when it is already printable. */
export function clampToGamut(hex: string): string {
  return checkGamut(hex).clamped;
}

// --- ink separation ---------------------------------------------------------
// A skeleton-black separation with light under-color removal, tuned so its
// totals land where a general coated profile's do: sRGB black separates to
// C75 M75 Y75 K90 (314%), against roughly C75 M68 Y67 K90 (300%) for GRACoL
// rich black, and a mid grey to about 150%. It still treats the three chromatic
// inks as perfect complements of R, G and B (no gray balance), so individual
// channels are indicative only; the total coverage is the number it is for.

/** Neutral level at which black ink starts being generated. */
const K_START = 0.30;
/** Fraction of the generated black that is removed from the chromatic inks. */
const UCR = 0.28;
/** Densest black the model will lay down. */
const K_MAX = 0.90;

export interface Separation { c: number; m: number; y: number; k: number; }

/** Estimated CMYK separation, each ink 0..1. */
export function separate(hex: string): Separation {
  const [r, g, b] = parseHex(hex);
  const c0 = 1 - r, m0 = 1 - g, y0 = 1 - b;
  const floor = Math.min(c0, m0, y0);
  const k = floor <= K_START ? 0 : K_MAX * ((floor - K_START) / (1 - K_START));
  const cut = k * UCR;
  return {
    c: clamp(c0 - cut, 0, 1),
    m: clamp(m0 - cut, 0, 1),
    y: clamp(y0 - cut, 0, 1),
    k: clamp(k, 0, 1),
  };
}

/** Estimated total area coverage (sum of the four inks) as a percentage. */
function totalInk(hex: string): number {
  const s = separate(hex);
  return (s.c + s.m + s.y + s.k) * 100;
}

/** Format a separation the way a press check quotes it: "C12 M8 Y14 K62". */
function formatSeparation(s: Separation): string {
  const p = (v: number) => Math.round(v * 100);
  return `C${p(s.c)} M${p(s.m)} Y${p(s.y)} K${p(s.k)}`;
}

// --- preflight audit --------------------------------------------------------

/** Typical total-ink limit for sheet-fed coated stock; web presses run lower. */
const DEFAULT_INK_LIMIT = 300;
/** Below this, a tint tends to drop out or band on press. */
const MIN_HOLDABLE_TINT = 4;
/** A color this dark and this neutral is one a print shop would want as 100% K. */
const RICH_BLACK_L = 28;
const RICH_BLACK_CHROMA = 10;
/** Chroma a color declared K-only must stay under. One black plate prints greys
 *  and nothing else, so a hue here means the declaration is wrong, not the color.
 *  The renderer uses the same bound to decide which text runs to tag K-only, so
 *  the tag and this audit can never disagree. */
export const K_ONLY_CHROMA = 2;

export type ColorIssueKind =
  | 'out-of-gamut' | 'ink-limit' | 'light-tint' | 'four-color-black'
  | 'paper-white' | 'max-black' | 'k-only';

/** `error` will visibly go wrong on press; `warning` is a judgement call worth a
 *  look; `note` is how print physics differs from the screen, not a defect. */
export type Severity = 'error' | 'warning' | 'note';

/** Sort key for {@link Severity}: errors first. */
export const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, note: 2 };

/** Chroma excess (Lab units) past which an out-of-gamut color is a hard error
 *  rather than a marginal one the press will land close enough to. */
const GAMUT_ERROR_EXCESS = 5;

export interface ColorIssue {
  kind: ColorIssueKind;
  severity: Severity;
  hex: string;
  /** Where this color is used, e.g. "Passeriformes (order fill)". */
  where: string;
  /** How many places in the poster use this exact color. */
  uses: number;
  message: string;
  /** Suggested replacement, when there is a sensible one. */
  suggested?: string;
  /** ΔE00 to the suggestion (out-of-gamut only). */
  deltaE?: number;
  /** Estimated total area coverage, %. */
  ink: number;
  separation: Separation;
}

/** One color as it is used in the poster, for {@link auditColors}. */
export interface ColorUse {
  hex: string;
  /** Human-readable role, e.g. "Anseriformes fill" or "background". */
  where: string;
  /** Text roles get the four-color-black check; fills and strokes don't. */
  role?: 'text' | 'fill' | 'stroke' | 'background';
  /**
   * `'k'` when the export declares this color as black ink only. K-only is an
   * *instruction* that travels with the file, not something readable off the hex
   * (see {@link K100_HEX}), so the audit has to be told. Declared colors are
   * separated as a black tint and skip the checks that only apply to a four-ink
   * build — four-color black above all, which is the point of declaring it.
   */
  ink?: 'k';
}

export interface ColorAudit {
  issues: ColorIssue[];
  /** Distinct colors examined. */
  colorCount: number;
  /** Highest estimated coverage found, %. */
  maxInk: number;
  /** The color that hit {@link maxInk}. */
  maxInkHex: string;
  inkLimit: number;
  /** Distinct colors that no coated press can reproduce (severity error or warning). */
  outOfGamut: number;
}

/**
 * The black tint (0..1) that lands a neutral at lightness `L`, interpolated
 * between paper white and solid K. Indicative only — a real tint-to-lightness
 * curve bends with dot gain — but enough to say "this is a screen, not a solid".
 */
function kTint(L: number): number {
  return clamp((GAMUT_L_MAX - L) / (GAMUT_L_MAX - GAMUT_L_MIN), 0, 1);
}

/**
 * Audit every color a poster uses against the coated-stock model. Colors are
 * de-duplicated by hex — a palette hue shared by 200 species is one finding, not
 * two hundred — and each finding records how many places use it.
 */
export function auditColors(uses: ColorUse[], inkLimit = DEFAULT_INK_LIMIT): ColorAudit {
  // Keyed by hex *and* ink declaration: the same value used as K-only text and as
  // a four-ink fill is two different things on the plate, and merging them would
  // let one silence the other's findings.
  const byHex = new Map<string, { hex: string; where: string; uses: number; roles: Set<string>; kOnly: boolean }>();
  for (const u of uses) {
    const hex = u.hex.toLowerCase();
    if (!HEX_RE.test(hex)) continue;
    const kOnly = u.ink === 'k';
    const key = kOnly ? `${hex}|k` : hex;
    const e = byHex.get(key);
    if (e) { e.uses++; e.roles.add(u.role ?? 'fill'); }
    else byHex.set(key, { hex, where: u.where, uses: 1, roles: new Set([u.role ?? 'fill']), kOnly });
  }

  const issues: ColorIssue[] = [];
  let maxInk = 0, maxInkHex = '#000000';
  let outOfGamut = 0;

  for (const meta of byHex.values()) {
    const hex = meta.hex;
    const lab = hexToLab(hex);
    const { c: chroma } = chromaHue(lab);

    // Declared black-only: separated as a tint of the black plate, so none of the
    // four-ink checks below apply. A single plate cannot be out of register with
    // itself, cannot exceed an ink limit, and has no hue to fall out of gamut.
    if (meta.kOnly) {
      const k = kTint(lab[0]);
      const sep: Separation = { c: 0, m: 0, y: 0, k };
      const ink = k * 100;
      if (ink > maxInk) { maxInk = ink; maxInkHex = hex; }
      const base = { hex, where: meta.where, uses: meta.uses, ink, separation: sep };
      if (chroma > K_ONLY_CHROMA) {
        // A guard on the declaration, not on the press: whatever produced this
        // color did not neutralize it, so "black only" cannot be honoured.
        issues.push({
          ...base, kind: 'k-only', severity: 'warning',
          message: `Marked as black-ink-only text but is not neutral (chroma ${chroma.toFixed(1)}) — one black plate prints greys, so this color cannot separate to K alone.`,
          suggested: K100_HEX,
        });
      } else {
        issues.push({
          ...base, kind: 'k-only', severity: 'note',
          message: `Set in black ink only — ${formatSeparation(sep)}, one plate, so there is nothing for a misregistered press to fringe.`
            + ` The exported SVG marks these runs; keep them K-only through the CMYK conversion, because a plain RGB→CMYK re-separates ${hex} as four-color black.`,
        });
      }
      continue;
    }

    const sep = separate(hex);
    const ink = (sep.c + sep.m + sep.y + sep.k) * 100;
    if (ink > maxInk) { maxInk = ink; maxInkHex = hex; }
    const base = { hex, where: meta.where, uses: meta.uses, ink, separation: sep };

    const g = checkGamut(hex);
    if (g.lightnessIssue === 'lighter-than-paper') {
      // Lighter than the stock is not a defect — it is what bare paper looks like.
      // Only a *saturated* color above paper white (a fluorescent yellow, say)
      // actually loses something, because its chroma dies along with the lightness.
      if (chroma > 20) {
        outOfGamut++;
        issues.push({
          ...base, kind: 'out-of-gamut', severity: 'error',
          message: `Brighter than paper white and too saturated to survive there — press-bound it drops to a pale tint (ΔE00 ${g.deltaE.toFixed(1)}).`,
          suggested: g.clamped, deltaE: g.deltaE,
        });
      } else {
        issues.push({
          ...base, kind: 'paper-white', severity: 'note',
          message: `Lighter than coated paper white (L* ${lab[0].toFixed(0)} vs ${GAMUT_L_MAX}) — this area prints as the bare stock, so its exact shade comes from the paper you pick, not the file.`,
        });
      }
    } else if (g.lightnessIssue === 'darker-than-ink') {
      issues.push({
        ...base, kind: 'max-black', severity: 'note',
        message: `Darker than solid ink can go (L* ${lab[0].toFixed(0)} vs ${GAMUT_L_MIN}) — it prints as the densest black on the sheet, a touch lighter than it looks on screen.`,
        suggested: g.clamped, deltaE: g.deltaE,
      });
    } else if (!g.inGamut) {
      outOfGamut++;
      const hard = g.chromaExcess > GAMUT_ERROR_EXCESS;
      issues.push({
        ...base, kind: 'out-of-gamut', severity: hard ? 'error' : 'warning',
        message: hard
          ? `${g.chromaExcess.toFixed(0)} Lab units more saturated than a coated press can reach — it will shift noticeably (ΔE00 ${g.deltaE.toFixed(1)}).`
          : `Just past the coated gamut by ${g.chromaExcess.toFixed(1)} Lab units — the press will land close (ΔE00 ${g.deltaE.toFixed(1)}), but not exact.`,
        suggested: g.clamped, deltaE: g.deltaE,
      });
    }

    if (ink > inkLimit) {
      issues.push({
        ...base, kind: 'ink-limit', severity: 'error',
        message: `Estimated ${ink.toFixed(0)}% total ink, over the ${inkLimit}% limit — risks set-off, slow drying and mottling.`,
        suggested: reduceInk(hex, inkLimit),
      });
    }

    const maxTint = Math.max(sep.c, sep.m, sep.y, sep.k) * 100;
    if (maxTint > 0 && maxTint < MIN_HOLDABLE_TINT) {
      issues.push({
        ...base, kind: 'light-tint', severity: 'warning',
        message: `Every ink under ${MIN_HOLDABLE_TINT}% (heaviest is ${maxTint.toFixed(1)}%) — likely to drop out or band rather than print evenly.`,
      });
    }

    if (meta.roles.has('text')) {
      const chromatic = (sep.c + sep.m + sep.y) * 100;
      if (lab[0] < RICH_BLACK_L && chroma < RICH_BLACK_CHROMA && chromatic > 30) {
        issues.push({
          ...base, kind: 'four-color-black', severity: 'warning',
          message: `Near-neutral dark used for text separates to ${formatSeparation(sep)} — four-color text goes fuzzy if the press misregisters. Small text is safer in 100% K.`,
          suggested: K100_HEX,
        });
      }
    }
  }

  issues.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.uses - a.uses);

  return { issues, colorCount: byHex.size, maxInk, maxInkHex, inkLimit, outOfGamut };
}

/**
 * Lighten a color just enough to bring its estimated coverage under `limit`.
 * Lightness is the lever that moves coverage most directly, so this walks L up in
 * small steps with hue and chroma held, and returns the first value that clears.
 */
function reduceInk(hex: string, limit: number): string {
  const lab = hexToLab(hex);
  const { c, h } = chromaHue(lab);
  const rad = (h * Math.PI) / 180;
  for (let L = lab[0]; L <= GAMUT_L_MAX; L += 0.5) {
    const cap = Math.min(c, Math.max(0, maxChroma(L, h) - GAMUT_EPS));
    const candidate = labToHex([L, cap * Math.cos(rad), cap * Math.sin(rad)]);
    if (totalInk(candidate) <= limit) return candidate;
  }
  return labToHex([GAMUT_L_MAX - GAMUT_EPS, 0, 0]);
}
