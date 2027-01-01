// The dev server's /cutout: what it passes to BackgroundRemover, and what it says when it can't.
import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { cutout } from '../../cutout.mjs';

const servers = [];
const listen = async (handler) => {
  const s = createServer(handler);
  servers.push(s);
  await new Promise((done) => s.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${s.address().port}`;
};
/** The plugin, mounted as Vite would, pointed at `remover`. */
const mounted = (remover) => {
  const before = process.env.BACKGROUND_REMOVER_URL;
  process.env.BACKGROUND_REMOVER_URL = remover;
  let handler;
  cutout().configureServer({ middlewares: { use: (_, h) => { handler = h; } } });
  if (before === undefined) delete process.env.BACKGROUND_REMOVER_URL; else process.env.BACKGROUND_REMOVER_URL = before;
  return listen((req, res) => handler(req, res));
};

let app, seen, refuse;
beforeAll(async () => {
  app = await mounted(await listen((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c)).on('end', () => {
      seen.push([req.url, Buffer.concat(chunks).toString('latin1')]);
      if (req.url === '/api/health') return res.end('{"ok":true,"models":["m"]}');
      if (refuse) { res.statusCode = 400; return res.end('{"detail":"not a readable image"}'); }
      if (req.url === '/api/upload') return res.end('{"imageId":"abc"}');
      return res.end('PNG');
    });
  }));
});
afterAll(() => servers.forEach((s) => s.close()));

const ask = (url, init = {}) => fetch(url, { method: 'POST', body: 'JPEG-BYTES', ...init });

it('uploads the image, asks for the cutout and returns it', async () => {
  seen = []; refuse = false;
  const res = await ask(app);
  expect([res.status, res.headers.get('content-type'), await res.text()]).toEqual([200, 'image/png', 'PNG']);
  expect(seen.map(([url]) => url)).toEqual(['/api/health', '/api/upload', '/api/remove']);
  expect(seen[1][1]).toContain('JPEG-BYTES');
  expect(seen[2][1]).toContain('abc');
});

it('passes on why BackgroundRemover refused', async () => {
  seen = []; refuse = true;
  const res = await ask(app);
  expect([res.status, await res.json()]).toEqual([502, { error: 'not a readable image' }]);
});

it('says 503 when nothing is there, or something else is', async () => {
  expect((await ask(await mounted('http://127.0.0.1:9'))).status).toBe(503);
  const other = await listen((_, res) => res.end('<html>'));
  expect((await ask(await mounted(other))).status).toBe(503);
});

it('refuses other sites and other methods', async () => {
  seen = [];
  expect((await ask(app, { headers: { Origin: 'https://example.com' } })).status).toBe(403);
  expect((await fetch(app)).status).toBe(405);
  expect(seen).toEqual([]);
});
