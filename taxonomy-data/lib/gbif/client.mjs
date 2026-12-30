// Minimal GBIF API client: disk-cached, rate-limited, retried. Zero dependencies.
//
// Every response is cached under raw/gbif/, so a rebuild is fully offline and
// the cached JSON stays readable for inspection. This is what keeps the "fetch
// once, build offline" property the AOS path has.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fromPkg } from '../paths.mjs';

/** TAXONOMY_CACHE moves the cache; the tests use it to stay out of the real one. */
const CACHE_DIR = process.env.TAXONOMY_CACHE ? resolve(process.env.TAXONOMY_CACHE) : fromPkg('raw', 'gbif');
const API = 'https://api.gbif.org/v1';
const USER_AGENT = 'taxonomy-data/0.1 (+https://github.com/RobertLitzke/TaxonomyPoster)';
/** Minimum spacing between request starts, across all concurrent callers. */
const MIN_GAP_MS = 100;
const BACKOFF_MS = [1000, 3000, 9000];

let opts = { refresh: false, offline: false };
let nextSlotAt = 0;
let hits = 0;
let misses = 0;
let oldest = null; // Date of the oldest response this run used

export function configure(next = {}) {
  opts = { ...opts, ...next };
}

/** Cache hits, live fetches, and the date of the oldest response used. */
export function cacheStats() {
  return { hits, misses, oldest };
}

/**
 * The UTC date (YYYY-MM-DD) of the oldest response this run used: the date the
 * data was retrieved from GBIF. Rebuilding from the cache reproduces it.
 */
export function retrievedDate() {
  return (oldest ?? new Date()).toISOString().slice(0, 10);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Reserve the next request slot. Synchronous reservation, so concurrent callers never share one. */
async function takeSlot() {
  const now = Date.now();
  const at = Math.max(now, nextSlotAt);
  nextSlotAt = at + MIN_GAP_MS;
  if (at > now) await sleep(at - now);
}

function buildUrl(path, params) {
  const url = new URL(API + path);
  for (const k of Object.keys(params).sort()) {
    const v = params[k];
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) for (const one of v) url.searchParams.append(k, String(one));
    else url.searchParams.set(k, String(v));
  }
  return url.toString();
}

/**
 * Cache filename: a readable slug of the endpoint and params, then a hash of the
 * full URL. The slug is lossy and capped for the Windows path limit; the hash
 * keeps two different queries from ever sharing a file.
 */
function cacheFile(url, path, params) {
  const slug = (s) => String(s).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-|-$/g, '');
  const query = Object.keys(params).sort()
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .map((k) => `${slug(k)}-${slug(params[k])}`)
    .join('_');
  const endpoint = slug(path.replace(/^\//, ''));
  const name = (query ? `${endpoint}__${query}` : endpoint).slice(0, 150);
  const hash = createHash('sha1').update(url).digest('hex').slice(0, 10);
  return join(CACHE_DIR, `${name}~${hash}.json`);
}

function noteAge(date) {
  if (!oldest || date < oldest) oldest = date;
}

/** Read a cached response; a missing or unreadable (e.g. truncated) file is a miss. */
function readCache(file) {
  if (!existsSync(file)) return undefined;
  try {
    const json = JSON.parse(readFileSync(file, 'utf8'));
    noteAge(statSync(file).mtime);
    return json;
  } catch {
    return undefined;
  }
}

/** Write via a temp file and rename, so an interrupted run never leaves half a file. */
function writeCache(file, json) {
  mkdirSync(CACHE_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(json));
  renameSync(tmp, file);
}

/** GET a GBIF endpoint, returning parsed JSON. Cached on disk. */
export async function gbifGet(path, params = {}) {
  const url = buildUrl(path, params);
  const file = cacheFile(url, path, params);
  if (!opts.refresh) {
    const cached = readCache(file);
    if (cached !== undefined) { hits++; return cached; }
  }
  if (opts.offline) {
    throw new Error(`--offline: no cached response for ${url}\n  (expected ${file})`);
  }

  let lastErr = null;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    await takeSlot();
    const last = attempt === BACKOFF_MS.length;

    let res;
    let body;
    try {
      res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } });
      body = await res.text();
    } catch (err) {
      lastErr = err;
      if (last) break;
      await sleep(BACKOFF_MS[attempt]);
      continue;
    }

    if (res.ok) {
      let json;
      try {
        json = JSON.parse(body);
      } catch {
        // A 200 with a body that is not JSON (a proxy page, a cut-off stream): retry.
        lastErr = new Error(`GBIF returned unparseable JSON for ${url}`);
        if (last) break;
        await sleep(BACKOFF_MS[attempt]);
        continue;
      }
      writeCache(file, json);
      misses++;
      noteAge(new Date());
      return json;
    }

    const retryable = res.status === 429 || res.status >= 500;
    lastErr = new Error(`GBIF ${res.status} ${res.statusText} for ${url}`);
    if (!retryable || last) break;
    const retryAfter = Number(res.headers.get('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : BACKOFF_MS[attempt]);
  }
  throw lastErr ?? new Error(`GBIF request failed: ${url}`);
}

/**
 * Page through a GBIF search endpoint until endOfRecords, collecting results.
 * Paging is sequential by construction (offset depends on the previous page).
 */
export async function gbifPage(path, params = {}, { limit = 1000, onPage } = {}) {
  const out = [];
  let offset = 0;
  for (;;) {
    const page = await gbifGet(path, { ...params, limit, offset });
    const results = page.results ?? [];
    out.push(...results);
    if (onPage) onPage(out.length, page.count);
    if (page.endOfRecords || results.length === 0) break;
    offset += limit;
    if (offset > 100000) {
      throw new Error(`GBIF paging exceeded the 100k offset cap for ${path} — narrow the query`);
    }
  }
  return out;
}
