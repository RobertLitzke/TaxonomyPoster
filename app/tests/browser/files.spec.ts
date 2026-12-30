// Getting posters and layouts in and out: local/, files from disk, and static hosting.
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { build } from 'vite';
import { fixtureFile, SPECIES_COUNT } from '../fixture';
import { APP, button, drag, expect, file as chooseFile, go, openInput as openFile, saveAs, snapshot, stage, test, writePosters } from './app';

const asFile = (name: string, body: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(body) });

test('a fresh clone explains how to get a poster, and can open one from disk', async ({ page, emptySite }) => {
  await go(page, emptySite.url);
  await expect(page.locator('#stage')).toContainText('No posters yet');
  await expect(page.locator('#controls')).toBeHidden();
  await expect(page.getByRole('tablist')).toBeHidden();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#stage').getByRole('button', { name: 'Open file…' }).click()]);
  expect(chooser.isMultiple()).toBe(false);
  await page.setInputFiles(openFile, asFile('mine.json', JSON.stringify(fixtureFile())));
  await expect(page.locator('#species')).toBeVisible();
  await expect(page.locator('#stage g.node').first()).toBeAttached();
  await saveAs(page, 'first');
  await expect.poll(() => existsSync(join(emptySite.local, 'layouts/opened-mine/first.json'))).toBe(true);
});

for (const style of ['radial', 'down']) {
  test(`a ${style} layout saves to local/ and reopens as it was`, async ({ poster: page, site, dialogs }) => {
    const name = `tuned (${style})`, file = join(site.local, `layouts/fictia/${name}.json`);
    await stage(page, 'Arrange');
    await page.selectOption('#layout-style', style);
    await drag(page, 'Prima speciesa', 40, 60);
    const saved = await snapshot(page);
    await saveAs(page, name);
    await expect(page.locator('#app-status')).toContainText(`Saved “${name}”`);
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(JSON.parse(readFileSync(file, 'utf8')).meta.layoutStyle).toBe(style);

    await page.keyboard.press('Control+s');
    await expect(page.getByLabel('Layout name')).toHaveValue(name);
    await page.keyboard.press('Enter');
    await expect.poll(() => dialogs).toEqual([expect.stringMatching(/^Replace/)]);

    await page.reload();
    await expect(page.locator('#stage g.node').first()).toBeAttached();
    await chooseFile(page, name);
    await expect.poll(() => snapshot(page)).toBe(saved);
    await expect(page.locator('#layout-style')).toHaveValue(style);
  });
}

test('names that cannot be files are refused with a reason', async ({ poster: page }) => {
  await saveAs(page, 'a/b');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('alert')).toContainText('use letters, digits');
  await dialog.getByLabel('Layout name').fill('  ');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Give the layout a name first');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
});

test('reconcile adds what a saved layout lacks', async ({ poster: page, dialogs }) => {
  await page.fill('#species', (await page.inputValue('#species')).split('\n').slice(3).join('\n'));
  await button(page, 'Render').click();
  const [download] = await Promise.all([page.waitForEvent('download'), chooseFile(page, 'Download layout JSON')]);
  await button(page, 'Load Fictia').click();
  await chooseFile(page, 'Reconcile layouts to the species list');
  await expect(page.getByRole('menuitemcheckbox')).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await page.setInputFiles(openFile, asFile('short.json', readFileSync(await download.path(), 'utf8')));
  await expect.poll(() => dialogs.join()).toContain('+ 3 added');
  expect(await page.evaluate(() => window.__lr.nodes.filter((n) => !n.node.children?.length).length)).toBe(SPECIES_COUNT);
});

test('a layout whose poster is gone still draws, and says so', async ({ poster: page }) => {
  const [download] = await Promise.all([page.waitForEvent('download'), chooseFile(page, 'Download layout JSON')]);
  const layout = JSON.parse(readFileSync(await download.path(), 'utf8'));
  layout.meta.dataset.id = 'gone';
  await page.setInputFiles(openFile, asFile('orphan.json', JSON.stringify(layout)));
  await expect(page.locator('#app-error')).toContainText('gone');
  expect(await page.evaluate(() => window.__lr.nodes.length)).toBe(layout.nodes.length);
});

test('files that are neither are reported, and the poster stays', async ({ poster: page }) => {
  const before = await snapshot(page);
  await page.setInputFiles(openFile, asFile('bad.json', '{nope'));
  await expect(page.locator('#app-error')).toContainText('not a JSON file');
  await page.setInputFiles(openFile, asFile('other.json', '{"hello":1}'));
  await expect(page.locator('#app-error')).toContainText('not a taxonomy layout');
  expect(await snapshot(page)).toBe(before);
});

test('markup in a data file is shown as text', async ({ poster: page }) => {
  const nasty = '<img src=x onerror="window.__hit=1">';
  const file = fixtureFile();
  file.meta.title = nasty;
  file.tree.children![0].common = nasty;
  file.tree.children![0].children![0].children![0].children![0].common = nasty;
  await page.setInputFiles(openFile, asFile('nasty.json', JSON.stringify(file)));
  await expect(page.locator('#stage')).toContainText('onerror');
  await stage(page, 'Style');
  await page.locator('label.checkbox', { hasText: 'Show title block' }).click();
  await stage(page, 'Species');
  await page.fill('#species', nasty);
  await button(page, 'Render').click();
  expect(await page.evaluate(() => [document.querySelectorAll('img').length, (window as { __hit?: number }).__hit])).toEqual([0, undefined]);
});

test('a static build works from a subfolder, with and without posters', async ({ page }) => {
  const dir = mkdtempSync(join(tmpdir(), 'poster-site-'));
  await build({ root: APP, logLevel: 'error', build: { outDir: dir, emptyOutDir: true } });
  const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const server = createServer((req, res) => {
    const path = new URL(req.url!, 'http://x').pathname.replace(/^\/sub/, '').replace(/\/$/, '/index.html');
    const file = join(dir, path);
    if (!existsSync(file)) { res.statusCode = 404; res.end(); return; }
    res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise<void>((r) => server.listen(0, r));
  const url = `http://localhost:${(server.address() as { port: number }).port}/sub/`;
  try {
    await page.goto(url);
    await expect(page.locator('#stage')).toContainText('No posters yet');
    expect(existsSync(join(dir, 'local')), 'no poster data in the build').toBe(false);
    const posters = mkdtempSync(join(tmpdir(), 'poster-static-'));
    writePosters(posters);
    cpSync(posters, join(dir, 'local'), { recursive: true });
    rmSync(posters, { recursive: true });
    await page.reload();
    await expect(page.locator('#stage g.node').first()).toBeAttached();
    await page.getByRole('button', { name: 'File', exact: true }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Open file…', /^Download layout JSON/, 'Export SVG']);
    writeFileSync(join(dir, 'local/posters.json'), '{broken');
    await page.reload();
    await expect(page.locator('#app-error')).not.toBeEmpty();
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
