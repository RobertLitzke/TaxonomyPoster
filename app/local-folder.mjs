// Vite plugin: lets the app read its posters from the repo's local/ folder and save
// layouts back to it, under `npm run dev` and `npm run preview`.
//
//   GET  local/status                       {"writable": true}
//   GET  local/posters.json                 the poster list
//   GET  local/data/<file>                  a taxonomy file or species list
//   GET  local/layouts/<poster>/            [{name, modified}], newest first
//   GET  local/layouts/<poster>/<name>.json a saved layout
//   PUT  local/layouts/<poster>/<name>.json save one
//
// Nothing else in local/ is served. A statically hosted build has no such server:
// there the app reads local/ as plain files if they were copied beside it, and falls
// back to downloads for saving.
//
// The folder is <repo>/local, or TAXONOMY_LOCAL if that is set.

import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const MAX_BYTES = 64 * 1024 * 1024;

const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9 ._()-]*[A-Za-z0-9()_-])?$/;
/** Device names Windows will not treat as files, whatever their extension. */
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
const safe = (s) => s.length <= 100 && SEGMENT.test(s) && !RESERVED.test(s);

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.localhost)(:\d+)?$/i;

/** Only this machine, and only pages this server sent: another site open in the
 *  same browser must not be able to read or write the folder. */
export function allowed(req) {
  const host = req.headers.host ?? '';
  if (!LOOPBACK.test(host)) return false;
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== host) return false; } catch { return false; } }
  const site = req.headers['sec-fetch-site'];
  return !site || site === 'same-origin' || site === 'none';
}

export function send(res, status, body, type = 'application/json; charset=utf-8') {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', 'no-store');
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

export async function readBytes(req, max, tooLarge) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw Object.assign(new Error(tooLarge), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function sendFile(res, path) {
  const type = path.endsWith('.json') ? undefined : 'text/plain; charset=utf-8';
  send(res, 200, await readFile(path), type);
}

async function listLayouts(dir) {
  let names;
  try { names = await readdir(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const rows = await Promise.all(names.filter((n) => n.endsWith('.json') && safe(n.slice(0, -5)))
    .map(async (n) => ({ name: n.slice(0, -5), modified: (await stat(join(dir, n))).mtime.toISOString() })));
  return rows.sort((a, b) => b.modified.localeCompare(a.modified));
}

async function handle(root, req, res) {
  if (!allowed(req)) return send(res, 403, { error: 'local/ is only available from this computer.' });
  const parts = decodeURIComponent(new URL(req.url, 'http://x').pathname).split('/').filter(Boolean);
  const [kind, a, b] = parts;
  const get = req.method === 'GET';

  if (get && kind === 'status' && parts.length === 1) return send(res, 200, { writable: true });
  if (get && kind === 'posters.json' && parts.length === 1) return sendFile(res, join(root, kind));
  if (get && kind === 'data' && parts.length === 2 && safe(a)) return sendFile(res, join(root, kind, a));

  if (kind === 'layouts' && a && safe(a)) {
    const dir = join(root, kind, a);
    if (get && parts.length === 2) return send(res, 200, await listLayouts(dir));
    if (parts.length === 3 && b.endsWith('.json') && safe(b.slice(0, -5))) {
      const path = join(dir, b);
      if (get) return sendFile(res, path);
      if (req.method === 'PUT') {
        const text = (await readBytes(req, MAX_BYTES, 'That layout is too large to save.')).toString('utf8');
        try { if (!Array.isArray(JSON.parse(text).nodes)) throw new Error(); } catch {
          return send(res, 400, { error: 'That is not a layout.' });
        }
        await mkdir(dir, { recursive: true });
        // Written beside the target and renamed, so a failed save never leaves half a file.
        const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
        try { await writeFile(tmp, text); await rename(tmp, path); } catch (e) { await unlink(tmp).catch(() => {}); throw e; }
        return send(res, 200, { saved: b.slice(0, -5) });
      }
    }
  }
  return send(res, 404, { error: 'Not found' });
}

export function localFolder() {
  const root = process.env.TAXONOMY_LOCAL ? resolve(process.env.TAXONOMY_LOCAL) : resolve(here, '..', 'local');
  const mount = (server) => {
    server.middlewares.use('/local', (req, res) => {
      handle(root, req, res).catch((e) => {
        if (e.code === 'ENOENT') return send(res, 404, { error: 'Not found' });
        if (e instanceof URIError) return send(res, 400, { error: 'Bad address' });
        if (!e.status) server.config.logger.error(`local/: ${e.message}`);
        return send(res, e.status ?? 500, { error: e.message });
      });
    });
  };
  return { name: 'taxonomy-local-folder', configureServer: mount, configurePreviewServer: mount };
}
