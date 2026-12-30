// Free-floating decorative images — silhouettes and spot illustrations dropped
// onto the poster by hand (a heron beside Pelecaniformes, a hummingbird beside
// Apodiformes).
//
// These are decoration, not data. They hang off nothing in the taxonomy and take
// part in no layout pass: `fillFrame`/`fillFrameCompact` never see them, so you
// place them last, into whatever whitespace the fill leaves. Everything about one
// lives in a `DecorImage` record held in the app state (NOT in `LayoutResult`), so
// images survive a re-layout, a restyle, and a palette swap alike.
//
// Two storage shapes, chosen by file type:
//   • raster (PNG/JPG/WebP) — a base64 `data:` URI on an <image> element.
//   • vector (SVG)          — the file's own markup, sanitized and id-namespaced,
//     spliced straight into the poster. Illustrator and several RIPs refuse to
//     render an SVG nested inside <image>, which would silently blank a silhouette
//     in a print export, so vectors are always inlined as real shapes.

import { parseViewBox, round, type Rect } from '../util/math';

const SVGNS = 'http://www.w3.org/2000/svg';
const XLINKNS = 'http://www.w3.org/1999/xlink';

/** One placed decorative image. */
export interface DecorImage {
  id: string;
  /** Original filename — the label in the panel list. */
  name: string;
  kind: 'raster' | 'vector';
  /** raster: a `data:` URI. vector: the sanitized inner markup of the source SVG. */
  src: string;
  /** vector only: the source viewBox, mapped onto the placement box at render. */
  viewBox?: Rect;
  /** Centre of the placement box, in poster user units. Storing the centre (not a
   *  corner) is what makes rotate and flip a single transform. */
  x: number;
  y: number;
  /** Placement box size in user units, before rotation and flipping. */
  w: number;
  h: number;
  /** Raster pixel dimensions, for the preflight effective-resolution check. */
  natural?: { w: number; h: number };
  /** Rotation about the centre, in radians. */
  rotation: number;
  flipX: boolean;
  flipY: boolean;
  opacity: number;
  /** Draw above the artwork instead of behind it. Default (false) is behind, so a
   *  new image can never bury a label. */
  front: boolean;
}

/** Long edge of a freshly dropped image, in poster user units (~1/7 of the canvas
 *  width) — big enough to see, small enough to place before resizing. */
const DECOR_DEFAULT_SPAN = 220;

/** Smallest a placement box may be dragged to. */
export const DECOR_MIN_SIZE = 12;

const RASTER_TYPES = /^image\/(png|jpeg|jpg|webp|gif|avif)$/i;
const RASTER_EXT = /\.(png|jpe?g|webp|gif|avif)$/i;
const SVG_EXT = /\.svg$/i;

/** Ids are `decor:N`; N is one past the highest already in use, so an id stays
 *  stable across a save/load and never collides with a restored one. */
export function nextDecorId(images: DecorImage[]): string {
  let max = 0;
  for (const d of images) {
    const m = /^decor:(\d+)$/.exec(d.id);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `decor:${max + 1}`;
}

/** The id as a bare token, for SVG `id` attributes and `url(#…)` references. */
function idToken(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]+/g, '-');
}

/** A readable, unique element id for the export (Illustrator names objects from
 *  `id`, so "decor-great-blue-heron-3" is what shows up in the Layers panel). */
function decorElementId(d: DecorImage): string {
  const base = d.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `decor-${base || 'image'}-${idToken(d.id).replace(/^decor-/, '')}`;
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function readFile(file: File, as: 'text' | 'dataUrl'): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error(`could not read ${file.name}`));
    if (as === 'text') r.readAsText(file); else r.readAsDataURL(file);
  });
}

function naturalSize(dataUrl: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 1, h: img.naturalHeight || 1 });
    img.onerror = () => reject(new Error('not a readable image'));
    img.src = dataUrl;
  });
}

// ---------------------------------------------------------------------------
// Sanitizing
// ---------------------------------------------------------------------------
//
// A dropped SVG is arbitrary markup from the user's disk, and a loaded layout
// JSON carries the same markup again, so everything below runs at both entry
// points. It is an allowlist: SVG-namespace elements and attributes that draw
// something survive, everything else goes. The rules:
//
//   • elements: only the drawing, paint-server, clipping and filter elements in
//     the SVG namespace. <a> is unwrapped (its artwork kept, the link dropped);
//     anything else unknown is removed with its subtree.
//   • href, in any namespace: `#fragment` anywhere, an inline PNG/JPEG/GIF/WebP
//     `data:` URI on <image> only, nothing else.
//   • <style>: applied to the elements it matches as inline styles, then
//     deleted. Inline SVG styles are document-global, so a kept sheet would
//     restyle the poster and the app around it, and two Illustrator files that
//     both define `.st0` would recolor each other. Specificity is not modelled:
//     rules apply in source order, !important wins, and the element's own inline
//     style wins over the sheet.
//   • every style declaration goes through the CSSOM, which resolves escapes
//     (`u\72l(` is `url(`), and is dropped if its value loads anything: a url()
//     that is not a `#fragment`, image-set(), image(), cross-fade(), element(),
//     src(), attr() or var(). Presentation attributes get the same test.

const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'defs', 'symbol', 'use', 'switch', 'title', 'desc',
  'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'text', 'tspan', 'textPath', 'image',
  'linearGradient', 'radialGradient', 'stop', 'pattern', 'clipPath', 'mask', 'marker',
  'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer', 'feComposite',
  'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight',
  'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR',
  'feGaussianBlur', 'feMerge', 'feMergeNode', 'feMorphology', 'feOffset',
  'fePointLight', 'feSpecularLighting', 'feSpotLight', 'feTile', 'feTurbulence',
]);

/** Elements whose children are kept when the element itself is not. */
const UNWRAP_ELEMENTS = new Set(['a']);

/** Presentation attributes: CSS properties written as attributes. Their values
 *  get the same loading test as style declarations. */
const PRESENTATION_ATTRS = new Set([
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray',
  'stroke-dashoffset', 'opacity', 'clip-path', 'clip-rule', 'mask', 'filter', 'color',
  'display', 'visibility', 'overflow', 'stop-color', 'stop-opacity', 'flood-color',
  'flood-opacity', 'lighting-color', 'font-family', 'font-size', 'font-weight',
  'font-style', 'font-variant', 'font-stretch', 'letter-spacing', 'word-spacing',
  'text-anchor', 'dominant-baseline', 'alignment-baseline', 'baseline-shift',
  'text-decoration', 'writing-mode', 'direction', 'unicode-bidi',
  'color-interpolation', 'color-interpolation-filters', 'image-rendering',
  'shape-rendering', 'text-rendering', 'vector-effect', 'paint-order',
  'marker-start', 'marker-mid', 'marker-end', 'mix-blend-mode', 'isolation',
  'transform-origin',
]);

/** Geometry and structural attributes. No `class` (its rules are inlined, and a
 *  surviving class could pick up the app's own stylesheet) and no `cursor`
 *  (which loads an image). */
const GEOMETRY_ATTRS = new Set([
  'id', 'style', 'transform', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'fx', 'fy', 'fr', 'width', 'height', 'd', 'points', 'pathLength', 'viewBox',
  'preserveAspectRatio', 'offset', 'gradientUnits', 'gradientTransform', 'spreadMethod',
  'patternUnits', 'patternContentUnits', 'patternTransform', 'clipPathUnits', 'maskUnits',
  'maskContentUnits', 'markerUnits', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient',
  'dx', 'dy', 'rotate', 'textLength', 'lengthAdjust', 'startOffset', 'method', 'spacing', 'side',
  'filterUnits', 'primitiveUnits', 'in', 'in2', 'result', 'stdDeviation', 'mode', 'operator',
  'k1', 'k2', 'k3', 'k4', 'values', 'type', 'tableValues', 'slope', 'intercept', 'amplitude',
  'exponent', 'kernelMatrix', 'order', 'divisor', 'bias', 'targetX', 'targetY', 'edgeMode',
  'preserveAlpha', 'surfaceScale', 'diffuseConstant', 'specularConstant', 'specularExponent',
  'kernelUnitLength', 'scale', 'xChannelSelector', 'yChannelSelector', 'baseFrequency',
  'numOctaves', 'seed', 'stitchTiles', 'radius', 'azimuth', 'elevation', 'z', 'pointsAtX',
  'pointsAtY', 'pointsAtZ', 'limitingConeAngle',
]);

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/** A CSS value that would fetch something, or could pull a value in from
 *  elsewhere. Applied to CSSOM-normalized text, so escapes are already resolved. */
const LOADS_SOMETHING = /url\(\s*(?!["']?#)|\b(?:image-set|image|cross-fade|element|src|attr|var)\s*\(/i;

/** Only inline bitmaps, and only on <image>. */
const SAFE_IMAGE_DATA = /^data:image\/(png|jpe?g|gif|webp)[;,]/i;

/** A detached element whose style declaration is the CSS parser values are fed
 *  through. */
let scratch: SVGElement | null = null;
function cssScratch(): CSSStyleDeclaration {
  scratch ??= document.createElementNS(SVGNS, 'g');
  scratch.removeAttribute('style');
  return scratch.style;
}

interface Decl { value: string; important: boolean; }

/** Merge a CSSOM declaration block into (property -> value) pairs. A later
 *  declaration replaces an earlier one unless only the earlier is !important. */
function mergeDecls(style: CSSStyleDeclaration, into: Map<string, Decl>): void {
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    const important = style.getPropertyPriority(prop) === 'important';
    if (into.get(prop)?.important && !important) continue;
    into.set(prop, { value: style.getPropertyValue(prop), important });
  }
}

function safeDecl(prop: string, value: string): boolean {
  return !prop.startsWith('--') && !LOADS_SOMETHING.test(value);
}

/** Apply every <style> rule to the elements it matches, fold in each element's
 *  own inline style so it wins, filter the result, and delete the sheets. */
function inlineStyles(root: Element): void {
  const decls = new Map<Element, Map<string, Decl>>();
  const declsOf = (el: Element): Map<string, Decl> => {
    let m = decls.get(el);
    if (!m) { m = new Map(); decls.set(el, m); }
    return m;
  };
  for (const st of Array.from(root.querySelectorAll('style'))) {
    const sheet = new CSSStyleSheet();
    try { sheet.replaceSync(st.textContent ?? ''); } catch { st.remove(); continue; }
    // @import, @font-face, @media and the like are dropped: only plain rules apply.
    for (const rule of Array.from(sheet.cssRules)) {
      if (!(rule instanceof CSSStyleRule)) continue;
      let hits: Element[];
      try {
        hits = Array.from(root.querySelectorAll(rule.selectorText));
        if (root.matches(rule.selectorText)) hits.unshift(root);
      } catch { continue; }
      for (const el of hits) mergeDecls(rule.style, declsOf(el));
    }
    st.remove();
  }
  // The element's own style attribute beats the sheet (unless the sheet said
  // !important). Every style attribute is re-read through the CSSOM even when no
  // sheet touched it, so escapes are normalized everywhere.
  for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) {
    const own = el.getAttribute('style');
    if (own !== null) {
      const s = cssScratch();
      s.cssText = own;
      const m = declsOf(el);
      for (let i = 0; i < s.length; i++) {
        const prop = s[i];
        const important = s.getPropertyPriority(prop) === 'important';
        if (m.get(prop)?.important && !important) continue;
        m.set(prop, { value: s.getPropertyValue(prop), important });
      }
    }
    const m = decls.get(el);
    if (!m) continue;
    const text = [...m]
      .filter(([prop, d]) => safeDecl(prop, d.value))
      .map(([prop, d]) => `${prop}: ${d.value}${d.important ? ' !important' : ''}`)
      .join('; ');
    if (text) el.setAttribute('style', text); else el.removeAttribute('style');
  }
}

/** Whether a presentation attribute's value is safe to keep. */
function safePresentation(name: string, value: string): boolean {
  // Escapes have no business in a presentation attribute; refusing them outright
  // means the test below never has to second-guess the CSS tokenizer.
  if (value.includes('\\')) return false;
  if (LOADS_SOMETHING.test(value)) return false;
  const s = cssScratch();
  s.setProperty(name, value);
  return !LOADS_SOMETHING.test(s.getPropertyValue(name));
}

/** Keep an href only when it points inside the document or is an inline bitmap
 *  on <image>, and normalize the XLink form to the `xlink:` prefix. */
function sanitizeHref(el: Element, attr: Attr): void {
  const v = attr.value.trim();
  const ok = v.startsWith('#') || (el.localName === 'image' && SAFE_IMAGE_DATA.test(v));
  const ns = attr.namespaceURI;
  el.removeAttributeNS(ns, attr.localName);
  if (!ok) return;
  if (ns === XLINKNS) el.setAttributeNS(XLINKNS, 'xlink:href', v);
  else if (ns === null) el.setAttribute('href', v);
}

function sanitizeAttributes(el: Element): void {
  for (const attr of Array.from(el.attributes)) {
    const ns = attr.namespaceURI;
    const local = attr.localName;
    if (local === 'href') { sanitizeHref(el, attr); continue; }
    if (ns === XML_NS && local === 'space') continue;
    let keep = false;
    if (ns === null) {
      keep = PRESENTATION_ATTRS.has(local) ? safePresentation(local, attr.value) : GEOMETRY_ATTRS.has(local);
    }
    if (!keep) el.removeAttributeNS(ns, local);
  }
}

/** Remove everything that could execute, navigate or load from elsewhere. */
function sanitizeSvg(root: Element): void {
  inlineStyles(root);
  const walk = (el: Element): void => {
    for (const node of Array.from(el.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (node.nodeType !== Node.ELEMENT_NODE) { node.remove(); continue; }
      const child = node as Element;
      if (child.namespaceURI === SVGNS && UNWRAP_ELEMENTS.has(child.localName)) {
        walk(child);
        child.replaceWith(...Array.from(child.childNodes));
        continue;
      }
      if (child.namespaceURI !== SVGNS || !ALLOWED_ELEMENTS.has(child.localName)) { child.remove(); continue; }
      sanitizeAttributes(child);
      walk(child);
    }
  };
  sanitizeAttributes(root);
  walk(root);
}

/**
 * Prefix every `id` in the dropped file and rewrite the references that point at
 * them. A silhouette carrying `id="a"` on a clipPath would otherwise collide with
 * the poster's own defs (`frame-clip`, the grain filter, the vignette gradient)
 * and with the next dropped file. Runs after {@link sanitizeSvg}, so the only
 * references left are `#fragment` hrefs and `url(#...)` in attributes and in the
 * inlined styles.
 */
function namespaceIds(root: Element, id: string): void {
  const prefix = `${idToken(id)}-`;
  const renamed = new Map<string, string>();
  for (const elm of Array.from(root.querySelectorAll('[id]'))) {
    const old = elm.getAttribute('id')!;
    const next = prefix + old;
    renamed.set(old, next);
    elm.setAttribute('id', next);
  }
  if (!renamed.size) return;

  const rewrite = (text: string): string =>
    text.replace(/url\(\s*(['"]?)#([^)'"\s]+)\1\s*\)/g, (whole, q, ref) => {
      const next = renamed.get(ref);
      return next ? `url(${q}#${next}${q})` : whole;
    });

  for (const elm of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attr of Array.from(elm.attributes)) {
      if (attr.localName === 'id') continue;
      if (attr.localName === 'href' && attr.value.startsWith('#')) {
        const next = renamed.get(attr.value.slice(1));
        if (next) attr.value = `#${next}`;
        continue;
      }
      if (attr.value.includes('url(')) attr.value = rewrite(attr.value);
    }
  }
}

/** The source viewBox, falling back to plain width/height attributes and finally
 *  to a unit square, so a viewBox-less file still places sensibly. */
function readViewBox(root: Element): Rect {
  const vb = parseViewBox(root.getAttribute('viewBox'));
  if (vb) return vb;
  const num = (s: string | null): number => {
    const v = parseFloat(s ?? '');
    return Number.isFinite(v) && v > 0 ? v : 0;
  };
  const w = num(root.getAttribute('width'));
  const h = num(root.getAttribute('height'));
  if (w && h) return { x: 0, y: 0, w, h };
  return { x: 0, y: 0, w: 100, h: 100 };
}

/** The root <svg>'s own paint (a `fill` on the root, or a sheet rule aimed at
 *  `svg`) would be lost when only its children are kept, so carry it on a
 *  wrapper group. Null when the root has nothing to pass down. */
function rootPaintGroup(root: Element): Element | null {
  const g = root.ownerDocument.createElementNS(SVGNS, 'g');
  for (const attr of Array.from(root.attributes)) {
    if (attr.namespaceURI === null && (attr.localName === 'style' || PRESENTATION_ATTRS.has(attr.localName))) {
      g.setAttribute(attr.localName, attr.value);
    }
  }
  return g.attributes.length ? g : null;
}

/** The sanitized children of a parsed <svg> root, as markup. */
function innerMarkup(root: Element): string {
  const ser = new XMLSerializer();
  const wrap = rootPaintGroup(root);
  if (wrap) {
    wrap.append(...Array.from(root.childNodes));
    return ser.serializeToString(wrap);
  }
  return Array.from(root.childNodes).map((n) => ser.serializeToString(n)).join('');
}

/** Parse, sanitize and id-namespace a dropped SVG file into inline markup. */
function parseSvgSource(text: string, id: string): { markup: string; viewBox: Rect } {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('not a readable SVG file');
  const root = doc.documentElement;
  if (!root || root.tagName.toLowerCase() !== 'svg') throw new Error('not an SVG file');
  const viewBox = readViewBox(root);
  sanitizeSvg(root);
  namespaceIds(root, id);
  const markup = innerMarkup(root);
  if (!markup.trim()) throw new Error('that SVG has nothing in it');
  return { markup, viewBox };
}

/** Read one dropped/picked file into a placed {@link DecorImage}, centred on `at`
 *  and scaled so its long edge is `span` user units. */
export async function loadDecorFile(
  file: File,
  id: string,
  at: { x: number; y: number },
  span = DECOR_DEFAULT_SPAN,
): Promise<DecorImage> {
  const base: Omit<DecorImage, 'kind' | 'src' | 'w' | 'h'> = {
    id,
    name: file.name,
    x: at.x,
    y: at.y,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    front: false,
  };

  if (SVG_EXT.test(file.name) || file.type === 'image/svg+xml') {
    const { markup, viewBox } = parseSvgSource(await readFile(file, 'text'), id);
    const s = span / Math.max(viewBox.w, viewBox.h);
    return { ...base, kind: 'vector', src: markup, viewBox, w: round(viewBox.w * s, 2), h: round(viewBox.h * s, 2) };
  }

  if (RASTER_TYPES.test(file.type) || RASTER_EXT.test(file.name)) {
    const src = await readFile(file, 'dataUrl');
    const natural = await naturalSize(src);
    const s = span / Math.max(natural.w, natural.h);
    return { ...base, kind: 'raster', src, natural, w: round(natural.w * s, 2), h: round(natural.h * s, 2) };
  }

  throw new Error(`${file.name}: not an SVG or bitmap image`);
}

/** Restore images from a loaded layout JSON, dropping anything malformed rather
 *  than letting a bad save break the render. */
export function parseDecorList(raw: unknown): DecorImage[] {
  if (!Array.isArray(raw)) return [];
  const out: DecorImage[] = [];
  for (const r of raw as Record<string, unknown>[]) {
    if (!r || typeof r.src !== 'string' || typeof r.id !== 'string') continue;
    // A raster's src becomes an <image href>; only inline bitmaps are allowed.
    if (r.kind !== 'vector' && !/^data:image\/(png|jpe?g|gif|webp);/i.test(r.src)) continue;
    const num = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
    const kind = r.kind === 'vector' ? 'vector' : 'raster';
    const vb = r.viewBox as Partial<Rect> | undefined;
    out.push({
      id: r.id,
      name: typeof r.name === 'string' ? r.name : 'image',
      kind,
      src: r.src,
      viewBox: kind === 'vector' && vb
        ? { x: num(vb.x, 0), y: num(vb.y, 0), w: num(vb.w, 100), h: num(vb.h, 100) }
        : undefined,
      x: num(r.x, 0),
      y: num(r.y, 0),
      w: Math.max(DECOR_MIN_SIZE, num(r.w, DECOR_DEFAULT_SPAN)),
      h: Math.max(DECOR_MIN_SIZE, num(r.h, DECOR_DEFAULT_SPAN)),
      natural: r.natural && typeof r.natural === 'object'
        ? { w: num((r.natural as Rect).w, 0), h: num((r.natural as Rect).h, 0) }
        : undefined,
      rotation: num(r.rotation, 0),
      flipX: !!r.flipX,
      flipY: !!r.flipY,
      opacity: Math.min(1, Math.max(0, num(r.opacity, 1))),
      front: !!r.front,
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** Placement transform: centre, then rotation, then the flip mirrors. */
export function decorTransform(d: DecorImage): string {
  let t = decorFrameTransform(d);
  if (d.flipX || d.flipY) t += ` scale(${d.flipX ? -1 : 1},${d.flipY ? -1 : 1})`;
  return t;
}

/** Centre + rotation only — the frame the selection handles live in, so they
 *  never mirror when the image does. */
export function decorFrameTransform(d: DecorImage): string {
  let t = `translate(${round(d.x, 1)},${round(d.y, 1)})`;
  const deg = (d.rotation * 180) / Math.PI;
  if (Math.abs(deg) > 1e-4) t += ` rotate(${round(deg, 3)})`;
  return t;
}

/** Map a point from the image's own (unrotated, unflipped) frame into poster
 *  coordinates — used by the resize handles. */
export function decorLocalToWorld(d: DecorImage, lx: number, ly: number): { x: number; y: number } {
  const c = Math.cos(d.rotation), s = Math.sin(d.rotation);
  return { x: d.x + lx * c - ly * s, y: d.y + lx * s + ly * c };
}

/** The inverse of {@link decorLocalToWorld}, about an arbitrary origin. */
export function worldToDecorLocal(rotation: number, dx: number, dy: number): { x: number; y: number } {
  const c = Math.cos(-rotation), s = Math.sin(-rotation);
  return { x: dx * c - dy * s, y: dx * s + dy * c };
}

/** Sanitized vector markup, parsed once per distinct string. renderPoster
 *  rebuilds the decor layers on every restyle, and the CSSOM pass is not free. */
const vectorCache = new Map<string, Element>();
const VECTOR_CACHE_MAX = 64;

/** Re-parse inline vector markup into live nodes. Going back through DOMParser
 *  (rather than assigning innerHTML) keeps every element in the SVG namespace. */
function vectorContent(markup: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let root = vectorCache.get(markup);
  if (!root) {
    const doc = new DOMParser().parseFromString(`<svg xmlns="${SVGNS}">${markup}</svg>`, 'image/svg+xml');
    if (doc.querySelector('parsererror')) return frag;
    // Markup can arrive from a loaded layout JSON as well as a dropped file, so it
    // is sanitized here, at the point it enters the live document. Ids are not
    // re-namespaced: saved markup was namespaced when it was dropped.
    root = doc.documentElement;
    sanitizeSvg(root);
    if (vectorCache.size >= VECTOR_CACHE_MAX) vectorCache.clear();
    vectorCache.set(markup, root);
  }
  for (const node of Array.from(root.childNodes)) {
    frag.appendChild(document.importNode(node, true));
  }
  return frag;
}

/** Set a decor group's opacity in place (1 removes the attribute). */
export function applyDecorOpacity(el: Element, opacity: number): void {
  if (opacity < 1) el.setAttribute('opacity', String(round(opacity, 3)));
  else el.removeAttribute('opacity');
}

/** One image's group: the placement transform, with content drawn centred on the
 *  origin so rotation and flipping need no compensating translation. */
export function buildDecorItem(d: DecorImage): SVGGElement {
  const g = document.createElementNS(SVGNS, 'g');
  g.setAttribute('class', 'decor-item');
  g.setAttribute('id', decorElementId(d));
  g.dataset.decorId = d.id;
  g.setAttribute('transform', decorTransform(d));
  applyDecorOpacity(g, d.opacity);
  g.style.cursor = 'grab';

  if (d.kind === 'raster') {
    const img = document.createElementNS(SVGNS, 'image');
    img.setAttribute('x', String(round(-d.w / 2, 1)));
    img.setAttribute('y', String(round(-d.h / 2, 1)));
    img.setAttribute('width', String(round(d.w, 1)));
    img.setAttribute('height', String(round(d.h, 1)));
    img.setAttribute('preserveAspectRatio', 'none');
    img.setAttribute('href', d.src);
    // Illustrator and older renderers only look at the xlink form.
    img.setAttributeNS(XLINKNS, 'xlink:href', d.src);
    g.appendChild(img);
  } else {
    const vb = d.viewBox ?? { x: 0, y: 0, w: d.w, h: d.h };
    const inner = document.createElementNS(SVGNS, 'g');
    inner.setAttribute(
      'transform',
      `translate(${round(-d.w / 2, 2)},${round(-d.h / 2, 2)}) `
      + `scale(${round(d.w / vb.w, 5)},${round(d.h / vb.h, 5)}) `
      + `translate(${round(-vb.x, 2)},${round(-vb.y, 2)})`,
    );
    inner.appendChild(vectorContent(d.src));
    g.appendChild(inner);
  }
  return g;
}

/**
 * The two decor layers. `back` is inserted between the background and the
 * connectors; `front` goes above the nodes but below the texture effects, the
 * title block and the border. Either is null when nothing lives on it, so an
 * empty poster gains no stray groups.
 */
export function buildDecorLayers(images: DecorImage[]): { back: SVGGElement | null; front: SVGGElement | null } {
  const make = (which: 'back' | 'front', items: DecorImage[]): SVGGElement | null => {
    if (!items.length) return null;
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', `decor decor-${which}`);
    g.setAttribute('id', which === 'back' ? 'Decor-back' : 'Decor-front');
    for (const d of items) g.appendChild(buildDecorItem(d));
    return g;
  };
  return {
    back: make('back', images.filter((d) => !d.front)),
    front: make('front', images.filter((d) => d.front)),
  };
}
