// The exported SVG, preflight, and the decor images that end up inside it.
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fixtureTree } from '../fixture';
import type { TaxonNode } from '../../src/types';
import { button, clickAway, expect, file, go, openInput, snapshot, stage, test } from './app';

const commons = (n: TaxonNode): string[] => (n.children ? n.children.flatMap(commons) : [n.common!]);
const panel = (page: Page, label: string) => page.locator('#controls').getByLabel(label);

async function exportSvg(page: Page): Promise<string> {
  const [download] = await Promise.all([page.waitForEvent('download'), file(page, 'Export SVG')]);
  return readFileSync(await download.path(), 'utf8');
}
/** Parse as strict XML in the page and pull out what a reader would check. */
const inspect = (page: Page, svg: string) => page.evaluate((text) => {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const root = doc.documentElement;
  const refs = [...doc.querySelectorAll('*')].flatMap((e) => [...e.attributes]);
  const ids = [...doc.querySelectorAll('[id]')].map((e) => e.id);
  return {
    parses: !doc.querySelector('parsererror'),
    size: [root.getAttribute('width'), root.getAttribute('height')],
    words: [...doc.querySelectorAll('text')].map((t) => t.textContent).join('|'),
    scripts: doc.querySelectorAll('script, foreignObject').length,
    remote: refs.filter((a) => a.localName === 'href' && !/^(#|data:)/.test(a.value)).map((a) => a.value),
    handlers: refs.filter((a) => a.name.startsWith('on')).map((a) => a.name),
    dangling: refs.flatMap((a) => [...a.value.matchAll(/url\(["']?#([^"')]+)/g)].map((m) => m[1])).filter((id) => !ids.includes(id)),
    repeated: ids.filter((id, i) => ids.indexOf(id) !== i),
    kOnly: doc.querySelectorAll('[data-ink="k"]').length,
  };
}, svg);

for (const dataset of ['fictia', 'tall']) {
  test(`${dataset} exports a self-contained SVG with live text`, async ({ page, site }) => {
    await go(page, `${site.url}?dataset=${dataset}`);
    const svg = await exportSvg(page);
    const got = await inspect(page, svg);
    expect(got).toMatchObject({ parses: true, scripts: 0, remote: [], handlers: [], dangling: [], repeated: [], kOnly: 0 });
    for (const name of commons(fixtureTree())) expect(got.words).toContain(name);
    expect(svg).toMatch(/@font-face[^}]*url\(["']?data:font\/woff2/);
    expect(svg).not.toMatch(/NaN|Infinity|undefined/);
  });
}

test('a print size sets the sheet, bleed and crop marks', async ({ poster: page }) => {
  await stage(page, 'Print');
  await panel(page, 'Print size').selectOption('custom');
  await panel(page, 'Custom width in').fill('12');
  await panel(page, 'Custom height in').fill('18');
  await panel(page, 'Orientation').selectOption('landscape');
  // 18 x 12 in, plus per side: 0.125 bleed, 0.25 marks, 0.0625 clear.
  expect((await inspect(page, await exportSvg(page))).size).toEqual(['18.875in', '12.875in']);
  await page.locator('label.checkbox', { hasText: 'Crop marks' }).click();
  expect((await inspect(page, await exportSvg(page))).size).toEqual(['18.25in', '12.25in']);
});

test('black-only text is marked in the file', async ({ poster: page }) => {
  await stage(page, 'Print');
  await page.locator('label.checkbox', { hasText: '100% K' }).click();
  expect((await inspect(page, await exportSvg(page))).kOnly).toBeGreaterThan(40);
});

test('preflight reports against the trim', async ({ poster: page }) => {
  await stage(page, 'Print');
  const report = page.locator('.preflight');
  await button(page, 'Preflight for print').click();
  await expect(report).toContainText('No print size set');
  await panel(page, 'Print size').selectOption('custom');
  await panel(page, 'Bleed (inches)').fill('0');
  await button(page, 'Preflight for print').click();
  await expect(report).toContainText('No bleed');
  await panel(page, 'Bleed (inches)').fill('0.125');
  await panel(page, 'Custom width in').fill('2');
  await panel(page, 'Custom height in').fill('3');
  await button(page, 'Preflight for print').click();
  await expect(report).not.toContainText('No bleed');
  await expect(report).toContainText(/\d pt/);
});

const HOSTILE = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 10 10" onload="window.__hit=1">
  <style>@import url(https://evil.example/a.css); .a { fill: #336699 } .b { fill: u\\72l(https://evil.example/b.png) } body { display: none }</style>
  <script>window.__hit = 1</script>
  <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="window.__hit=1"/></body></foreignObject>
  <defs><clipPath id="frame-clip"><rect width="9" height="9"/></clipPath></defs>
  <a href="javascript:window.__hit=1"><path class="a" d="M0 0h5v5z" onclick="window.__hit=1"/></a>
  <image href="https://evil.example/c.png" width="5" height="5"/>
  <use xlink:href="https://evil.example/d.svg#x"/>
  <rect class="b" width="3" height="3" fill="url(https://evil.example/e)" clip-path="url(#frame-clip)"/>
  <circle cx="5" cy="5" r="2" style="filter:url('//evil.example/f')"/>
</svg>`;

test('a dropped SVG is stripped of anything active, and its artwork kept', async ({ poster: page }) => {
  const asked: string[] = [];
  page.on('request', (r) => { if (r.url().includes('evil')) asked.push(r.url()); });
  await page.setInputFiles('#panel-arrange input[type=file]', { name: 'hostile bird.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(HOSTILE) });
  await page.waitForFunction(() => window.__decor.length === 1);
  await expect(page.locator('#stage [data-decor-id] path')).toHaveCount(1);
  expect(await page.locator('#stage [data-decor-id] path').first().evaluate((e) => getComputedStyle(e).fill)).toBe('rgb(51, 102, 153)');
  const svg = await exportSvg(page);
  expect(svg).not.toMatch(/evil|javascript:|__hit/);
  expect(await inspect(page, svg)).toMatchObject({ parses: true, scripts: 0, remote: [], handlers: [], dangling: [], repeated: [] });
  expect(asked).toEqual([]);
  expect(await page.evaluate(() => (window as { __hit?: number }).__hit)).toBeUndefined();
  await expect(page.locator('body')).toBeVisible();
});

test('decor images undo, redo, and travel with a saved layout', async ({ poster: page }) => {
  const dot = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="#335588"/></svg>';
  await page.setInputFiles('#panel-arrange input[type=file]', { name: 'dot.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(dot) });
  const placed = page.locator('#stage svg [data-decor-id]');
  await expect(placed).not.toHaveCount(0);
  const withDecor = await snapshot(page);
  const [download] = await Promise.all([page.waitForEvent('download'), file(page, 'Download layout JSON')]);
  await clickAway(page);
  await page.keyboard.press('Control+z');
  await expect(placed).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(placed).not.toHaveCount(0);
  await page.keyboard.press('Control+z');
  await page.setInputFiles(openInput, await download.path());
  await expect(placed).not.toHaveCount(0);
  expect(await snapshot(page)).toBe(withDecor);
});

/** A bitmap drawn by `paint` (a function body given `c`, a 2D context 200 x 100). */
async function addBitmap(page: Page, paint: string): Promise<void> {
  const url = await page.evaluate((paint) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 100 });
    new Function('c', paint)(canvas.getContext('2d'));
    return canvas.toDataURL('image/jpeg', 0.9);
  }, paint);
  await page.setInputFiles('#panel-arrange input[type=file]', { name: 'bird.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(url.split(',')[1], 'base64') });
  await page.waitForFunction(() => window.__decor.length === 1);
}

test('Cut out clears a plain background, leaves the subject where it was, and undoes', async ({ poster: page }) => {
  await stage(page, 'Arrange');
  await addBitmap(page, "c.fillStyle = '#fff'; c.fillRect(0, 0, 200, 100); c.fillStyle = '#235'; c.fillRect(120, 20, 60, 40);");
  const image = page.locator('#stage [data-decor-id] image').first();
  const before = (await image.boundingBox())!;
  await button(page, 'Cut out bird.jpg').click();
  await expect(page.locator('#app-status')).toContainText('Cut out bird.jpg');
  const after = (await image.boundingBox())!;
  const k = before.width / 200;
  for (const [got, want] of [[after.x, before.x + 120 * k], [after.y, before.y + 20 * k], [after.width, 60 * k], [after.height, 40 * k]]) expect(Math.abs(got - want)).toBeLessThan(2);
  expect(await image.getAttribute('href')).toMatch(/^data:image\/png/);
  await clickAway(page);
  await page.keyboard.press('Control+z');
  await expect(image).toHaveAttribute('href', /^data:image\/jpeg/);
});

test('a busy background is left alone, with advice', async ({ poster: page }) => {
  await stage(page, 'Arrange');
  await addBitmap(page, "for (let x = 0; x < 200; x += 10) { c.fillStyle = `hsl(${x * 7} 90% 50%)`; c.fillRect(x, 0, 10, 100); }");
  await button(page, 'Cut out bird.jpg').click();
  await expect(page.locator('#app-error')).toContainText('not a plain colour');
  await expect(page.locator('#stage [data-decor-id] image').first()).toHaveAttribute('href', /^data:image\/jpeg/);
});

test('a file that is no image is refused', async ({ poster: page }) => {
  await page.setInputFiles('#panel-arrange input[type=file]', { name: 'broken.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg') });
  await expect(page.locator('#app-error')).toContainText('not a readable SVG');
  expect(await page.evaluate(() => window.__decor.length)).toBe(0);
});
