// The dev server's local/ endpoints: what they serve, what they save, and who they refuse.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { localFolder } from '../../local-folder.mjs';

let root, port, server;
const LAYOUT = '{"nodes":[]}';

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'local-folder-'));
  for (const d of ['data', 'reference']) mkdirSync(join(root, d));
  writeFileSync(join(root, 'posters.json'), '{"datasets":[]}');
  writeFileSync(join(root, 'data/a.json'), '{"a":1}');
  writeFileSync(join(root, 'data/list.txt'), 'Prima speciesa\n');
  writeFileSync(join(root, 'reference/private.txt'), 'private');
  const before = process.env.TAXONOMY_LOCAL;
  process.env.TAXONOMY_LOCAL = root;
  let handler;
  localFolder().configureServer({ middlewares: { use: (_path, fn) => { handler = fn; } }, config: { logger: { error() {} } } });
  if (before === undefined) delete process.env.TAXONOMY_LOCAL; else process.env.TAXONOMY_LOCAL = before;
  // Connect strips the mount path before calling the handler.
  server = createServer((req, res) => { req.url = req.url.replace(/^\/local/, '') || '/'; handler(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }); });

const call = (method, path, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, method, path: `/local${path}`, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
    let text = '';
    res.on('data', (c) => { text += c; });
    res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], text }));
  });
  req.on('error', reject);
  req.end(body);
});

describe('reading', () => {
  it('serves the poster list and its data', async () => {
    expect(JSON.parse((await call('GET', '/status')).text)).toEqual({ writable: true });
    expect((await call('GET', '/posters.json')).text).toBe('{"datasets":[]}');
    expect((await call('GET', '/data/a.json')).type).toMatch(/json/);
    expect((await call('GET', '/data/list.txt')).type).toMatch(/text\/plain/);
    expect((await call('GET', '/data/none.json')).status).toBe(404);
  });
  it.each(['/reference/private.txt', '/', '/data/', '/data/..%2fposters.json', '/data/..%5creference%5cprivate.txt', '/data/.hidden',
    '/data/%2e%2e/reference/private.txt', '/layouts/..%2freference/private.json'])('refuses %s', async (path) => {
    const r = await call('GET', path);
    expect(r.status).toBe(404);
    expect(r.text).not.toContain('private');
  });
  it('answers a malformed address', async () => {
    expect((await call('GET', '/%E0%A4%A')).status).toBe(400);
  });
});

describe('saving', () => {
  it('writes a layout, lists it, replaces it and reads it back', async () => {
    expect(JSON.parse((await call('GET', '/layouts/birds/')).text)).toEqual([]);
    const path = `/layouts/birds/${encodeURIComponent('hand tuned (1)')}.json`;
    expect((await call('PUT', path, { body: LAYOUT })).status).toBe(200);
    expect((await call('PUT', path, { body: '{"nodes":[1]}' })).status).toBe(200);
    expect(readFileSync(join(root, 'layouts/birds/hand tuned (1).json'), 'utf8')).toBe('{"nodes":[1]}');
    expect(readdirSync(join(root, 'layouts/birds'))).toHaveLength(1);
    expect(JSON.parse((await call('GET', '/layouts/birds/')).text)).toMatchObject([{ name: 'hand tuned (1)' }]);
    expect((await call('GET', path)).text).toBe('{"nodes":[1]}');
  });
  it('refuses what is not a layout', async () => {
    for (const body of ['{"a":1}', 'nope', '']) expect((await call('PUT', '/layouts/birds/x.json', { body })).status).toBe(400);
  });
  it.each(['/layouts/birds/nul.json', '/layouts/con/x.json', '/layouts/birds/..%2f..%2fposters.json', '/layouts/birds/..%5cx.json', '/layouts/birds/x.txt',
    '/layouts/birds/x%00.json', '/layouts/birds/trailing%20.json', '/posters.json', '/data/a.json'])('will not write %s', async (path) => {
    expect((await call('PUT', path, { body: LAYOUT })).status).toBe(404);
  });
  it('left everything else alone', () => {
    expect(readFileSync(join(root, 'posters.json'), 'utf8')).toBe('{"datasets":[]}');
    expect(readFileSync(join(root, 'data/a.json'), 'utf8')).toBe('{"a":1}');
  });
});

describe('who may ask', () => {
  it.each([
    ['another site', { origin: 'https://evil.example' }],
    ['a cross-site request', { 'sec-fetch-site': 'cross-site' }],
    ['a sandboxed page', { origin: 'null' }],
    ['a rebound host name', { host: 'evil.example' }],
    ['a look-alike host', { host: 'localhost.evil.example' }],
  ])('refuses %s', async (_name, headers) => {
    expect((await call('GET', '/posters.json', { headers })).status).toBe(403);
    expect((await call('PUT', '/layouts/birds/evil.json', { headers, body: LAYOUT })).status).toBe(403);
  });
  it('allows its own page', async () => {
    expect((await call('GET', '/status', { headers: { origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin' } })).status).toBe(200);
  });
});
