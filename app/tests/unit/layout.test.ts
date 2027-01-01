import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickNested } from '../../src/layout/drawn';
import { fillFrameDown, frameForDown, layoutDown } from '../../src/layout/down';
import { applyColoring, DEFAULT_CONFIG, layout } from '../../src/layout/radial';
import { spaceOut } from '../../src/layout/spread';
import { singlesInMiddle } from '../../src/layout/tree';
import { reconcileLayout } from '../../src/layout/reconcile';
import { importJson, layoutJson } from '../../src/render/export';
import { spreadApart } from '../../src/render/svg';
import { PALETTES } from '../../src/render/palette';
import { BIRD_LADDER, setLadder } from '../../src/taxonomy/ranks';
import { parseDataset } from '../../src/taxonomy/dataset';
import { collapseSingleChildChains, foldMonotypicGenera, resolveSpecies } from '../../src/taxonomy/resolver';
import type { LayoutNode, LayoutResult, TaxonNode } from '../../src/types';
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
  it.each([['hub and spoke', layout, (n: LayoutNode) => n.angle], ['top-down', layoutDown, (n: LayoutNode) => n.x]])('follows it for deeper groups too (%s)', (_n, make, along) => {
    const r = make(fixtureTree(), palette, DEFAULT_CONFIG, { ringOrder: ['Parvidae', 'Solidae', 'Pusilla'] });
    for (const names of [['Parvidae', 'Solidae', 'Medidae'], ['Pusilla', 'Parva'], ['Prima', 'Secunda', 'Tertia']]) {
      const at = names.map((n) => along(named(r, n)));
      expect(at).toEqual([...at].sort((a, b) => a - b));
    }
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

describe('branches the Drawn fill nests', () => {
  it('are small, hang off a much broader node and leave most of it on the edge', () => {
    const r = radial();
    const picked = pickNested(r.nodes, 1, 10, 2.5);
    expect(picked.length).toBeGreaterThan(0);
    for (const n of picked) {
      expect(n.node.children?.length).toBeGreaterThan(0);
      const under = (top: LayoutNode) => leavesOf(r).filter((l) => { let p: LayoutNode | undefined = l; while (p && p !== top) p = p.parent; return !!p; }).length;
      expect(under(n)).toBeLessThanOrEqual(10);
      expect(under(n.parent!)).toBeGreaterThanOrEqual(2.5 * under(n));
      expect(picked).not.toContain(n.parent);
    }
    expect(pickNested(r.nodes, 0, 10, 2.5)).toEqual([]);
  });
});

describe('spokes that face their targets', () => {
  const near = (got: number[], want: number[]) => got.forEach((a, i) => expect(Math.abs(Math.sin((a - want[i]) / 2))).toBeCloseTo(0, 9));
  it('leave alone when they have room, and spread about their middle when not', () => {
    near(spreadApart([0, 1, 2], 0.5), [0, 1, 2]);
    near(spreadApart([0, 1, 1.1, 3], 0.5), [0, 0.8, 1.3, 3]);
    near(spreadApart([2], 0.5), [2]);
    expect(spreadApart([], 0.5)).toEqual([]);
  });
  it('keep their distance across the join of the circle', () => {
    near(spreadApart([-3.1, 0, 3.1], 0.5), [-Math.PI + 0.25, 0, Math.PI - 0.25]);
  });
});

describe('layout files', () => {
  it.each([['radial', radial], ['down', down]] as const)('survive a save and a load (%s)', (layoutStyle, make) => {
    const r = make();
    const leaf = named(r, 'Prima speciesa');
    Object.assign(leaf, { tilt: 0.5, flipped: true, fontScale: 1.4 });
    r.nodes.find((n) => !n.parent)!.spokes = 'facing';
    r.links[3].curve = { c1: { t: 0.3, u: 0.1 }, c2: { t: 0.6, u: -0.2 } };
    const text = layoutJson(r, { layoutStyle, paletteId: palette.id, dataset: { id: 'fictia' } } as never);
    setLadder(BIRD_LADDER);
    const back = importJson(text);
    expect(back.ladder.ranks.map((x) => x.id)).toEqual(['class', 'order', 'family', 'genus', 'species']);
    expect(back.meta.dataset?.id).toBe('fictia');
    expect(back.result.flow).toBe(layoutStyle === 'down' ? 'down' : undefined);
    expect(named(back.result, 'Prima speciesa')).toMatchObject({ tilt: 0.5, flipped: true, fontScale: 1.4, parent: { node: { name: 'Prima' } } });
    expect(back.result.nodes.find((n) => !n.parent)!.spokes).toBe('facing');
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

describe('colours of a loaded save', () => {
  beforeAll(useFixtureLadder);
  const hues = (r: LayoutResult) => Object.fromEntries(r.nodes.filter((n) => n.depth).map((n) => [n.id, n.hue]));
  const load = (r: LayoutResult) => importJson(layoutJson(r, { paletteId: palette.id })).result;

  it.each([[{}], [{ familyColors: true, contrastOrders: true }], [{ cmykSafe: true }]])('are the ones it was drawn in (%o)', (opts) => {
    const r = radial();
    applyColoring(r, palette, opts);
    expect(hues(load(r))).toEqual(hues(r));
  });
  it('win over a palette that has changed since', () => {
    const old = { ...palette, hues: [...palette.hues].reverse() };
    const r = radial();
    applyColoring(r, old, { familyColors: true });
    const back = load(r), want = hues(r);
    for (const n of back.nodes.filter((x) => x.rank === 'order')) expect(n.hue).toBe(want[n.id]);
    // The rest follow their order, to within the rounding of a hex colour.
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    for (const n of back.nodes.filter((x) => x.depth)) rgb(n.hue).forEach((v, i) => expect(Math.abs(v - rgb(want[n.id])[i])).toBeLessThan(12));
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
  it.each([['radial', radial], ['down', down]])('adds species under their own groups, and leaves the rest in place (%s)', (_n, make) => {
    const r = make();
    reconcileLayout(r, fixtureTree(), without(['Sola speciesa']), null, false);
    const at = r.nodes.map((n) => [n.id, n.x, n.y]);
    const out = reconcileLayout(r, fixtureTree(), [...speciesNames(), 'Nihil nullum', 'Oneword'], null, false);
    expect(out.added).toBe(1);
    expect(out.notFound).toEqual(expect.arrayContaining(['Nihil nullum']));
    // The missing family comes back, and as in a fresh render its only genus is not drawn.
    expect(named(r, 'Sola speciesa').parent!).toMatchObject({ rank: 'family', node: { name: 'Solidae', common: 'Sol family' }, parent: { node: { name: 'Mediales' } } });
    expect(r.nodes.slice(0, at.length).map((n) => [n.id, n.x, n.y])).toEqual(at);
    expect(r.nodes.every((n) => Number.isFinite(n.x + n.y))).toBe(true);
    expect(r.links).toHaveLength(r.nodes.length - 1);
  });

  /** Each node's groups, top down, for comparing trees. */
  const shape = (r: LayoutResult) => r.nodes.map((n) => {
    const path: string[] = [];
    for (let c: LayoutNode | undefined = n; c; c = c.parent) path.unshift(`${c.rank} ${c.node.name}`);
    return path.join(' > ');
  }).sort();
  const fresh = (names: string[], fold: boolean) => {
    const { tree } = resolveSpecies(fixtureTree(), names);
    return layout(collapseSingleChildChains(fold ? foldMonotypicGenera(tree!) : tree!), palette, DEFAULT_CONFIG, {});
  };
  it.each([[true], [false]])('adding whole families and orders gives the groups a fresh render has (fold %s)', (fold) => {
    for (const gone of [/^(Prima|Secunda|Tertia) /, /^Sola /, /^(Parva|Pusilla) /, /^(Ultima|Finis|Coda|Extrema) /, /^(Quarta|Quinta) /]) {
      const r = fresh(speciesNames().filter((n) => !gone.test(n)), fold);
      // A family left alone in its order keeps its place, so only orders with other families compare.
      reconcileLayout(r, fixtureTree(), speciesNames(), null, fold);
      expect(new Set(r.nodes.map((n) => n.id)).size).toBe(r.nodes.length);
      expect(r.links).toHaveLength(r.nodes.length - 1);
      for (const line of shape(r).filter((l) => gone.test(l.split(' > ').pop()!.replace(/^\w+ /, '')))) expect(shape(fresh(speciesNames(), fold))).toContain(line);
    }
  });
  it('leaves collapsed groups collapsed', () => {
    const some = speciesNames().filter((n) => !/^(Sola|Parva|Pusilla) /.test(n));
    const r = fresh(some.filter((n) => n !== 'Media speciesb'), false);
    reconcileLayout(r, fixtureTree(), some, null, false);
    expect(named(r, 'Media speciesb').parent!.node.name).toBe('Mediales');
    expect(named(r, 'Medidae')).toBeUndefined();
  });
});

describe('hub-and-spoke label spacing', () => {
  it('spaces heights out evenly, moving them as little as it can', () => {
    expect(spaceOut([0, 50, 100], 10, 0, 200)).toEqual([0, 50, 100]);
    expect(spaceOut([50, 50, 50], 10, 0, 200)).toEqual([40, 50, 60]);
    expect(spaceOut([195, 200], 10, 0, 200)).toEqual([190, 200]);
  });
  it('puts species with no group of their own in the middle of the fan', () => {
    const t = (name: string, count: number): TaxonNode => ({ name, rank: 'genus', count, ...(count > 1 ? { children: [{ name: `${name} a`, rank: 'species', count: 1 }] } : {}) });
    expect(singlesInMiddle([t('A', 4), t('B', 3), t('C', 1), t('D', 1)]).map((n) => n.name)).toEqual(['A', 'C', 'D', 'B']);
  });
  it('leaves no two leaf names on top of each other', () => {
    const r = layout(fixtureTree(), palette, DEFAULT_CONFIG);
    for (const side of ['left', 'right']) {
      const ys = leavesOf(r).filter((n) => n.labelSide === side).map((n) => n.y).sort((a, b) => a - b);
      for (let i = 1; i < ys.length; i++) expect(ys[i] - ys[i - 1]).toBeGreaterThan(13.9);
    }
  });
});
