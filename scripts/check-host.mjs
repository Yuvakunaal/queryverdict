#!/usr/bin/env node
// Checks a deployed site (P-144):  node scripts/check-host.mjs https://example.com/queryverdict/
//
// Reads the page, its script and style files and the engine's WebAssembly, and fails when one is
// missing (the usual sign of a build made for another base path) or when the host sends the engine
// or the scripts uncompressed (a first visit then downloads several times as much).
import { fileURLToPath } from 'node:url';

const COMPRESSED = /\b(br|gzip|zstd|deflate)\b/i;

/**
 * @param {string} url
 * @param {typeof fetch} get
 */
export async function checkHost(url, get = fetch) {
  const site = new URL(url.endsWith('/') ? url : `${url}/`);
  /** @type {string[]} */
  const problems = [];
  /** @type {string[]} */
  const lines = [];
  /** @param {URL} at @param {boolean} wantsCompression */
  const read = async (at, wantsCompression) => {
    const res = await get(at, { headers: { 'accept-encoding': 'br, gzip' } });
    if (!res.ok) {
      problems.push(`${res.status} for ${at.pathname}`);
      await res.body?.cancel();
      return null;
    }
    const encoding = res.headers.get('content-encoding') ?? 'none';
    const length = res.headers.get('content-length');
    lines.push(`${at.pathname}  encoding: ${encoding}${length ? `  transferred: ${length} bytes` : ''}`);
    if (wantsCompression && !COMPRESSED.test(encoding)) problems.push(`${at.pathname} is sent uncompressed`);
    return res;
  };

  const page = await read(site, false);
  if (!page) return { problems, lines };
  const html = await page.text();
  const refs = [...html.matchAll(/<(?:script|link)\b[^>]*?\s(?:src|href)="([^"]+\.(?:js|css))"/g)].map((m) => new URL(/** @type {string} */ (m[1]), site));
  if (!refs.length) problems.push('the page names no script: is this a QueryVerdict build?');
  /** @type {URL | null} */
  let engine = null;
  for (const ref of refs) {
    const res = await read(ref, true);
    if (!res) continue;
    const found = /["'`]([^"'`]*duckdb-eh-[A-Za-z0-9_-]+\.wasm)["'`]/.exec(await res.text());
    if (found?.[1]) engine = new URL(found[1], site);
  }
  if (!engine) {
    if (refs.length) problems.push('the engine file was not found in the scripts');
    return { problems, lines };
  }
  const wasm = await read(engine, true);
  if (wasm) {
    const type = wasm.headers.get('content-type') ?? 'none';
    if (!type.startsWith('application/wasm')) problems.push(`${engine.pathname} has content type ${type}, not application/wasm`);
    await wasm.body?.cancel();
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
  console.log(problems.length ? 'check-host: FAILED' : 'check-host: OK');
  process.exit(problems.length ? 1 : 0);
}
