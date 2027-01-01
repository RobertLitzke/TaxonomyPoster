// Cutting a picture out of its background, on raw RGBA pixels. Only a plain background
// (a white sky, a studio backdrop) can be removed here; anything busier is a job for
// BackgroundRemover, which app/decor.ts tries first.

import type { Rect } from '../util/math';

export interface Pixels { data: Uint8ClampedArray; width: number; height: number; }

/** How far a colour may sit from the background's and still be background, as a distance
 *  in RGB. Wide enough for JPEG noise and a slightly uneven sky. */
const TOLERANCE = 42;
/** The share of the image's edge that has to be one colour for it to count as plain. */
const PLAIN_SHARE = 0.6;
/** How many pixels in from the cut an edge is softened. */
const EDGE = 2;
/** Alpha below this is as good as gone when cropping. */
const VISIBLE = 8;

const mid = (xs: number[]): number => xs.sort((a, b) => a - b)[xs.length >> 1];

/** Offsets of every pixel on the border of the image. */
function borderPixels({ width: w, height: h }: Pixels): number[] {
  const out: number[] = [];
  for (let x = 0; x < w; x++) out.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) out.push(y * w, y * w + w - 1);
  return out;
}

/** Whether most of the border is already see-through. */
export function isCutOut(px: Pixels): boolean {
  const border = borderPixels(px);
  return border.filter((i) => px.data[i * 4 + 3] < VISIBLE).length > border.length * PLAIN_SHARE;
}

/**
 * Make a plain background transparent, in place. The background is what can be reached
 * from the image's edge without leaving its colour, so a patch of the same colour inside
 * the subject (a white belly) stays. Returns false, changing nothing, when the edge of
 * the image is not mostly one colour.
 */
export function removePlainBackground(px: Pixels): boolean {
  const { data, width: w, height: h } = px;
  const border = borderPixels(px);
  const bg = [0, 1, 2].map((c) => mid(border.map((i) => data[i * 4 + c])));
  const off = (i: number): number => Math.hypot(data[i * 4] - bg[0], data[i * 4 + 1] - bg[1], data[i * 4 + 2] - bg[2]);
  const plain = (i: number): boolean => data[i * 4 + 3] < VISIBLE || off(i) <= TOLERANCE;
  const starts = border.filter(plain);
  if (starts.length < border.length * PLAIN_SHARE) return false;

  const gone = new Uint8Array(w * h);
  const stack: number[] = [];
  const visit = (i: number): void => { if (!gone[i] && plain(i)) { gone[i] = 1; stack.push(i); } };
  starts.forEach(visit);
  while (stack.length) {
    const i = stack.pop()!, x = i % w;
    if (x > 0) visit(i - 1);
    if (x < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < w * (h - 1)) visit(i + w);
  }

  // Pixels along the cut are the subject mixed with the background, which shows as a pale
  // rim on any other colour. How far each has moved towards the strongest colour beside it
  // gives its share of subject; the background's share is then taken out of its colour.
  const src = data.slice();
  const dist = new Float32Array(w * h);
  for (let i = 0; i < dist.length; i++) dist[i] = off(i);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (gone[i]) { data[i * 4 + 3] = 0; continue; }
    let onEdge = false, strongest = dist[i];
    for (let v = Math.max(0, y - EDGE); v <= Math.min(h - 1, y + EDGE); v++) {
      for (let u = Math.max(0, x - EDGE); u <= Math.min(w - 1, x + EDGE); u++) {
        const j = v * w + u;
        if (gone[j]) onEdge = true; else if (dist[j] > strongest) strongest = dist[j];
      }
    }
    if (!onEdge || strongest <= 0) continue;
    const a = dist[i] / strongest;
    if (a >= 1) continue;
    for (let c = 0; c < 3; c++) data[i * 4 + c] = (src[i * 4 + c] - (1 - a) * bg[c]) / a;
    data[i * 4 + 3] = src[i * 4 + 3] * a;
  }
  return true;
}

/** The smallest rectangle holding everything still visible, or null if nothing is. */
export function visibleBounds({ data, width: w, height: h }: Pixels): Rect | null {
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (data[(y * w + x) * 4 + 3] < VISIBLE) continue;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** Where a placed image goes when it is cropped to `crop` (in its own pixels), so that
 *  what is left does not move on the poster. */
export function croppedPlacement(
  d: { x: number; y: number; w: number; h: number; rotation: number; flipX: boolean; flipY: boolean },
  natural: { w: number; h: number },
  crop: Rect,
): { x: number; y: number; w: number; h: number } {
  const sx = d.w / natural.w, sy = d.h / natural.h;
  const dx = (crop.x + crop.w / 2 - natural.w / 2) * sx * (d.flipX ? -1 : 1);
  const dy = (crop.y + crop.h / 2 - natural.h / 2) * sy * (d.flipY ? -1 : 1);
  const c = Math.cos(d.rotation), s = Math.sin(d.rotation);
  return { x: d.x + dx * c - dy * s, y: d.y + dx * s + dy * c, w: crop.w * sx, h: crop.h * sy };
}
