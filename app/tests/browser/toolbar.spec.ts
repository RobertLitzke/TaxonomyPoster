// The toolbar, the four stages, the dialogs, and being asked before work is lost.
import type { Page } from '@playwright/test';
import { button, drag, expect, file, go, idOf, labelAt, openInput, saveAs, snapshot, stage, test } from './app';

const undo = (page: Page) => page.getByRole('button', { name: 'Undo' });
const redo = (page: Page) => page.getByRole('button', { name: 'Redo' });
const select = async (page: Page, name: string) => { const { x, y } = await labelAt(page, name); await page.mouse.click(x, y); };

test('each stage shows its own settings, by click or arrow key', async ({ poster: page }) => {
  const main = { Species: '#species', Arrange: '#aspect', Style: '#palette', Print: '#panel-print select' } as const;
  for (const name of Object.keys(main) as (keyof typeof main)[]) {
    await stage(page, name);
    await expect(page.getByRole('tab', { selected: true })).toHaveText(name);
    for (const [other, field] of Object.entries(main)) await expect(page.locator(field).first()).toBeVisible({ visible: other === name });
  }
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { selected: true })).toHaveText('Species');
  await expect(page.getByRole('tab', { selected: true })).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.locator('#panel-print')).toBeVisible();
});

test('keys used in the toolbar and dialogs leave the selected label alone', async ({ poster: page }) => {
  await select(page, 'Prima speciesa');
  const before = await snapshot(page);
  await page.getByRole('tab', { name: 'Species' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('button', { name: 'File', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Keyboard and mouse' }).click();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Escape');
  expect(await snapshot(page)).toBe(before);
  await select(page, 'Prima speciesa');
  await page.keyboard.press('ArrowRight');
  expect(await snapshot(page), 'and it can still be turned').not.toBe(before);
});

test('the File menu works from the keyboard and closes on a click elsewhere', async ({ poster: page }) => {
  const btn = page.getByRole('button', { name: 'File', exact: true }), menu = page.getByRole('menu');
  await btn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Open file…' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: 'Export SVG' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(btn).toBeFocused();
  await btn.click();
  await expect(menu).toBeVisible();
  await page.mouse.click(900, 700);
  await expect(menu).toBeHidden();
});

test('keyboard and mouse help is a dialog', async ({ poster: page }) => {
  const btn = page.getByRole('button', { name: 'Keyboard and mouse' });
  const dialog = page.getByRole('dialog', { name: 'Keyboard and mouse' });
  await btn.click();
  await expect(dialog).toContainText('Rotate the selected label');
  await expect(dialog.locator('kbd', { hasText: ']' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(btn).toBeFocused();
  await btn.click();
  await page.mouse.click(5, 300);
  await expect(dialog, 'a click outside closes it').toBeHidden();
});

test('undo and redo buttons follow the history', async ({ poster: page }) => {
  await expect(undo(page)).toBeDisabled();
  const s0 = await snapshot(page);
  await drag(page, 'Prima speciesa', 80, 50);
  await expect(undo(page)).toBeEnabled();
  await expect(redo(page)).toBeDisabled();
  const s1 = await snapshot(page);
  await undo(page).click();
  expect(await snapshot(page)).toBe(s0);
  await expect(undo(page)).toBeDisabled();
  await redo(page).click();
  expect(await snapshot(page)).toBe(s1);
});

test('saying no to a redraw keeps the edits and puts the setting back', async ({ page, site }) => {
  let asked = 0;
  page.on('dialog', (d) => { asked++; void d.dismiss(); });
  await go(page, site.url);
  await drag(page, 'Prima speciesa', 80, 50);
  const moved = await snapshot(page);
  const list = await page.inputValue('#species');
  const depth = await page.inputValue('#depth');
  const fold = page.locator('label.checkbox', { hasText: 'Fold' }).locator('input');
  const folded = await fold.isChecked();

  await page.fill('#species', 'Prima speciesa');
  await button(page, 'Render').click();
  await expect(page.locator('#species'), 'the typed list stays').toHaveValue('Prima speciesa');
  await button(page, 'Load Fictia').click();
  await expect(page.locator('#species')).toHaveValue('Prima speciesa');
  await page.selectOption('#depth', 'family');
  await expect(page.locator('#depth')).toHaveValue(depth);
  await fold.click();
  expect(await fold.isChecked()).toBe(folded);
  await stage(page, 'Arrange');
  await page.selectOption('#layout-style', 'down');
  await expect(page.locator('#layout-style')).toHaveValue('radial');
  await expect(page.locator('#fill-algo')).toBeEnabled();
  await page.selectOption('#dataset', 'few');
  await expect(page.locator('#dataset')).toHaveValue('fictia');
  expect(asked).toBe(6);
  expect(await snapshot(page)).toBe(moved);
  expect(list).not.toBe('Prima speciesa');
});

test('nothing is asked when there is nothing to lose', async ({ poster: page, dialogs }) => {
  await button(page, 'Render').click();
  await drag(page, 'Prima speciesa', 80, 50);
  await undo(page).click();
  await button(page, 'Render').click();
  // A frame survives a redraw, so adding one is no reason to ask.
  await stage(page, 'Arrange');
  await button(page, 'Apply').click();
  await stage(page, 'Species');
  await button(page, 'Render').click();
  await expect(page.locator('#stage .frame')).toHaveCount(1);
  await drag(page, 'Prima speciesa', 80, 50);
  await saveAs(page, 'safe');
  await expect(page.locator('#app-status')).toContainText('Saved “safe”');
  await page.selectOption('#dataset', 'few');
  await expect(page.locator('#stage')).not.toContainText('Tertia');
  expect(dialogs).toEqual([]);
});

test('opening a layout asks when the poster has unsaved edits', async ({ page, site }) => {
  const asked: string[] = [];
  page.on('dialog', (d) => { asked.push(d.message()); void d.dismiss(); });
  await go(page, site.url);
  const [download] = await Promise.all([page.waitForEvent('download'), file(page, 'Download layout JSON')]);
  await drag(page, 'Prima speciesa', 80, 50);
  const moved = await snapshot(page);
  await page.setInputFiles(openInput, await download.path());
  await expect.poll(() => asked).toEqual([expect.stringMatching(/^Open this layout\?/)]);
  expect(await snapshot(page)).toBe(moved);
  await drag(page, 'Media speciesa', 20, 20);
  expect(await snapshot(page), 'the poster is still live').not.toBe(moved);
});

test('Fill uses the ratio in the box, and a bad ratio is explained', async ({ poster: page }) => {
  const ratio = () => page.locator('#stage .frame rect').first().evaluate((r) => Number(r.getAttribute('width')) / Number(r.getAttribute('height')));
  await stage(page, 'Arrange');
  await expect(button(page, 'Remove frame')).toBeDisabled();
  await button(page, 'Apply').click();
  expect(await ratio()).toBeCloseTo(1.5, 1);
  await page.fill('#aspect', '2:3');
  await button(page, 'Fill frame').click();
  expect(await ratio()).toBeCloseTo(0.667, 1);
  await expect(page.locator('.fill-status')).not.toBeEmpty();
  const filled = await snapshot(page);
  await page.fill('#aspect', 'banana');
  for (const name of ['Apply', 'Fill frame']) {
    await button(page, name).click();
    await expect(page.locator('#aspect-error')).toContainText('two numbers');
  }
  expect(await snapshot(page)).toBe(filled);
  await undo(page).click();
  await expect(page.locator('.fill-status'), 'an undone fill has no result').toBeEmpty();
  await button(page, 'Remove frame').click();
  await expect(page.locator('#stage .frame')).toHaveCount(0);
});

test('the crop frame matches the print size, once there is one', async ({ poster: page }) => {
  await stage(page, 'Arrange');
  await expect(button(page, 'Match crop frame to print size')).toBeDisabled();
  await stage(page, 'Print');
  await expect(page.locator('#panel-print').getByLabel('Orientation')).toBeHidden();
  await page.locator('#panel-print').getByLabel('Print size').selectOption('custom');
  await page.locator('#panel-print').getByLabel('Custom width in').fill('12');
  await page.locator('#panel-print').getByLabel('Custom height in').fill('18');
  await expect(page.locator('#panel-print').getByLabel(/^Export scale/)).toBeHidden();
  await stage(page, 'Arrange');
  await button(page, 'Match crop frame to print size').click();
  await expect(page.locator('#aspect')).toHaveValue('12:18');
  await expect(page.locator('#stage .frame')).toHaveCount(1);
});

test('a preflight report says when it is out of date', async ({ poster: page }) => {
  const stale = page.locator('.preflight-stale');
  await stage(page, 'Print');
  await button(page, 'Preflight for print').click();
  await expect(page.locator('.preflight')).toContainText('No print size set');
  await expect(stale).toBeHidden();
  await drag(page, 'Prima speciesa', 80, 50);
  await expect(stale).toBeVisible();
  await button(page, 'Preflight for print').click();
  await expect(stale).toBeHidden();
  await page.locator('label.checkbox', { hasText: '100% K' }).click();
  await expect(stale).toBeVisible();
});

test('names that cannot be placed are counted on the Species stage', async ({ poster: page }) => {
  await page.fill('#species', 'Prima speciesa\nNihil nullum\nSolo');
  await button(page, 'Render').click();
  await expect(page.getByRole('tab', { name: 'Species 2 names not placed' })).toBeVisible();
  // With nothing matched there is no poster, so nothing to undo, fill or export.
  await page.fill('#species', 'Nihil nullum');
  await button(page, 'Render').click();
  await stage(page, 'Print');
  await expect(button(page, 'Export SVG')).toBeDisabled();
  await stage(page, 'Species');
  await button(page, 'Load Fictia').click();
  expect(await idOf(page, 'Prima speciesa')).not.toBeNull();
  await expect(page.locator('.stage-badge')).toBeHidden();
});

test('everything stays reachable in a small window', async ({ poster: page }) => {
  for (const size of [{ width: 1000, height: 650 }, { width: 390, height: 780 }]) {
    await page.setViewportSize(size);
    for (const name of ['Species', 'Arrange', 'Style', 'Print'] as const) {
      await stage(page, name);
      const over = await page.evaluate(() => {
        const side = document.querySelector('#controls')!;
        return [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight, side.scrollWidth - side.clientWidth];
      });
      expect(over.every((d) => d <= 0), `${name} at ${size.width}: ${over}`).toBe(true);
    }
    await expect(page.getByRole('button', { name: 'Keyboard and mouse' })).toBeInViewport({ ratio: 1 });
    expect((await page.locator('#stage').boundingBox())!.height).toBeGreaterThan(200);
  }
});
