// What each way of filling a frame must guarantee, measured on the drawn page.
import type { Page } from '@playwright/test';
import { SPECIES_COUNT } from '../fixture';
import { button, clickAway, expect, go, snapshot, stage, test } from './app';

/** Labels outside the frame, and pairs of leaf names that cross, in screen pixels. */
const problems = (page: Page) => page.evaluate(() => {
  const svg = document.querySelector<SVGSVGElement>('#stage svg')!;
  const frame = svg.querySelector('.frame rect')!.getBoundingClientRect();
  const texts = [...svg.querySelectorAll<SVGTextElement>('g.node text')].filter((t) => t.textContent!.trim());
  const outside = texts.filter((t) => {
    const b = t.getBoundingClientRect();
    return b.left < frame.left - 2 || b.right > frame.right + 2 || b.top < frame.top - 2 || b.bottom > frame.bottom + 2;
  }).map((t) => t.textContent);
  // Each name as its rotated box: corners through the element's own matrix, thinned to the letters.
  const quads = texts.map((t) => {
    const b = t.getBBox(), m = t.getScreenCTM()!;
    const y0 = b.y + b.height * 0.3, y1 = b.y + b.height * 0.7;
    return [[b.x, y0], [b.x + b.width, y0], [b.x + b.width, y1], [b.x, y1]].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
  });
  const apart = (p: typeof quads[0], q: typeof quads[0]) => [p, q].some((r) => [0, 1].some((i) => {
    const ax = { x: r[i + 1].x - r[i].x, y: r[i + 1].y - r[i].y };
    const span = (s: typeof p) => { const d = s.map((c) => c.x * ax.x + c.y * ax.y); return [Math.min(...d), Math.max(...d)]; };
    const [a0, a1] = span(p), [b0, b1] = span(q);
    return a1 <= b0 || b1 <= a0;
  }));
  const crossing: string[] = [];
  quads.forEach((p, i) => quads.slice(i + 1).forEach((q, j) => {
    if (!apart(p, q) && texts[i].closest('g.node') !== texts[i + 1 + j].closest('g.node')) crossing.push(`${texts[i].textContent} x ${texts[i + 1 + j].textContent}`);
  }));
  return { outside, crossing, bad: window.__lr.nodes.filter((n) => !Number.isFinite(n.x + n.y)).length };
});

for (const algorithm of ['compact', 'classic', 'perimeter', 'drawn']) {
  for (const aspect of ['3:2', '2:3']) {
    test(`${algorithm} fills a ${aspect} frame`, async ({ poster: page }) => {
      const start = await snapshot(page);
      await stage(page, 'Arrange');
      await page.fill('#aspect', aspect);
      await button(page, 'Apply').click();
      await page.selectOption('#fill-algo', algorithm);
      await button(page, 'Fill frame').click();
      await expect.poll(() => snapshot(page)).not.toBe(start);
      const found = await problems(page);
      expect(found).toMatchObject({ outside: [], bad: 0 });
      // Classic can run out of room; it has to say so when it does.
      if (algorithm === 'classic' && found.crossing.length) await expect(page.locator('#controls')).toContainText('overlaps remain');
      else expect(found.crossing).toEqual([]);
      const once = await snapshot(page);
      await clickAway(page);
      await page.keyboard.press('Control+z');
      expect(await snapshot(page), 'a fill is one undo step').toBe(start);
      await button(page, 'Fill frame').click();
      await expect.poll(() => snapshot(page), 'the same fill gives the same poster').toBe(once);
    });
  }
}

for (const algorithm of ['perimeter', 'drawn']) test(`${algorithm} keeps the hub in the middle and every connector flowing out from it`, async ({ page, site }) => {
  await go(page, `${site.url}?autofill=${algorithm}`);
  const found = await page.evaluate(() => {
    const svg = document.querySelector<SVGSVGElement>('#stage svg')!;
    const hub = window.__lr.nodes.find((n) => !n.parent)!;
    const f = svg.querySelector<SVGRectElement>('.frame rect')!.getBBox();
    const paths = [...svg.querySelectorAll<SVGPathElement>('g.links path')];
    const lines = window.__lr.links.map((l, i) => {
      const len = paths[i].getTotalLength();
      return { l, pts: Array.from({ length: 41 }, (_, s) => paths[i].getPointAtLength((len * s) / 40)) };
    });
    const back = lines.filter(({ pts }) => {
      let furthest = 0;
      return pts.some((p) => { const r = Math.hypot(p.x - hub.x, p.y - hub.y); furthest = Math.max(furthest, r); return furthest - r > 4; });
    }).map(({ l }) => l.target.node.name);
    const side = (p: DOMPoint, q: DOMPoint, r: DOMPoint) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const meet = (a: DOMPoint[], b: DOMPoint[]) => a.some((p, i) => i > 0 && b.some((r, j) => j > 0
      && side(a[i - 1], p, b[j - 1]) * side(a[i - 1], p, r) < 0 && side(b[j - 1], r, a[i - 1]) * side(b[j - 1], r, p) < 0));
    const crossing = lines.flatMap((a, i) => lines.slice(i + 1)
      .filter((b) => a.l.source !== b.l.source && a.l.source !== b.l.target && a.l.target !== b.l.source && meet(a.pts, b.pts))
      .map((b) => `${a.l.target.node.name} x ${b.l.target.node.name}`));
    return { lines: lines.length, off: Math.hypot(hub.x - f.x - f.width / 2, hub.y - f.y - f.height / 2), back, crossing };
  });
  expect(found.lines).toBeGreaterThan(SPECIES_COUNT);
  expect(found.off).toBeLessThan(1);
  expect(found).toMatchObject({ back: [], crossing: [] });
});

test('drawn nests small families inside, unless told not to', async ({ poster: page }) => {
  const nest = page.getByLabel('Nest small families in open space');
  /** Names whose outer end is well clear of the frame. */
  const inside = () => page.evaluate(() => {
    const f = document.querySelector('#stage svg .frame rect')!.getBoundingClientRect();
    return window.__lr.nodes.filter((n) => !n.node.children?.length).filter((n) => {
      const b = document.querySelector(`#stage g.node[data-id="${CSS.escape(n.id)}"] text`)!.getBoundingClientRect();
      return Math.min(b.left - f.left, f.right - b.right, b.top - f.top, f.bottom - b.bottom) > f.height * 0.08;
    }).length;
  });
  const fill = async (algorithm: string) => {
    const before = await snapshot(page);
    await page.selectOption('#fill-algo', algorithm);
    await button(page, 'Fill frame').click();
    await expect.poll(() => snapshot(page)).not.toBe(before);
    return snapshot(page);
  };
  await stage(page, 'Arrange');
  await page.fill('#aspect', '3:2');
  await button(page, 'Apply').click();
  await expect(nest).toBeDisabled();
  const edge = await fill('perimeter');
  expect(await inside()).toBe(0);
  await fill('drawn');
  await expect(nest).toBeEnabled();
  expect(await inside()).toBeGreaterThan(0);
  await nest.uncheck();
  expect(await fill('drawn'), 'without nesting it is the Perimeter fill').toBe(edge);
});

test('the same fill gives the same poster in any window', async ({ page, site }) => {
  const filled = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await go(page, `${site.url}?autofill=compact`);
    return snapshot(page);
  };
  const first = await filled(1600, 1000);
  for (const [w, h] of [[1600, 1050], [1100, 700], [2400, 1400]]) expect(await filled(w, h), `${w} x ${h}`).toBe(first);
});

test.describe('top-down', () => {
  test('draws, fills and leaves the fill choice disabled', async ({ poster: page }) => {
    await stage(page, 'Arrange');
    await page.selectOption('#layout-style', 'down');
    expect(await page.evaluate(() => window.__lr.flow)).toBe('down');
    await expect(page.locator('#fill-algo')).toBeDisabled();
    await page.fill('#aspect', '3:2');
    await button(page, 'Apply').click();
    await button(page, 'Fill frame').click();
    await expect(page.locator('#controls')).toContainText('Filled');
    expect(await problems(page)).toEqual({ outside: [], crossing: [], bad: 0 });
    await page.selectOption('#layout-style', 'radial');
    await expect(page.locator('#fill-algo')).toBeEnabled();
    expect(await page.evaluate(() => window.__lr.flow)).toBeUndefined();
  });

  test('connectors run down the page and stay clear of other groups\' labels', async ({ page, site }) => {
    await go(page, `${site.url}?dataset=tall`);
    const hits = await page.evaluate(() => {
      const groups = window.__lr.nodes.filter((n) => n.node.children?.length && n.parent);
      const boxes = groups.map((n) => {
        const t = document.querySelector<SVGTextElement>(`#stage g.node[data-id="${CSS.escape(n.id)}"] text`)!;
        const b = t.getBoundingClientRect();
        return { n, x0: b.left + 3, x1: b.right - 3, y0: b.top + 3, y1: b.bottom - 3 };
      });
      const out: string[] = [];
      const paths = [...document.querySelectorAll<SVGPathElement>('#stage g.links path')];
      window.__lr.links.forEach((l, i) => {
        const p = paths[i], m = p.getScreenCTM()!, len = p.getTotalLength();
        for (let s = 0; s <= 40; s++) {
          const q = p.getPointAtLength((len * s) / 40).matrixTransform(m);
          for (const b of boxes) if (b.n !== l.source && b.n !== l.target && q.x > b.x0 && q.x < b.x1 && q.y > b.y0 && q.y < b.y1) out.push(`${l.target.node.name} crosses ${b.n.node.name}`);
        }
      });
      return { crossings: [...new Set(out)], links: window.__lr.links.length, paths: paths.length, up: window.__lr.links.filter((l) => l.target.y <= l.source.y).length };
    });
    expect(hits.paths).toBe(hits.links);
    expect(hits).toMatchObject({ crossings: [], up: 0 });
  });

  test('works with circles shown', async ({ page, site }) => {
    await go(page, `${site.url}?dataset=tall`);
    await stage(page, 'Style');
    for (const box of await page.locator('#panel-style label.checkbox', { hasText: /circle/i }).all()) await box.click();
    await stage(page, 'Species');
    await button(page, 'Render').click();
    expect(await page.evaluate(() => window.__lr.nodes.filter((n) => !n.node.children?.length).length)).toBe(SPECIES_COUNT);
    expect((await page.locator('#stage g.links').innerHTML())).not.toMatch(/NaN|Infinity/);
  });
});
