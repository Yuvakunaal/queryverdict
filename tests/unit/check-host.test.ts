// The deployment preflight against a healthy host and broken ones (P-145).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { checkHost, pinnedExtensions } from '../../scripts/check-host.mjs';

const SITE = 'https://host.invalid/queryverdict/';
const BASE = '/queryverdict/';
const wasm = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0]);
const sha = createHash('sha256').update(wasm).digest('hex');
const EXTENSIONS = Object.fromEntries(Object.keys(pinnedExtensions()).map((k) => [k, { sha256: sha }]));
const HTML = '<!doctype html><html><head><link rel="icon" type="image/svg+xml" href="/queryverdict/favicon.svg"><meta property="og:image" content="https://host.invalid/queryverdict/social-card.png"><link rel="stylesheet" href="/queryverdict/assets/index-a.css"></head><body><script type="module" src="/queryverdict/assets/index-a.js"></script></body></html>';
const ENGINE = ['duckdb-eh-aa.wasm', 'duckdb-mvp-bb.wasm', 'duckdb-browser-eh.worker-cc.js', 'duckdb-browser-mvp.worker-dd.js'];

interface File { readonly body: string | Uint8Array; readonly type: string; readonly encoding?: string }

function healthy(): Map<string, File> {
  const js: File = { body: 'self.onmessage=1', type: 'text/javascript', encoding: 'br' };
  const files = new Map<string, File>([
    [BASE, { body: HTML, type: 'text/html; charset=utf-8' }],
    [`${BASE}assets/index-a.css`, { body: 'a{}', type: 'text/css', encoding: 'br' }],
    [`${BASE}assets/index-a.js`, { ...js, body: ENGINE.map((n) => `"${BASE}assets/${n}"`).join(';') }],
    [`${BASE}LICENSE.txt`, { body: 'MIT License', type: 'text/plain' }],
    [`${BASE}THIRD_PARTY_NOTICES.txt`, { body: '# Third-party notices', type: 'text/plain' }],
    [`${BASE}favicon.svg`, { body: '<svg xmlns="http://www.w3.org/2000/svg"/>', type: 'image/svg+xml' }],
    [`${BASE}social-card.png`, { body: 'png', type: 'image/png' }],
  ]);
  for (const n of ENGINE) files.set(`${BASE}assets/${n}`, n.endsWith('.wasm') ? { body: wasm, type: 'application/wasm', encoding: 'gzip' } : js);
  for (const k of Object.keys(EXTENSIONS)) files.set(`${BASE}duckdb-ext/${k}`, { body: wasm, type: 'application/wasm' });
  return files;
}

/** `fallback`: the host answers a missing file with its index page and status 200. */
function run(files: Map<string, File>, fallback = false) {
  const get = (async (at: URL) => {
    const f = files.get(at.pathname) ?? (fallback ? files.get(BASE) : undefined);
    if (!f) return new Response('not found', { status: 404 });
    return new Response(f.body as BodyInit, { headers: { 'content-type': f.type, ...(f.encoding ? { 'content-encoding': f.encoding } : {}) } });
  }) as unknown as typeof fetch;
  return checkHost(SITE, get, EXTENSIONS);
}

describe('check-host', () => {
  it('pins the JSON and Parquet extensions for both engine variants', () => {
    expect(Object.keys(EXTENSIONS)).toHaveLength(4);
  });

  it('passes a healthy host, reading every file', async () => {
    const files = healthy();
    const r = await run(files);
    expect(r.problems).toEqual([]);
    expect(r.lines).toHaveLength(files.size);
  });

  const paths = [...healthy().keys()].filter((p) => p !== BASE);
  it.each(paths)('fails when %s is missing, as a 404 and as an HTML fallback', async (path) => {
    const files = healthy();
    files.delete(path);
    expect((await run(files)).problems.join('\n')).toContain(`404 for ${path}`);
    expect((await run(files, true)).problems.join('\n')).toContain(`${path} is an HTML page`);
  });

  it.each([
    ['assets/duckdb-eh-aa.wasm', { encoding: undefined }, 'is sent uncompressed'],
    ['assets/duckdb-mvp-bb.wasm', { type: 'application/octet-stream' }, 'has content type application/octet-stream'],
    ['assets/duckdb-browser-mvp.worker-dd.js', { type: 'text/plain' }, 'has content type text/plain'],
    ['assets/index-a.css', { encoding: undefined }, 'is sent uncompressed'],
    ['duckdb-ext/v1.5.4/wasm_eh/json.duckdb_extension.wasm', { body: new Uint8Array([...wasm, 9]) }, 'differs from the pinned extension'],
    ['assets/duckdb-eh-aa.wasm', { body: 'oops' }, 'is not a WebAssembly file'],
  ])('fails a wrong %s', async (path, change, message) => {
    const files = healthy();
    files.set(`${BASE}${path}`, { ...files.get(`${BASE}${path}`)!, ...(change as Partial<File>) });
    expect((await run(files)).problems.join('\n')).toContain(`${BASE}${path} ${message}`);
  });

  it('fails a page that names no engine or favicon, and reports a card configured for elsewhere', async () => {
    const files = healthy();
    files.set(BASE, { body: '<!doctype html><script src="/queryverdict/assets/index-a.js"></script><meta property="og:image" content="https://other.invalid/card.png">', type: 'text/html' });
    files.set(`${BASE}assets/index-a.js`, { body: '1', type: 'text/javascript', encoding: 'br' });
    const r = await run(files);
    expect(r.problems).toContain('the page names no favicon');
    expect(r.problems.filter((p) => p.includes('is not named by the scripts'))).toHaveLength(4);
    expect(r.lines.join('\n')).toContain('was not read: https://other.invalid/card.png');
  });
});
