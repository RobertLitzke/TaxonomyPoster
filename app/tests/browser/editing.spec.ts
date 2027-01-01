import { button, clickAway, drag, expect, go, idOf, labelAt, snapshot, stage, test } from './app';

test('drags undo and redo one at a time', async ({ poster: page }) => {
  const s0 = await snapshot(page);
  await drag(page, 'Prima speciesa', 80, 50);
  const s1 = await snapshot(page);
  await drag(page, 'Prima speciesa', -40, 90);
  const s2 = await snapshot(page);
  expect(new Set([s0, s1, s2]).size).toBe(3);
  await page.keyboard.press('Control+z');
  expect(await snapshot(page)).toBe(s1);
  await page.keyboard.press('Control+z');
  expect(await snapshot(page)).toBe(s0);
  await page.keyboard.press('Control+z');
  expect(await snapshot(page), 'nothing before the first step').toBe(s0);
  await page.keyboard.press('Control+Shift+z');
  expect(await snapshot(page)).toBe(s1);
  await page.keyboard.press('Control+y');
  expect(await snapshot(page)).toBe(s2);
  await page.keyboard.press('Control+z');
  await drag(page, 'Media speciesa', 30, 30);
  const s3 = await snapshot(page);
  await page.keyboard.press('Control+y');
  expect(await snapshot(page), 'a new edit drops the redo steps').toBe(s3);
});

test('a dragged node keeps its connector', async ({ poster: page }) => {
  const paths = () => page.locator('#stage g.links path').evaluateAll((els) => els.map((e) => e.getAttribute('d')));
  const before = await paths();
  await drag(page, 'Prima speciesa', 80, 50);
  const after = await paths();
  const changed = after.filter((d, i) => d !== before[i]);
  expect(changed.length).toBeGreaterThan(0);
  expect(after.join()).not.toMatch(/NaN|undefined/);
});

test('dragging a group redraws the connectors that pass it', async ({ poster: page }) => {
  // A group with a leaf beside it, on the same parent: the leaf's connector bends where the group is.
  const { name, dx, dy } = await page.evaluate(() => {
    const { nodes, cx, cy } = window.__lr;
    const group = nodes.find((g) => g.depth > 1 && g.node.children?.length && nodes.some((n) => n.parent === g.parent && !n.node.children?.length))!;
    return { name: group.node.name, dx: (cx - group.x) / 5, dy: (cy - group.y) / 5 };
  });
  const connectors = () => page.evaluate(() => [...document.querySelectorAll<SVGPathElement>('#stage [data-link-id]')].map((p) => p.dataset.centerD));
  const start = await connectors();
  await drag(page, name, dx, dy);
  const dragged = await connectors();
  expect(dragged).not.toEqual(start);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');   // draws the whole poster again
  expect(await connectors()).toEqual(dragged);
});

test('keys rotate and resize the selected label', async ({ poster: page }) => {
  const { x, y } = await labelAt(page, 'Media speciesb');
  await page.mouse.click(x, y);
  const before = await snapshot(page);
  await page.keyboard.press('ArrowRight');
  const turned = await snapshot(page);
  await page.keyboard.press('Equal');
  expect(new Set([before, turned, await snapshot(page)]).size).toBe(3);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  expect(await snapshot(page)).toBe(before);
});

test('Delete removes a pass-through group, and undo brings it back', async ({ poster: page }) => {
  // Solidae holds one genus with one species, so it has a single child on the poster.
  const id = await idOf(page, 'Solidae');
  const { x, y } = await labelAt(page, 'Solidae');
  await page.mouse.click(x, y);
  const before = await snapshot(page);
  await page.keyboard.press('Delete');
  expect(await idOf(page, 'Solidae')).toBeNull();
  await expect(page.locator(`#stage g.node[data-id="${id}"]`)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  expect(await snapshot(page)).toBe(before);
  await expect(page.locator(`#stage g.node[data-id="${id}"]`)).toHaveCount(1);
});

test('Ctrl+Z in the species box leaves the poster alone', async ({ poster: page }) => {
  await drag(page, 'Prima speciesa', 80, 50);
  const moved = await snapshot(page);
  await page.locator('#species').click();
  await page.keyboard.type('x');
  await page.keyboard.press('Control+z');
  expect(await snapshot(page)).toBe(moved);
});

test('recolouring keeps hand edits; Render asks, then starts over', async ({ poster: page, dialogs }) => {
  const fresh = await snapshot(page);
  await drag(page, 'Prima speciesa', 80, 50);
  const moved = await snapshot(page);
  const colours = () => page.evaluate(() => window.__lr.nodes.map((n) => n.color).join());
  const c0 = await colours();
  await stage(page, 'Style');
  await page.selectOption('#palette', { index: 2 });
  expect(await colours()).not.toBe(c0);
  expect(await snapshot(page)).toBe(moved);
  expect(dialogs).toEqual([]);
  await stage(page, 'Species');
  await button(page, 'Render').click();
  expect(dialogs).toEqual([expect.stringMatching(/^Redraw the poster/)]);
  expect(await snapshot(page)).toBe(fresh);
  await clickAway(page);
  await page.keyboard.press('Control+z');
  expect(await snapshot(page), 'history starts at the redraw').toBe(fresh);
});

test('clicking the poster takes the keyboard from the panel', async ({ poster: page }) => {
  await page.focus('#depth');
  const depth = await page.inputValue('#depth');
  await clickAway(page);
  await page.keyboard.press('ArrowUp');
  expect(await page.inputValue('#depth')).toBe(depth);
});

test('the species list drives the poster, and names it cannot place are listed', async ({ poster: page }) => {
  await page.fill('#species', 'Prima speciesa\nPrima speciesb\nNihil nullum\nSolo');
  await button(page, 'Render').click();
  expect(await page.evaluate(() => window.__lr.nodes.filter((n) => !n.node.children?.length).length)).toBe(2);
  await expect(page.locator('#controls')).toContainText('Nihil nullum');
  await expect(page.locator('#controls')).toContainText('Solo (needs genus and species)');
  await page.fill('#species', 'Nihil nullum');
  await button(page, 'Render').click();
  await expect(page.locator('#stage')).toContainText('No species matched');
});

test('detail depth and folding change what is drawn', async ({ poster: page }) => {
  await page.selectOption('#depth', 'family');
  expect(await page.evaluate(() => new Set(window.__lr.nodes.map((n) => n.rank)).has('genus'))).toBe(false);
  await page.selectOption('#depth', 'species');
  expect(await idOf(page, 'Tertia')).toBeNull();
  expect(await idOf(page, 'Tertia speciesa')).not.toBeNull();
});

test('switching posters loads its own list and layout', async ({ poster: page, site }) => {
  await page.selectOption('#dataset', 'few');
  await expect(page.locator('#species')).toHaveValue(/Prima speciesa/);
  await expect.poll(() => page.evaluate(() => window.__lr.nodes.filter((n) => !n.node.children?.length).length)).toBe(3);
  await go(page, `${site.url}?dataset=tall`);
  expect(await page.evaluate(() => window.__lr.flow)).toBe('down');
  await expect(page.locator('#layout-style')).toHaveValue('down');
});
