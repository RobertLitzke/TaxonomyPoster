import { describe, expect, it } from 'vitest';
import { croppedPlacement, isCutOut, removePlainBackground, visibleBounds, type Pixels } from '../../src/render/cutout';

/** An image from rows of letters. */
const INK: Record<string, number[]> = { w: [255, 255, 255, 255], n: [244, 247, 250, 255], b: [20, 30, 40, 255], h: [138, 143, 148, 255], r: [200, 0, 0, 255], g: [0, 160, 0, 255], '.': [0, 0, 0, 0] };
const image = (...rows: string[]): Pixels => ({ width: rows[0].length, height: rows.length, data: new Uint8ClampedArray([...rows.join('')].flatMap((c) => INK[c])) });
const alpha = (p: Pixels) => Array.from({ length: p.height }, (_, y) => Array.from({ length: p.width }, (_, x) => p.data[(y * p.width + x) * 4 + 3]));

describe('removing a plain background', () => {
  it('clears what the edge reaches, noise included, and keeps the same colour inside the subject', () => {
    const p = image('wwnwwww', 'wbbbbbw', 'wbbbbbw', 'nbbwbbw', 'wbbbbbw', 'wbbbbbn', 'wwwwnww');
    expect(removePlainBackground(p)).toBe(true);
    const a = alpha(p);
    expect(a[0]).toEqual([0, 0, 0, 0, 0, 0, 0]);
    expect(a[3][3]).toBeGreaterThan(0);
    expect(a[1][1]).toBe(255);
    expect(visibleBounds(p)).toEqual({ x: 1, y: 1, w: 5, h: 5 });
  });

  it('softens a mixed edge and takes the background out of its colour', () => {
    const p = image('wwwwwww', 'whbbbhw', 'whbbbhw', 'whbbbhw', 'wwwwwww');
    removePlainBackground(p);
    const i = (2 * 7 + 1) * 4;
    expect(p.data[i + 3]).toBeGreaterThan(110);
    expect(p.data[i + 3]).toBeLessThan(145);
    expect([...p.data.slice(i, i + 3)].every((v, c) => Math.abs(v - INK.b[c]) < 6)).toBe(true);
  });

  it('refuses a busy background and changes nothing', () => {
    const p = image('rgbwrg', 'gbwrgb', 'bwrgbw', 'wrgbwr');
    const before = [...p.data];
    expect(removePlainBackground(p)).toBe(false);
    expect([...p.data]).toEqual(before);
  });

  it('recognises an image that is cut out already, and one with nothing left', () => {
    expect(isCutOut(image('....', '.bb.', '....'))).toBe(true);
    expect(isCutOut(image('wwww', 'wbbw', 'wwww'))).toBe(false);
    expect(visibleBounds(image('..', '..'))).toBeNull();
  });
});

describe('placing the crop', () => {
  const d = { x: 100, y: 50, w: 40, h: 20, rotation: 0, flipX: false, flipY: false };
  const crop = { x: 30, y: 0, w: 10, h: 20 };
  const close = (a: ReturnType<typeof croppedPlacement>, x: number, y: number) => {
    expect(a.x).toBeCloseTo(x); expect(a.y).toBeCloseTo(y); expect([a.w, a.h]).toEqual([10, 20]);
  };
  it('keeps the subject where it was', () => close(croppedPlacement(d, { w: 40, h: 20 }, crop), 115, 50));
  it('mirrored', () => close(croppedPlacement({ ...d, flipX: true }, { w: 40, h: 20 }, crop), 85, 50));
  it('rotated', () => close(croppedPlacement({ ...d, rotation: Math.PI / 2 }, { w: 40, h: 20 }, crop), 100, 65));
});
