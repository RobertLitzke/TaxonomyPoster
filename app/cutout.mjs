// Vite plugin: hands an image to BackgroundRemover, when that separate app is running on this
// computer, and returns the cutout. The page cannot ask it directly, because
// BackgroundRemover only answers its own pages.
//
//   POST cutout   an image file in, a PNG with a transparent background out
//
// 503 means BackgroundRemover is not running, and the page then falls back to removing a
// plain background itself. Its address is http://127.0.0.1:5211, or BACKGROUND_REMOVER_URL
// if that is set.

import { allowed, readBytes, send } from './local-folder.mjs';

const MAX_BYTES = 64 * 1024 * 1024;

/** One request to BackgroundRemover, with its own explanation when it refuses. */
async function post(base, path, fields) {
  const body = new FormData();
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  const res = await fetch(`${base}${path}`, { method: 'POST', body });
  if (res.ok) return res;
  const detail = await res.json().then((j) => j.detail, () => null);
  throw Object.assign(new Error(typeof detail === 'string' ? detail : `BackgroundRemover answered ${res.status}`), { status: 502 });
}

/** Whether the address is answered by BackgroundRemover, and not by some other app. */
async function running(base) {
  try {
    const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(2000) });
    return res.ok && Array.isArray((await res.json()).models);
  } catch { return false; }
}

async function handle(base, req, res) {
  if (!allowed(req)) return send(res, 403, { error: 'Cutouts are only available from this computer.' });
  if (req.method !== 'POST') return send(res, 405, { error: 'POST an image.' });
  const image = await readBytes(req, MAX_BYTES, 'That image is too large to cut out.');
  if (!await running(base)) return send(res, 503, { error: 'BackgroundRemover is not running.' });
  const { imageId } = await (await post(base, '/api/upload', { file: new Blob([image]) })).json();
  const cut = await post(base, '/api/remove', { imageId, alpha_matting: 'true' });
  return send(res, 200, Buffer.from(await cut.arrayBuffer()), 'image/png');
}

export function cutout() {
  const base = (process.env.BACKGROUND_REMOVER_URL || 'http://127.0.0.1:5211').replace(/\/+$/, '');
  const mount = (server) => {
    server.middlewares.use('/cutout', (req, res) => {
      handle(base, req, res).catch((e) => send(res, e.status ?? 500, { error: e.message }));
    });
  };
  return { name: 'taxonomy-cutout', configureServer: mount, configurePreviewServer: mount };
}
