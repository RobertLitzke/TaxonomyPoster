// Preflight: everything worth knowing before a poster goes to a printer.
//
// Two halves. The geometry half measures the live SVG against the physical trim
// the export will produce — what falls off the knife, how small the type really
// is at that size, whether the bleed is deep enough. The color half reads every
// color off the rendered poster and runs it through the coated-CMYK model in
// `cmyk.ts`.
//
// Everything is measured against the SAME `printGeometry()` the exporter uses, so
// a clean report describes the file that actually gets written.

import type { Frame } from '../interaction/frame';
import type { LayoutNode, LayoutResult } from '../types';
import { SEVERITY_ORDER, auditColors, type ColorAudit, type ColorIssue, type ColorUse, type Severity } from './cmyk';
import { RECOMMENDED_BLEED_IN, pointsPerUnit, printGeometry, type PrintOptions } from '../print-svg';
import type { DecorImage } from './decor';
import { HEX_RE, toHex } from '../util/color';
import { intersectRect, type Rect } from '../util/math';

export interface PreflightFinding {
  severity: Severity;
  title: string;
  detail: string;
  /** A concrete thing the user can do about it, when there is one. */
  fix?: string;
}

export interface PreflightReport {
  findings: PreflightFinding[];
  color: ColorAudit;
  /** Physical summary, for the header line. Null when no trim size is set. */
  physical: {
    trimWIn: number; trimHIn: number;
    docWIn: number; docHIn: number;
    bleedIn: number;
    fit: 'contain' | 'cover';
    /** Smallest text on the poster, in points at the chosen trim size. */
    minTextPt: number;
    /** Thinnest stroke on the poster, in points at the chosen trim size. */
    minStrokePt: number;
  } | null;
  errors: number;
  warnings: number;
}

export interface PreflightInput {
  /** The live poster SVG (measured, never modified). Colors are read off it too. */
  svg: SVGSVGElement;
  result: LayoutResult;
  frame: Frame | null;
  print: PrintOptions | null;
  /** Placed decorative images, checked for trim crossings and — for bitmaps —
   *  whether they still hold up at the print size. */
  decor?: DecorImage[];
  inkLimit?: number;
}

/** Smallest type that reliably holds on a coated offset press. */
const MIN_TEXT_PT = 5;
/** Thinnest line that survives platemaking; below this it breaks up. */
const MIN_STROKE_PT = 0.25;
/** Effective resolution a placed bitmap should hit at final size. 300 is the aim;
 *  below 150 the pixels are visible on a poster held at arm's length. */
const AIM_DPI = 300;
const MIN_DPI = 150;

const SHAPES = 'path, circle, ellipse, line, polyline, polygon, rect';

/** An element's bounding box in its parent's coordinate system (its own transform
 *  applied, so sibling boxes are directly comparable). */
function bboxInParentSpace(el: SVGGraphicsElement): Rect | null {
  let b: DOMRect;
  try { b = el.getBBox(); } catch { return null; }
  if (!b.width && !b.height) return null;
  const m = el.transform.baseVal.consolidate()?.matrix;
  if (!m) return { x: b.x, y: b.y, w: b.width, h: b.height };
  // Map all four corners — a rotated label's axis-aligned box is not its raw box.
  const xs: number[] = [], ys: number[] = [];
  for (const [px, py] of [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]]) {
    xs.push(m.a * px + m.c * py + m.e);
    ys.push(m.b * px + m.d * py + m.f);
  }
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

function contains(outer: Rect, inner: Rect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y
    && inner.x + inner.w <= outer.x + outer.w
    && inner.y + inner.h <= outer.y + outer.h;
}

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

/** A readable name for a node, for the "these labels are at risk" lists. */
function nodeLabel(n: LayoutNode): string {
  return n.node.common || n.node.name;
}

function list(names: string[], max = 6): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} …and ${names.length - max} more`;
}

/**
 * How much an element is scaled relative to poster user units: every transform
 * between it and the top-level layers (a label's fontScale, a decor image's fit
 * to its placement box). `base` is the CTM of an untransformed top-level layer.
 */
function scaleOf(el: SVGGraphicsElement, baseInv: DOMMatrix | null): number {
  if (!baseInv) return 1;
  const m = el.getCTM();
  if (!m) return 1;
  const r = baseInv.multiply(m);
  return Math.sqrt(Math.abs(r.a * r.d - r.b * r.c)) || 1;
}

/** `rgb(r, g, b)` (a computed style) or a hex attribute -> hex, else null. */
function paintHex(v: string | null): string | null {
  if (!v) return null;
  if (HEX_RE.test(v.trim())) return v.trim().toLowerCase();
  const m = /^rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)\s*(?:[,/]\s*([\d.]+%?))?\s*\)$/.exec(v.trim());
  if (!m) return null;
  if (m[4] !== undefined && parseFloat(m[4]) === 0) return null;   // fully transparent
  return toHex(+m[1], +m[2], +m[3]);
}

/**
 * Every opaque color the poster puts on paper, read off the rendered SVG and
 * tagged with where it is used. Reading the page rather than re-deriving colors
 * from the palette means nothing the renderer computes on its own (the family
 * tier's darkened ink, order labels matched to their spokes, count text on a
 * fill) can slip past the audit. Text fills are role `text` so the four-color
 * black check fires on type only, and runs tagged `data-ink="k"` are declared
 * K-only.
 */
function collectColors(input: PreflightInput): ColorUse[] {
  const { svg, result } = input;
  const nodesById = new Map(result.nodes.map((n) => [n.id, n]));
  const linksById = new Map(result.links.map((l) => [l.id, l]));
  const decorById = new Map((input.decor ?? []).map((d) => [d.id, d]));
  const background = svg.querySelector(':scope > rect');
  const uses: ColorUse[] = [];

  const where = (el: Element, isText: boolean): string => {
    if (el === background) return 'page background';
    const decor = el.closest<SVGGElement>('.decor-item');
    if (decor) return `decor image ${decorById.get(decor.dataset.decorId ?? '')?.name ?? ''}`.trim();
    if (el.closest('#title-block')) return 'title block';
    const effect = (el as SVGElement).dataset?.effect;
    if (effect) return effect === 'border' ? 'inset border' : effect;
    const linkId = (el as SVGElement).dataset?.linkId;
    if (linkId) return `connector into ${linksById.get(linkId)?.target.node.name ?? linkId}`;
    const g = el.closest<SVGGElement>('g[data-id]');
    const n = g ? nodesById.get(g.dataset.id ?? '') : undefined;
    if (n) return isText ? `${n.node.name} label` : `${n.node.name} (${n.rank})`;
    return 'artwork';
  };

  for (const el of Array.from(svg.querySelectorAll<SVGElement>(`text, ${SHAPES}`))) {
    if (el.closest('.frame, .edit-only, defs, clipPath, mask, pattern, marker')) continue;
    const isText = el.tagName.toLowerCase() === 'text';
    // Decor artwork is styled through inline styles and inheritance, so it is read
    // from the computed style; everything the renderer draws carries attributes.
    const inDecor = !!el.closest('.decor-item');
    const cs = inDecor ? getComputedStyle(el) : null;
    const fill = paintHex(cs ? cs.fill : el.getAttribute('fill'));
    const stroke = paintHex(cs ? (cs.stroke === 'none' ? null : cs.stroke) : el.getAttribute('stroke'));
    if (fill) {
      const w = where(el, isText);
      uses.push(isText
        ? { hex: fill, where: w, role: 'text', ink: el.getAttribute('data-ink') === 'k' ? 'k' : undefined }
        : { hex: fill, where: `${w}${w === 'page background' ? '' : ' fill'}`, role: el === background ? 'background' : 'fill' });
    }
    // A text stroke is the paper-colored knockout halo, not ink.
    if (stroke && !isText) uses.push({ hex: stroke, where: `${where(el, false)} outline`, role: 'stroke' });
  }
  return uses;
}

/** What to actually do about a color finding. Most kinds want the same line —
 *  "here is the nearest thing a press can hit" — but the two black-text kinds are
 *  about a decision rather than a value, so they say which decision. */
function colorFix(issue: ColorIssue): string | undefined {
  if (issue.kind === 'four-color-black') {
    return `Switch on "Text in black only (100% K)" under Press color — it re-inks every neutral label as ${issue.suggested} on the black plate alone and leaves the artwork's colors as they are.`;
  }
  if (issue.kind === 'k-only') {
    return issue.severity === 'note'
      ? 'Tell the printer the marked text must stay 100% K. In Illustrator, after converting the document to CMYK: click one label, Select ▸ Same ▸ Fill Color, then apply a K-only black swatch.'
      : `A single black plate can only print greys — use ${issue.suggested}, or turn black-only text off.`;
  }
  return issue.suggested && issue.suggested !== issue.hex
    ? `Nearest printable equivalent: ${issue.suggested}`
    : undefined;
}

/**
 * Measure a poster against its print settings and palette. Read-only: the live
 * SVG is inspected via getBBox/getCTM and never mutated.
 */
export function runPreflight(input: PreflightInput): PreflightReport {
  const { svg, result, frame, print } = input;
  const findings: PreflightFinding[] = [];

  const crop: Rect = frame
    ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h }
    : { x: 0, y: 0, w: result.width, h: result.height };

  const color = auditColors(collectColors(input), input.inkLimit);

  // ---- geometry ------------------------------------------------------------
  let physical: PreflightReport['physical'] = null;

  if (!print) {
    findings.push({
      severity: 'warning',
      title: 'No print size set',
      detail: 'The export will carry on-screen sizing, so a printer has nothing to scale it against and will guess. Nothing below can be checked in physical units either — type size, stroke weight and bleed all depend on the trim.',
      fix: 'Pick a trim size under Print size, then run this again.',
    });
  } else {
    const geo = printGeometry(crop, print);
    const ptPerU = pointsPerUnit(geo);
    // What actually reaches paper: inside the knife AND inside the clip. In
    // `contain` the trim is larger than the crop on one axis and the artwork is
    // clipped to the crop, so anything in the letterbox bars is gone too.
    const live = intersectRect(geo.trim, geo.clip);

    // Bleed depth.
    const bleedIn = Math.max(0, print.bleedIn);
    if (bleedIn <= 0) {
      findings.push({
        severity: 'error',
        title: 'No bleed',
        detail: 'The background runs exactly to the trim line. Sheets shift a little as they are cut, so any that drift will show a white sliver along an edge.',
        fix: `Set bleed to ${RECOMMENDED_BLEED_IN} in — the standard for a trimmed poster.`,
      });
    } else if (bleedIn < RECOMMENDED_BLEED_IN - 1e-6) {
      findings.push({
        severity: 'warning',
        title: `Bleed is only ${bleedIn} in`,
        detail: `Most commercial printers ask for ${RECOMMENDED_BLEED_IN} in and some want 0.25 in on large-format work.`,
        fix: `Raise bleed to ${RECOMMENDED_BLEED_IN} in unless your printer has said otherwise.`,
      });
    }

    // Aspect fit.
    const bars = geo.barsIn;
    if (geo.fit === 'contain' && (bars.x > 0.02 || bars.y > 0.02)) {
      const which = bars.x > bars.y ? `${bars.x.toFixed(2)} in down each side` : `${bars.y.toFixed(2)} in across the top and bottom`;
      findings.push({
        severity: 'warning',
        title: 'Artwork does not match the trim aspect',
        detail: `Fitting the poster inside ${geo.trimWIn} × ${geo.trimHIn} in leaves plain background bars — ${which}. The composition will sit in a band rather than filling the sheet.`,
        fix: `Use "Match crop frame to print size" to reshape the frame to ${geo.trimWIn}:${geo.trimHIn}, or switch fit to Cover and let the overhang trim off.`,
      });
    }

    // What Cover crops away.
    if (geo.fit === 'cover') {
      const lostW = Math.max(0, (crop.w - geo.bleed.w) / crop.w);
      const lostH = Math.max(0, (crop.h - geo.bleed.h) / crop.h);
      const lost = Math.max(lostW, lostH);
      if (lost > 0.005) {
        findings.push({
          severity: 'note',
          title: 'Cover fit trims the overhang',
          detail: `${(lost * 100).toFixed(0)}% of the poster's ${lostW > lostH ? 'width' : 'height'} runs past the bleed and is cut off. That is the point of a full bleed, but check nothing you care about is out there.`,
          fix: 'The safe-area check below covers what is actually at risk.',
        });
      }
    }

    // Type and stroke size at physical scale. Sizes are scaled by every transform
    // above the element, so a label shrunk with +/- or a decor file fitted to its
    // placement box is measured at the size it really prints.
    const nodeLayer = svg.querySelector<SVGGElement>('g.nodes');
    const baseCtm = nodeLayer?.getCTM() ?? null;
    const baseInv = baseCtm ? baseCtm.inverse() : null;
    let minTextU = Infinity, minStrokeU = Infinity;
    let minTextWhere = '';
    for (const t of Array.from(svg.querySelectorAll<SVGTextElement>('text'))) {
      if (t.closest('.frame, .edit-only')) continue;
      const fs = parseFloat(t.getAttribute('font-size') || '') || parseFloat(getComputedStyle(t).fontSize) || 0;
      if (!(fs > 0)) continue;
      const size = fs * scaleOf(t, baseInv);
      if (size < minTextU) { minTextU = size; minTextWhere = (t.textContent || '').trim().slice(0, 40); }
    }
    for (const p of Array.from(svg.querySelectorAll<SVGGraphicsElement>(SHAPES))) {
      if (p.closest('.frame, .edit-only')) continue;
      let stroke = p.getAttribute('stroke');
      let sw = parseFloat(p.getAttribute('stroke-width') || '');
      if (p.closest('.decor-item')) {
        const cs = getComputedStyle(p);
        stroke = cs.stroke;
        sw = parseFloat(cs.strokeWidth);
      }
      if (!stroke || stroke === 'none') continue;
      if (!(sw > 0)) continue;
      const w = sw * scaleOf(p, baseInv);
      if (w < minStrokeU) minStrokeU = w;
    }
    const minTextPt = minTextU === Infinity ? 0 : minTextU * ptPerU;
    const minStrokePt = minStrokeU === Infinity ? 0 : minStrokeU * ptPerU;

    if (minTextPt > 0 && minTextPt < MIN_TEXT_PT) {
      findings.push({
        severity: minTextPt < MIN_TEXT_PT * 0.7 ? 'error' : 'warning',
        title: `Smallest text is ${minTextPt.toFixed(1)} pt`,
        detail: `At ${geo.trimWIn} × ${geo.trimHIn} in, the smallest label${minTextWhere ? ` (“${minTextWhere}”)` : ''} sets at ${minTextPt.toFixed(1)} pt. Below about ${MIN_TEXT_PT} pt a handwriting face like Caveat fills in and stops being readable at arm's length.`,
        fix: 'Print larger, show fewer species, or raise the depth setting so there are fewer leaf labels to fit.',
      });
    }
    if (minStrokePt > 0 && minStrokePt < MIN_STROKE_PT) {
      findings.push({
        severity: 'warning',
        title: `Thinnest line is ${minStrokePt.toFixed(2)} pt`,
        detail: `Lines under ${MIN_STROKE_PT} pt break up or disappear on press.`,
        fix: 'Print larger, or thicken the connectors.',
      });
    }

    // Safe area — what the knife (or the frame clip) threatens.
    const safeMargin = Math.max(0, print.safeMarginIn ?? 0);
    if (nodeLayer) {
      // Matched by data-id, not index: dragging a node raises its group to the
      // end of the layer, so DOM order stops matching result.nodes.
      const nodesById = new Map(result.nodes.map((n) => [n.id, n]));
      const cut: string[] = [], near: string[] = [];
      let offSheet = 0;
      let worstOverhang = 0, worstName = '';
      for (const g of Array.from(nodeLayer.children) as SVGGElement[]) {
        const n = nodesById.get(g.dataset.id ?? '');
        if (!n) continue;
        const b = bboxInParentSpace(g);
        if (!b) continue;
        if (!contains(live, b)) {
          // How far past the edge it reaches, on its worst side.
          const over = Math.max(
            live.x - b.x, b.x + b.w - (live.x + live.w),
            live.y - b.y, b.y + b.h - (live.y + live.h),
          );
          if (over > worstOverhang) { worstOverhang = over; worstName = nodeLabel(n); }
          // Fully outside is not "at risk", it is simply gone.
          if (overlaps(live, b)) cut.push(nodeLabel(n));
          else { offSheet++; cut.push(`${nodeLabel(n)} (entirely off-sheet)`); }
        } else if (safeMargin > 0 && !contains(geo.safe, b)) {
          near.push(nodeLabel(n));
        }
      }

      if (cut.length) {
        const worstIn = worstOverhang / geo.uPerIn;
        // A label poking out by a hair is a different job from one hanging off the
        // sheet, so lead with how bad the worst case actually is.
        findings.push({
          severity: 'error',
          title: `${cut.length} label${cut.length === 1 ? '' : 's'} cross the trim line`,
          detail: `These sit partly or wholly outside what prints — the ${geo.trimWIn} × ${geo.trimHIn} in trim, or the crop frame the artwork is clipped to — and will be cut. `
            + `The worst is “${worstName}”, reaching ${worstIn.toFixed(2)} in past the edge`
            + `${offSheet ? `; ${offSheet} sit off the sheet entirely` : ''}. `
            + `Affected: ${list(cut)}.`,
          fix: geo.fit === 'cover'
            ? 'Drag them inward, or switch fit to Contain so the whole poster is kept.'
            : 'Drag them inside the crop frame, or re-run Fill frame.',
        });
      }
      if (near.length) {
        findings.push({
          severity: 'warning',
          title: `${near.length} label${near.length === 1 ? '' : 's'} inside the ${safeMargin} in safe margin`,
          detail: `Not cut off, but close enough that a normal trim shift makes them look crowded against the edge: ${list(near)}.`,
          fix: 'Drag them inward, or accept a tighter margin if the design wants edge-to-edge type.',
        });
      }
      if (!cut.length && !near.length) {
        findings.push({
          severity: 'note',
          title: 'Safe area is clear',
          detail: safeMargin > 0
            ? `Every label sits inside the trim with at least ${safeMargin} in to spare.`
            : 'Every label sits inside the trim. Set a safe margin to also check breathing room at the edge.',
        });
      }
    }

    // Decorative images — same edge, plus the one question vector art never
    // raises: is there enough bitmap left at final size?
    const decor = input.decor ?? [];
    if (decor.length) {
      const decorById = new Map(decor.map((d) => [d.id, d]));
      const decorCut: string[] = [];
      for (const g of Array.from(svg.querySelectorAll<SVGGElement>('.decor-item'))) {
        const d = decorById.get(g.dataset.decorId ?? '');
        const b = bboxInParentSpace(g);
        if (!d || !b) continue;
        if (!contains(live, b)) {
          decorCut.push(overlaps(live, b) ? d.name : `${d.name} (entirely off-sheet)`);
        }
      }
      if (decorCut.length) {
        findings.push({
          severity: 'error',
          title: `${decorCut.length} decor image${decorCut.length === 1 ? ' crosses' : 's cross'} the trim line`,
          detail: `These run past the ${geo.trimWIn} × ${geo.trimHIn} in trim (or the crop frame) and will be cut: ${list(decorCut)}.`,
          fix: geo.fit === 'cover'
            ? 'Intentional for a bleeding silhouette — otherwise drag it inward.'
            : 'Drag the image inside the crop frame, or scale it down.',
        });
      }

      const lowRes: string[] = [];
      let worstDpi = Infinity;
      for (const d of decor) {
        if (d.kind !== 'raster' || !d.natural?.w || !d.natural?.h) continue;
        // Printed inches on each axis → the pixels per inch actually available.
        const dpi = Math.min(d.natural.w / (d.w / geo.uPerIn), d.natural.h / (d.h / geo.uPerIn));
        if (dpi < AIM_DPI) { lowRes.push(`${d.name} (${dpi.toFixed(0)} dpi)`); worstDpi = Math.min(worstDpi, dpi); }
      }
      if (lowRes.length) {
        findings.push({
          severity: worstDpi < MIN_DPI ? 'error' : 'note',
          title: `${lowRes.length} bitmap${lowRes.length === 1 ? '' : 's'} below ${AIM_DPI} dpi at final size`,
          detail: `Scaled to fit ${geo.trimWIn} × ${geo.trimHIn} in, these hold ${worstDpi < MIN_DPI ? `only ${worstDpi.toFixed(0)} dpi at worst` : `under the ${AIM_DPI} dpi aim`}: ${list(lowRes)}.`
            + `${worstDpi < MIN_DPI ? ` Below ${MIN_DPI} dpi the pixels show.` : ' Usually fine for a soft silhouette; obvious on hard edges.'}`,
          fix: 'Scale the image down, source a larger file, or use an SVG — vector art has no resolution to run out of.',
        });
      }
    }

    physical = {
      trimWIn: geo.trimWIn, trimHIn: geo.trimHIn,
      docWIn: geo.docWIn, docHIn: geo.docHIn,
      bleedIn, fit: geo.fit, minTextPt, minStrokePt,
    };
  }

  // ---- color ---------------------------------------------------------------
  for (const issue of color.issues) {
    const where = issue.uses > 1 ? `${issue.where} and ${issue.uses - 1} other place${issue.uses === 2 ? '' : 's'}` : issue.where;
    findings.push({
      severity: issue.severity,
      title: `${issue.hex} — ${where}`,
      detail: issue.message,
      fix: colorFix(issue),
    });
  }

  findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  return {
    findings,
    color,
    physical,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
  };
}
