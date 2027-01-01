// What part of the page the stage shows when a poster opens, and after a double-click.
import type { Page } from '@playwright/test';
import { button, expect, file, go, openInput, stage, test } from './app';

/** Parts of the crop frame that are off the stage, in screen pixels. */
const cutOff = (page: Page) => page.evaluate(() => {
  const s = document.querySelector('#stage')!.getBoundingClientRect();
  const f = document.querySelector('#stage .frame')!.getBoundingClientRect();
  return { left: Math.max(0, s.left - f.left), top: Math.max(0, s.top - f.top), right: Math.max(0, f.right - s.right), bottom: Math.max(0, f.bottom - s.bottom) };
});
const whole = { left: 0, top: 0, right: 0, bottom: 0 };
const viewBox = (page: Page) => page.locator('#stage svg').first().getAttribute('viewBox');

test('a poster with a frame larger than its canvas opens whole, and a double-click returns to that', async ({ page, site }) => {
  await go(page, `${site.url}?dataset=framed`);
  expect(await cutOff(page)).toEqual(whole);
  const home = await viewBox(page);
  await page.locator('#stage').hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, -600);
  await expect.poll(() => viewBox(page)).not.toBe(home);
  await page.locator('#stage').dblclick({ position: { x: 20, y: 20 } });
  await expect.poll(() => viewBox(page)).toBe(home);
});

test('redrawing keeps the view', async ({ page, site }) => {
  await go(page, `${site.url}?dataset=framed`);
  await page.locator('#stage').hover({ position: { x: 20, y: 20 } });
  const home = await viewBox(page);
  await page.mouse.wheel(0, -600);
  await expect.poll(() => viewBox(page)).not.toBe(home);
  const zoomed = await viewBox(page);
  await stage(page, 'Arrange');
  await page.fill('#aspect', '1:1');
  await button(page, 'Apply').click();
  expect(await viewBox(page)).toBe(zoomed);
});

test('opening a layout shows its whole frame, whatever the view was', async ({ page, site, dialogs }) => {
  void dialogs;
  await go(page, `${site.url}?dataset=framed`);
  const home = await viewBox(page);
  const [download] = await Promise.all([page.waitForEvent('download'), file(page, 'Download layout JSON')]);
  await page.locator('#stage').hover({ position: { x: 20, y: 20 } });
  await page.mouse.wheel(0, -600);
  await expect.poll(() => viewBox(page)).not.toBe(home);
  await page.setInputFiles(openInput, await download.path());
  await expect.poll(() => viewBox(page)).toBe(home);
  expect(await cutOff(page)).toEqual(whole);
});
