import { describe, expect, it } from 'vitest';
import { parseAspect } from '../../src/app/state';
import { boxReach, clampAnchor, countObbOverlaps, obbOverlap, readingAngle, worldBox, type Collider, computeObb } from '../../src/layout/geometry';
import { cropMarkGapIn, cropMarksFor, orientedSizeIn, pointsPerUnit, printGeometry, printSizeOf, PRINT_SIZES } from '../../src/print-svg';
import { auditColors, clampToGamut, K100_HEX, separate } from '../../src/render/cmyk';
import { nextDecorId, parseDecorList } from '../../src/render/decor';
import { fitCircleLabel, leafLabelLines } from '../../src/render/labels';
import { adjustHsl, mix, paletteById, PALETTES, shade, tint, withTextInk } from '../../src/render/palette';
import { isHex, parseHex, toHex } from '../../src/util/color';
import { intersectRect, parseViewBox } from '../../src/util/math';

describe('print geometry', () => {
  const crop = { x: 100, y: 50, w: 2400, h: 1200 };
  const print = { sizeIn: [24, 36] as [number, number], orientation: 'portrait' as const, bleedIn: 0.125, cropMarks: true, safeMarginIn: 0.25 };
  const right = (b: { x: number; w: number }) => b.x + b.w;

  it('contain fits the whole artwork inside the trim and reports the bars', () => {
    const g = printGeometry(crop, print);
    expect([g.trimWIn, g.trimHIn, g.uPerIn]).toEqual([24, 36, 100]);
    expect(g.trim).toEqual({ x: 100, y: -1150, w: 2400, h: 3600 });
    expect(g.barsIn).toEqual({ x: 0, y: 12 });
    expect(g.clip).toEqual(crop);
    expect(pointsPerUnit(g)).toBeCloseTo(0.72);
  });
  it('cover leaves no bare paper in the bleed', () => {
    const g = printGeometry(crop, { ...print, fit: 'cover' });
    expect(g.bleed.x).toBeGreaterThanOrEqual(crop.x - 1e-9);
    expect(right(g.bleed)).toBeLessThanOrEqual(right(crop) + 1e-9);
    expect(g.bleed.h).toBeCloseTo(crop.h);
    expect(g.clip).toEqual(g.bleed);
  });
  it('turns the sheet to suit', () => {
    expect(orientedSizeIn([24, 36], 'landscape')).toEqual([36, 24]);
    expect(orientedSizeIn([36, 24], 'portrait')).toEqual([24, 36]);
  });
  it('draws eight crop marks, all outside the bleed and inside the sheet', () => {
    for (const bleedIn of [0, 0.125, 0.5]) {
      const g = printGeometry(crop, { ...print, bleedIn });
      const marks = cropMarksFor(g, cropMarkGapIn(bleedIn));
      expect(marks).toHaveLength(8);
      for (const m of marks) for (const [x, y] of [[m.x1, m.y1], [m.x2, m.y2]]) {
        const inside = x > g.bleed.x + 1e-6 && x < right(g.bleed) - 1e-6 && y > g.bleed.y + 1e-6 && y < g.bleed.y + g.bleed.h - 1e-6;
        expect(inside).toBe(false);
        expect(x).toBeGreaterThanOrEqual(g.doc.x);
        expect(x).toBeLessThanOrEqual(right(g.doc));
      }
    }
  });
  it('resolves paper sizes', () => {
    expect(new Set(PRINT_SIZES.map((s) => s.id)).size).toBe(PRINT_SIZES.length);
    expect(printSizeOf('match')).toBeNull();
    expect(printSizeOf('custom', [11, 17])).toEqual([11, 17]);
    expect(printSizeOf('nope')).toBeNull();
  });
  it('reads aspect ratios', () => {
    expect(['3:2', '16x9', '3/2', ' 1.5 '].map(parseAspect)).toEqual([[3, 2], [16, 9], [3, 2], [1.5, 1]]);
    expect(['', 'wide', '0:0'].map(parseAspect)).toEqual([null, null, null]);
  });
});

describe('colour', () => {
  it('parses and formats hex', () => {
    expect(parseHex('#FA0')).toEqual([255, 170, 0]);
    expect(toHex(300, -5, 127.6)).toBe('#ff0080');
    expect(['#abc', '#aabbcc', 'abc', '#abcd', null, 'url(#a)'].map(isHex)).toEqual([true, true, false, false, false, false]);
  });
  it('mixes', () => {
    expect([tint('#000000', 1), shade('#ffffff', 1), mix('#000000', '#ffffff', 0.5)]).toEqual(['#ffffff', '#000000', '#808080']);
    expect(adjustHsl('#ff0000', { dh: 120 })).toBe('#00ff00');
    expect(adjustHsl('#336699', { dh: 360 })).toBe('#336699');
  });
  it('has well-formed palettes and a fallback', () => {
    for (const p of PALETTES) for (const h of [...p.hues, p.ink, p.inkSoft]) expect(h).toMatch(/^#[0-9a-f]{6}$/i);
    expect(paletteById('gone')).toBe(PALETTES[0]);
  });
  it('black-only text changes the ink and nothing else', () => {
    const p = PALETTES[0];
    expect(withTextInk(p, 'black')).toEqual({ ...p, ink: K100_HEX, inkSoft: K100_HEX });
    expect(withTextInk(p, 'palette')).toBe(p);
  });
  it('flags what a press cannot print, and settles once clamped', () => {
    const neon = '#00ff00';
    const audit = auditColors([{ hex: neon, where: 'x' }, { hex: neon.toUpperCase(), where: 'y' }]);
    expect(audit.colorCount).toBe(1);
    const issue = audit.issues.find((i) => i.kind === 'out-of-gamut')!;
    expect(issue).toMatchObject({ severity: 'error', uses: 2 });
    expect(auditColors([{ hex: clampToGamut(neon), where: 'x' }]).issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
  it('spares declared black text the four-colour-black warning', () => {
    const kinds = (ink?: 'k') => auditColors([{ hex: '#282828', where: 't', role: 'text', ink }]).issues.map((i) => i.kind);
    expect(kinds()).toContain('four-color-black');
    expect(kinds('k')).not.toContain('four-color-black');
    expect(separate('#ffffff')).toEqual({ c: 0, m: 0, y: 0, k: 0 });
  });
});

describe('boxes and labels', () => {
  const box = { minX: 0, minY: -5, maxX: 100, maxY: 5 };
  const page = { minX: 0, minY: 0, maxX: 500, maxY: 300 };
  it('rotates a label box', () => {
    const b = worldBox({ box, tilt: Math.PI / 2 }, 10, 20);
    expect([b.minX, b.minY, b.maxX, b.maxY].map(Math.round)).toEqual([5, 20, 15, 120]);
  });
  it('keeps a label inside the page', () => {
    expect(clampAnchor(480, 299, box, page)).toEqual({ x: 400, y: 295 });
    expect(clampAnchor(480, 100, { ...box, maxX: 900 }, page).x).toBe(480);
    expect(boxReach(0, box, page, 250, 150)).toBeCloseTo(150);
  });
  it('finds overlaps by the rotated shape, not its bounds', () => {
    const at = (x: number, y: number, tilt: number): Collider => {
      const o = { wb: worldBox({ box, tilt }, x, y) } as Collider;
      computeObb({ box, tilt }, x, y, o);
      return o;
    };
    const a = at(0, 0, Math.PI / 4), beside = at(30, 0, Math.PI / 4), onTop = at(3, 0, Math.PI / 4);
    expect(obbOverlap(a, beside)).toBeNull();
    expect(obbOverlap(a, onTop)!.pen).toBeGreaterThan(0);
    expect(countObbOverlaps([a, beside, onTop], 0.1)).toBe(1);
  });
  it('keeps leaf names upright', () => {
    for (let a = -7; a < 7; a += 0.1) expect(Math.abs(readingAngle(a, Math.PI / 2))).toBeLessThanOrEqual(Math.PI / 2);
    expect(readingAngle(Math.PI, 2)).toBeCloseTo(0);
  });
  it('wraps long names at a space', () => {
    expect(leafLabelLines('Swifts', 'Apodidae')).toEqual(['Swifts (Apodidae)']);
    expect(leafLabelLines('A very long common name for a family', 'Longissimidae')).toHaveLength(2);
    expect(fitCircleLabel('Hirundinidae').lines).toEqual(['Hirundinidae']);
  });
  it('reads view boxes and intersects', () => {
    expect(parseViewBox('0,0 10 20')).toEqual({ x: 0, y: 0, w: 10, h: 20 });
    expect(['', '0 0 0 5', 'a b c d', '1 2 3'].map(parseViewBox)).toEqual([null, null, null, null]);
    expect(intersectRect({ x: 0, y: 0, w: 5, h: 5 }, { x: 9, y: 9, w: 5, h: 5 })).toMatchObject({ w: 0, h: 0 });
  });
});

describe('saved decor images', () => {
  const ok = { id: 'decor:4', kind: 'raster', src: 'data:image/png;base64,AA==', x: 1, y: 2, w: 30, h: 30 };
  it('restores good ones and drops the rest', () => {
    const list = parseDecorList([ok, null, { ...ok, src: 'https://x.example/a.png' }, { ...ok, src: 'data:image/svg+xml;base64,AA' }, { ...ok, id: 3 }]);
    expect(list).toHaveLength(1);
    expect(parseDecorList('nope')).toEqual([]);
    expect(parseDecorList([{ ...ok, opacity: 9, w: 0, rotation: 'x' }])[0]).toMatchObject({ opacity: 1, w: 12, rotation: 0 });
    expect(nextDecorId(list)).toBe('decor:5');
  });
});
