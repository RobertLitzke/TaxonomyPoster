// Test fixtures: each worker gets its own dev server on its own local/ folder, so tests
// never see a real one. Pages fail the test on any uncaught error.
import { test as base, expect, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { fixtureFile } from '../fixture';
import type { LayoutResult } from '../../src/types';

export const APP = fileURLToPath(new URL('../..', import.meta.url));

declare global {
  interface Window { __booted: Promise<void>; __lr: LayoutResult; __decor: { id: string; x: number; y: number }[] }
}

export function writePosters(dir: string): void {
  mkdirSync(join(dir, 'data'), { recursive: true });
  writeFileSync(join(dir, 'data/fictia.json'), JSON.stringify(fixtureFile()));
  writeFileSync(join(dir, 'data/few.txt'), '# a preset\nPrima speciesa\nPrima speciesb\nMedia speciesa\n');
  writeFileSync(join(dir, 'posters.json'), JSON.stringify({
    version: 1, default: 'fictia',
    datasets: [
      { id: 'fictia', label: 'Fictia', file: 'fictia.json' },
      { id: 'tall', label: 'Fictia, top-down', file: 'fictia.json', layoutStyle: 'down' },
      { id: 'framed', label: 'Fictia, framed', file: 'fictia.json', frame: { ratioW: 3, ratioH: 2, x: -250, y: -110, w: 2190, h: 1460 } },
      { id: 'few', label: 'A few', file: 'fictia.json', preset: 'few.txt', exampleLabel: 'the few' },
    ],
  }));
}

interface Site { url: string; local: string }
async function serve(local: string): Promise<{ url: string; close: () => Promise<void> }> {
  process.env.TAXONOMY_LOCAL = local;
  process.env.BACKGROUND_REMOVER_URL = 'http://127.0.0.1:9';   // never the real one, if it is running
  const server = await createServer({ root: APP, cacheDir: join(local, '.vite'), logLevel: 'error', server: { port: 0, strictPort: false, open: false, hmr: false, watch: null } });
  await server.listen();
  return { url: server.resolvedUrls!.local[0], close: () => server.close() };
}
const site = (fill: (dir: string) => void) => async ({}, use: (s: Site) => Promise<void>) => {
  const local = mkdtempSync(join(tmpdir(), 'poster-local-'));
  fill(local);
  const { url, close } = await serve(local);
  await use({ url, local });
  await close();
  rmSync(local, { recursive: true, force: true });
};

export const test = base.extend<{ dialogs: string[]; poster: Page }, { site: Site; emptySite: Site }>({
  site: [site(writePosters), { scope: 'worker' }],
  emptySite: [site(() => {}), { scope: 'worker' }],
  dialogs: async ({ page }, use) => {
    const seen: string[] = [];
    page.on('dialog', (d) => { seen.push(d.message()); void d.accept(); });
    await use(seen);
  },
  page: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  },
  /** The fixture poster, drawn and ready. */
  poster: async ({ page, site, dialogs }, use) => {
    void dialogs;
    await go(page, site.url);
    await use(page);
  },
});
export { expect };

export async function go(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => window.__booted);
  await page.evaluate(() => window.__booted);
}

/** Everything undo and saving must preserve. */
export const snapshot = (page: Page) => page.evaluate(() => {
  const r = window.__lr;
  const n1 = (v: number | undefined) => (v === undefined ? null : Math.round(v * 10) / 10);
  return JSON.stringify({
    nodes: r.nodes.map((n) => [n.id, n1(n.x), n1(n.y), n.tilt === undefined ? null : Math.round(n.tilt * 1000), n1(n.fontScale), n.parent?.id ?? null, n.depth]),
    links: r.links.map((l) => [l.source.id, l.target.id, l.curve ?? null]),
    decor: window.__decor.map((d) => [d.id, n1(d.x), n1(d.y)]),
  });
});

/** Open one of the four stages, whose settings then fill the sidebar. */
export const stage = (page: Page, name: 'Species' | 'Arrange' | 'Style' | 'Print') => page.getByRole('tab', { name }).click();

/** Choose something from the File menu. */
export async function file(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'File', exact: true }).click();
  await page.getByRole('menu').locator('button', { hasText: item }).click();
}

export async function saveAs(page: Page, name: string): Promise<void> {
  await file(page, 'Save layout…');
  await page.getByLabel('Layout name').fill(name);
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
}

export const openInput = '#toolbar input[type=file]';

export const button = (page: Page, name: string) => page.locator('#controls').getByRole('button', { name, exact: true });

export const idOf = (page: Page, name: string) =>
  page.evaluate((name) => window.__lr.nodes.find((n) => n.node.name === name)?.id ?? null, name);

/** The middle of a node's label on screen. */
export async function labelAt(page: Page, name: string): Promise<{ x: number; y: number }> {
  const id = await idOf(page, name);
  const box = await page.locator(`#stage g.node[data-id="${id}"] text`).first().boundingBox();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

export async function drag(page: Page, name: string, dx: number, dy: number): Promise<void> {
  const { x, y } = await labelAt(page, name);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 5 });
  await page.mouse.up();
}

/** Click an empty corner, so keys go to the poster. */
export const clickAway = (page: Page) => page.locator('#stage').click({ position: { x: 5, y: 5 } });
