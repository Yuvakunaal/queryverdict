#!/usr/bin/env node
// Checks the HTTP assets of a deployed site (P-144, P-145):
//   node scripts/check-host.mjs https://example.com/queryverdict/
//
// It reads the page, its entry script and style files, both engine WebAssembly variants, both
// workers, the pinned JSON and Parquet extensions, the licence, the notices and the favicon, and
// fails when one is missing, is answered with an HTML page instead of the file, has the wrong
// content type, differs from the pinned extension, or (scripts, styles and engine) is sent
// uncompressed.
//
// It does NOT run the application. A passing result does not show that the engine boots or that the
// demo works: run the demo in a browser on the deployed site as well (docs/RELEASE_CHECKLIST.md).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const COMPRESSED = /\b(br|gzip|zstd|deflate)\b/i;
const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];

/** The engine files the entry scripts must name, by what they are. */
export const ENGINE_FILES = [
  { what: 'engine (eh)', name: /duckdb-eh-[A-Za-z0-9_-]+\.wasm/, kind: 'wasm' },
  { what: 'engine (mvp)', name: /duckdb-mvp-[A-Za-z0-9_-]+\.wasm/, kind: 'wasm' },
  { what: 'worker (eh)', name: /duckdb-browser-eh\.worker-[A-Za-z0-9_-]+\.js/, kind: 'js' },
  { what: 'worker (mvp)', name: /duckdb-browser-mvp\.worker-[A-Za-z0-9_-]+\.js/, kind: 'js' },
];

/** The pinned extensions (scripts/extensions.lock.json): path under duckdb-ext/ and SHA-256. */
export const pinnedExtensions = () =>
  /** @type {Record<string, { sha256: string }>} */ (JSON.parse(readFileSync(new URL('./extensions.lock.json', import.meta.url), 'utf8')));

const TYPES = {
  page: /^text\/html\b/i,
  js: /^(text|application)\/(x-)?(javascript|ecmascript)\b/i,
  css: /^text\/css\b/i,
  wasm: /^application\/wasm\b/i,
  // Extensions are read as bytes, so hosts may also call them a plain byte stream.
  extension: /^application\/(wasm|octet-stream)\b/i,
  text: /^text\/plain\b/i,
  svg: /^image\/svg\+xml\b/i,
  png: /^image\/png\b/i,
};

/** @param {Uint8Array} bytes */
const looksHtml = (bytes) => /^\s*(<!doctype html|<html)/i.test(new TextDecoder().decode(bytes.subarray(0, 200)).replace(/^﻿/, ''));

/**
 * @param {string} url
 * @param {typeof fetch} get
 * @param {Record<string, { sha256: string }>} [extensions]
 */
export async function checkHost(url, get = fetch, extensions = pinnedExtensions()) {
  const site = new URL(url.endsWith('/') ? url : `${url}/`);
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const lines = [];

  /**
   * Reads one file and checks what every file must have. Returns its bytes, or null when the
   * response is not the file.
   * @param {URL} at
   * @param {keyof typeof TYPES} kind
   * @param {boolean} [wantsCompression]
   */
  const read = async (at, kind, wantsCompression = false) => {
    let res;
    try {
      res = await get(at, { headers: { 'accept-encoding': 'br, gzip' } });
    } catch (e) {
      problems.push(`${at.pathname} could not be read: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
    if (!res.ok) {
      problems.push(`${res.status} for ${at.pathname}`);
      await res.body?.cancel();
      return null;
    }
    const encoding = res.headers.get('content-encoding') ?? 'none';
    const type = res.headers.get('content-type') ?? 'none';
    const length = res.headers.get('content-length');
    lines.push(`${at.pathname}  type: ${type}  encoding: ${encoding}${length ? `  transferred: ${length} bytes` : ''}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (kind !== 'page' && looksHtml(bytes)) {
      problems.push(`${at.pathname} is an HTML page, not the file (a fallback page for a missing file)`);
      return null;
    }
    if (!TYPES[kind].test(type)) problems.push(`${at.pathname} has content type ${type}`);
    if ((kind === 'wasm' || kind === 'extension') && !WASM_MAGIC.every((b, i) => bytes[i] === b)) problems.push(`${at.pathname} is not a WebAssembly file`);
    if (wantsCompression && !COMPRESSED.test(encoding)) problems.push(`${at.pathname} is sent uncompressed`);
    return bytes;
  };

  const page = await read(site, 'page');
  if (!page) return { problems, lines };
  const html = new TextDecoder().decode(page);
  const refs = [...html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => new URL(/** @type {string} */ (m[1]), site));
  if (!refs.some((r) => r.pathname.endsWith('.js'))) problems.push('the page names no script: is this a QueryVerdict build?');

  let scripts = '';
  for (const ref of refs) {
    const kind = ref.pathname.endsWith('.css') ? 'css' : 'js';
    const bytes = await read(ref, kind, true);
    if (bytes && kind === 'js') scripts += new TextDecoder().decode(bytes);
  }

  if (scripts) {
    for (const file of ENGINE_FILES) {
      const found = new RegExp(`["'\`]([^"'\`]*${file.name.source})["'\`]`).exec(scripts)?.[1];
      if (!found) problems.push(`the ${file.what} file is not named by the scripts`);
      else await read(new URL(found, site), /** @type {'wasm' | 'js'} */ (file.kind), file.kind === 'wasm');
    }
  }

  for (const [path, { sha256 }] of Object.entries(extensions)) {
    const at = new URL(`duckdb-ext/${path}`, site);
    const bytes = await read(at, 'extension');
    if (bytes && createHash('sha256').update(bytes).digest('hex') !== sha256) problems.push(`${at.pathname} differs from the pinned extension`);
  }
  for (const name of ['LICENSE.txt', 'THIRD_PARTY_NOTICES.txt']) await read(new URL(name, site), 'text');

  const icon = /<link\b[^>]*?\srel="icon"[^>]*?\shref="([^"]+)"/.exec(html)?.[1];
  if (!icon) problems.push('the page names no favicon');
  else await read(new URL(icon, site), 'svg');
  // The social card has an absolute address (the configured public one), when one was configured.
  const card = /<meta\b[^>]*?\sproperty="og:image"[^>]*?\scontent="([^"]+)"/.exec(html)?.[1];
  if (card) {
    const at = new URL(card, site);
    if (at.origin !== site.origin) lines.push(`social card is configured for another address and was not read: ${at.href}`);
    else await read(at, 'png');
  }
  return { problems, lines };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.argv[2];
  if (!url) {
    console.error('usage: node scripts/check-host.mjs <site address>');
    process.exit(2);
  }
  const { problems, lines } = await checkHost(url);
  for (const l of lines) console.log(l);
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  console.log(problems.length ? 'check-host: FAILED' : 'check-host: OK (HTTP assets only; run the demo in a browser too)');
  process.exit(problems.length ? 1 : 0);
}
