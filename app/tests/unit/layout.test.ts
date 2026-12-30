import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fillFrameDown, frameForDown, layoutDown } from '../../src/layout/down';
import { applyColoring, DEFAULT_CONFIG, layout } from '../../src/layout/radial';
import { reconcileLayout } from '../../src/layout/reconcile';
import { importJson, layoutJson } from '../../src/render/export';
import { PALETTES } from '../../src/render/palette';
import { BIRD_LADDER, setLadder } from '../../src/taxonomy/ranks';
import { parseDataset } from '../../src/taxonomy/dataset';
import { foldMonotypicGenera } from '../../src/taxonomy/resolver';
import type { LayoutNode, LayoutResult } from '../../src/types';
import { fixtureFile, fixtureTree, SPECIES_COUNT } from '../fixture';

const palette = PALETTES[0];
const useFixtureLadder = () => setLadder(parseDataset(fixtureFile(), { id: 'f', label: 'F', file: 'f' }).ladder);
beforeAll(useFixtureLadder);
afterAll(() => setLadder(BIRD_LADDER));

const radial = () => layout(fixtureTree(), palette, DEFAULT_CONFIG, {});
const down = (opts = {}) => layoutDown(fixtureTree(), palette, DEFAULT_CONFIG, { hideLeafCircles: true, intermediateTextStyle: true, ...opts });
const leavesOf = (r: LayoutResult) => r.nodes.filter((n) => !n.node.children?.length);
const named = (r: LayoutResult, name: string) => r.nodes.find((n) => n.node.name === name)!;
const speciesNames = () => leavesOf(radial()).map((n) => n.node.name);

describe.each([['hub and spoke', radial], ['top-down', down]])('%s layout', (_name, make) => {
  it('places every taxon once and links it to its parent', () => {
    const r = make();
    expect(leavesOf(r)).toHaveLength(SPECIES_COUNT);
    expect(r.links).toHaveLength(r.nodes.length - 1);
    expect(new Set(r.nodes.map((n) => n.id)).size).toBe(r.nodes.length);
    for (const l of r.links) expect(l.target.parent).toBe(l.source);
    for (const n of r.nodes) {
      expect([n.x, n.y, n.r].every(Number.isFinite)).toBe(true);
      expect(n.depth).toBe(n.parent ? n.parent.depth + 1 : 0);
      expect(n.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
  it('gives the same answer every time', () => {
    expect(layoutJson(make())).toBe(layoutJson(make()));
  });
  // Positions change only on purpose: rerun with `npx vitest run -u` when they should.
  it('matches the recorded positions', () => {
    expect(make().nodes.map((n) => `${n.node.name} ${Math.round(n.x)} ${Math.round(n.y)}`)).toMatchSnapshot();
  });
  it('colours each branch with one hue, and neighbours differently', () => {
    const r = make();
    applyColoring(r, palette, { contrastOrders: true });
    const orders = ['Primales', 'Mediales', 'Ultimales'].map((n) => named(r, n).hueIndex);
    expect(new Set(orders).size).toBe(3);
    for (const n of leavesOf(r)) {
      let top: LayoutNode = n;
      while (top.depth > 1) top = top.parent!;
      expect(n.hueIndex).toBe(top.hueIndex);
    }
  });
});

describe('top-down layout', () => {
  it('puts each rank on a row and every leaf on the bottom one', () => {
    const r = down();
    const rowOf = (rank: string) => [...new Set(r.nodes.filter((n) => n.rank === rank).map((n) => n.y))];
    const ys = ['class', 'order', 'family', 'genus', 'species'].map(rowOf);
    expect(ys.every((y) => y.length === 1)).toBe(true);
    expect(ys.map((y) => y[0])).toEqual(ys.map((y) => y[0]).sort((a, b) => a - b));
    expect(r.flow).toBe('down');
  });
  it('keeps leaves on the bottom row when some skip a rank', () => {
    const r = layoutDown(foldMonotypicGenera(fixtureTree()), palette, DEFAULT_CONFIG, { hideLeafCircles: true });
    expect(new Set(leavesOf(r).map((n) => n.y)).size).toBe(1);
  });
  it.each([true, false])('leaves room for every name (circles hidden: %s)', (hideLeafCircles) => {
    const r = down({ hideLeafCircles, intermediateTextStyle: hideLeafCircles });
    const row = leavesOf(r).sort((a, b) => a.x - b.x);
    for (let i = 1; i < row.length; i++) expect(row[i].x - row[i - 1].x).toBeGreaterThanOrEqual(hideLeafCircles ? 14 : 2 * row[i].r);
    expect(row[0].x).toBeGreaterThan(0);
    expect(row.at(-1)!.x).toBeLessThan(r.width);
  });
  it('never lets one branch cross into another', () => {
    const order = leavesOf(down()).sort((a, b) => a.x - b.x).map((n) => n.parent!.node.name);
    expect(order.filter((g, i) => g !== order[i - 1])).toHaveLength(new Set(order).size);
  });
  it('follows a given order for the first tier', () => {
    const r = down({ ringOrder: ['Ultimales', 'Primales'] });
    const xs = ['Ultimales', 'Primales', 'Mediales'].map((n) => named(r, n).x);
    expect(xs).toEqual([...xs].sort((a, b) => a - b));
  });
  it('handles a root with a single species', () => {
    const r = layoutDown({ name: 'R', rank: 'class', count: 1, children: [{ name: 'A b', rank: 'species', count: 1 }] }, palette, DEFAULT_CONFIG);
    expect(r.nodes.every((n) => Number.isFinite(n.x + n.y))).toBe(true);
    expect(fillFrameDown(r, frameForDown(3, 2, r)).ok).toBe(true);
  });
  it('fills a frame, keeping hand-made moves in proportion', () => {
    const r = down();
    const frame = { ...frameForDown(2, 3, r), x: 500, y: -200 };
    expect(frame.h / frame.w).toBeCloseTo(1.5);
    const left = named(r, 'Prima speciesa'); left.y -= 20;
    expect(fillFrameDown(r, frame, { hideLeafCircles: true })).toMatchObject({ ok: true, overlaps: 0, placed: r.nodes.length });
    for (const n of r.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(frame.x);
      expect(n.x).toBeLessThanOrEqual(frame.x + frame.w);
      expect(n.y).toBeGreaterThanOrEqual(frame.y);
      expect(n.y).toBeLessThanOrEqual(frame.y + frame.h);
    }
    expect(left.y).toBeLessThan(named(r, 'Prima speciesb').y);
  });
  it('says so when the frame is too narrow for the names', () => {
    const out = fillFrameDown(down(), { ratioW: 1, ratioH: 5, x: 0, y: 0, w: 200, h: 1000 });
    expect(out.ok).toBe(false);
    expect(out.overlaps).toBeGreaterThan(0);
  });
});

describe('layout files', () => {
  it.each([['radial', radial], ['down', down]] as const)('survive a save and a load (%s)', (layoutStyle, make) => {
    const r = make();
    const leaf = named(r, 'Prima speciesa');
    Object.assign(leaf, { tilt: 0.5, flipped: true, fontScale: 1.4 });
    r.links[3].curve = { c1: { t: 0.3, u: 0.1 }, c2: { t: 0.6, u: -0.2 } };
    const text = layoutJson(r, { layoutStyle, paletteId: palette.id, dataset: { id: 'fictia' } } as never);
    setLadder(BIRD_LADDER);
    const back = importJson(text);
    expect(back.ladder.ranks.map((x) => x.id)).toEqual(['class', 'order', 'family', 'genus', 'species']);
    expect(back.meta.dataset?.id).toBe('fictia');
    expect(back.result.flow).toBe(layoutStyle === 'down' ? 'down' : undefined);
    expect(named(back.result, 'Prima speciesa')).toMatchObject({ tilt: 0.5, flipped: true, fontScale: 1.4, parent: { node: { name: 'Prima' } } });
    expect(back.result.links[3].curve).toEqual(r.links[3].curve);
    expect(layoutJson(back.result, back.meta)).toBe(layoutJson(importJson(text).result, back.meta));
    expect(JSON.parse(layoutJson(back.result, back.meta)).nodes).toEqual(JSON.parse(text).nodes);
  });

  it('drop what they cannot trust', () => {
    const { result, meta } = importJson(JSON.stringify({
      meta: { width: 'wide', gridSize: null, frame: { x: 1 }, paletteId: 7, textInk: 'gold', title: { show: 'yes' }, dataset: { id: 5 } },
      nodes: [
        { id: 'a', rank: 'class', name: 'A', x: 'left', color: 'url(evil)', r: -4 }, { id: 'a', name: 'twin' }, null, 'text', { name: 'no id' },
        { id: 'b', parent: 'a', name: 'B', x: 5, y: 6 }, { id: 'c', parent: 'ghost', name: 'C' }, { id: 'd', parent: 'd', name: 'D' },
      ],
      links: [{ source: 'a', target: 'b', color: 'red;', curve: { c1: { t: 1 } } }, { source: 'a', target: 'ghost' }, 7],
    }));
    expect(result.nodes.map((n) => n.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(result.width).toBe(1600);
    expect(result.nodes[0]).toMatchObject({ x: 800, r: 0 });
    for (const c of [result.nodes[0].color, result.links[0].color]) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
    expect(result.links).toHaveLength(1);
    expect(result.links[0].curve).toBeUndefined();
    expect(result.nodes[3].parent).toBeUndefined();
    expect([meta.frame, meta.paletteId, meta.textInk, meta.title, meta.dataset]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    useFixtureLadder();
  });

  it('are refused when they are something else', () => {
    expect(() => importJson('{"tree":{}}')).toThrow(/not a taxonomy layout/);
    expect(() => importJson('nope')).toThrow();
    useFixtureLadder();
  });
});

describe('reconcile', () => {
  beforeAll(useFixtureLadder);
  const without = (gone: string[]) => speciesNames().filter((n) => !gone.includes(n));

  it('changes nothing when the list already matches', () => {
    const r = radial(), before = layoutJson(r);
    expect(reconcileLayout(r, fixtureTree(), speciesNames(), null, false)).toMatchObject({ added: 0, removed: 0, notFound: [] });
    expect(layoutJson(r)).toBe(before);
  });
  it('removes species and the groups they leave empty', () => {
    const r = radial(), kept = { ...named(r, 'Prima speciesa') };
    expect(reconcileLayout(r, fixtureTree(), without(['Sola speciesa', 'Prima speciesb']), null, false)).toMatchObject({ added: 0, removed: 2 });
    for (const n of ['Sola speciesa', 'Sola', 'Solidae', 'Prima speciesb']) expect(named(r, n)).toBeUndefined();
    expect(named(r, 'Prima speciesa')).toMatchObject({ x: kept.x, y: kept.y, color: kept.color });
    expect(r.links).toHaveLength(r.nodes.length - 1);
  });
  it.each([['radial', radial], ['down', down]])('adds species under their order and genus, and leaves the rest in place (%s)', (_n, make) => {
    const r = make();
    reconcileLayout(r, fixtureTree(), without(['Sola speciesa']), null, false);
    const at = r.nodes.map((n) => [n.id, n.x, n.y]);
    const out = reconcileLayout(r, fixtureTree(), [...speciesNames(), 'Nihil nullum', 'Oneword'], null, false);
    expect(out.added).toBe(1);
    expect(out.notFound).toEqual(expect.arrayContaining(['Nihil nullum']));
    // The missing family (Solidae) is not recreated: the genus goes on the deepest group still there.
    expect(named(r, 'Sola speciesa').parent!).toMatchObject({ node: { name: 'Sola' }, parent: { node: { name: 'Mediales' } } });
    expect(r.nodes.slice(0, at.length).map((n) => [n.id, n.x, n.y])).toEqual(at);
    expect(r.nodes.every((n) => Number.isFinite(n.x + n.y))).toBe(true);
    expect(r.links).toHaveLength(r.nodes.length - 1);
  });
});
