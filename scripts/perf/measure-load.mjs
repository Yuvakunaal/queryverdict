// Load measurements for the production build (AGENTS.md §7: a performance statement must cite a
// reproducible benchmark). It serves dist/ itself, counting what it sends, so requests made by the
// engine's worker are included, and can model a slower link with a shared bandwidth limit and a
// fixed delay before each response. Every trial uses a new browser context (cold cache).
//
//   npm run build && node scripts/perf/measure-load.mjs [--trials 5] [--mbps 20] [--latency 40]
//
// --mbps 0 (the default) means no limit: the times are then browser work only, on loopback.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { gzipSync } from 'node:zlib';
import { cpus, release, totalmem } from 'node:os';
import { execSync } from 'node:child_process';
import { chromium } from '@playwright/test';

/** @typedef {import('@playwright/test').Page} Page */
/** @typedef {Record<string, number>} Trial */

const arg = (/** @type {string} */ name, /** @type {number} */ fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const TRIALS = arg('trials', 5);
const MBPS = arg('mbps', 0);
const LATENCY = arg('latency', 0);
const DWELL_MS = arg('dwell', 10_000);
const BASE = '/queryverdict/';
/** @type {Record<string, string>} */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.csv': 'text/csv' };

const cache = new Map();
async function body(/** @type {string} */ path) {
  if (!cache.has(path)) cache.set(path, gzipSync(await readFile(path)));
  return cache.get(path);
}

/** @type {{ path: string; bytes: number }[]} */
let sent = [];
let active = 0;
let lastByte = 0;
let nextFree = 0;
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

const server = createServer((req, res) => {
  void (async () => {
    const url = (req.url ?? '').split('?')[0] ?? '';
    const rel = normalize(decodeURIComponent(url.startsWith(BASE) ? url.slice(BASE.length) : url)).replace(/^(\.\.(\/|$))+/, '') || '.';
    let file = join('dist', rel);
    try {
      if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
      const data = await body(file);
      const entry = { path: url, bytes: 0 };
      sent.push(entry);
      active += 1;
      res.on('close', () => {
        active -= 1;
        lastByte = Date.now();
      });
      if (LATENCY) await sleep(LATENCY);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Content-Encoding': 'gzip', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
      const step = 16 * 1024;
      for (let at = 0; at < data.length && !res.destroyed; at += step) {
        const chunk = data.subarray(at, at + step);
        if (MBPS) {
          nextFree = Math.max(Date.now(), nextFree) + (chunk.length * 8) / (MBPS * 1000);
          const wait = nextFree - Date.now();
          if (wait > 1) await sleep(wait);
        }
        res.write(chunk);
        entry.bytes += chunk.length;
      }
      res.end();
    } catch {
      res.writeHead(404);
      res.end();
    }
  })();
});

/** No response in flight and none finished for 1.5 s. */
async function networkQuiet() {
  const from = Date.now();
  while (active > 0 || Date.now() - Math.max(lastByte, from) < 1500) await sleep(100);
}

const median = (/** @type {number[]} */ xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor((s.length - 1) / 2)] ?? 0;
};
const summary = (/** @type {number[]} */ xs) => ({ median: Math.round(median(xs)), min: Math.round(Math.min(...xs)), max: Math.round(Math.max(...xs)) });

async function runQuery(/** @type {Page} */ page) {
  await page.locator('#sql-editor-input').fill('SELECT 42 AS answer');
  await page.getByRole('button', { name: 'Run SQL' }).first().click();
  await page.getByRole('table', { name: /Result of Run SQL/ }).waitFor({ timeout: 120_000 });
}

/** @type {Record<string, (page: Page, url: string) => Promise<Trial>>} */
const SCENARIOS = {
  /** The landing page alone: what a visitor downloads before choosing anything. */
  async landing(page, url) {
    await page.goto(url, { waitUntil: 'load' });
    await networkQuiet();
    const t = await page.evaluate(() => ({
      loadMs: /** @type {PerformanceNavigationTiming} */ (performance.getEntriesByType('navigation')[0]).loadEventEnd,
      fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0,
    }));
    return { ...t, bytes: sent.reduce((n, e) => n + e.bytes, 0), requests: sent.length, wasm: sent.filter((e) => e.path.endsWith('.wasm') && e.path.includes('/assets/duckdb-')).length };
  },
  /** Landing, then Open workspace at once, type a query and run it. */
  async openAtOnce(page, url) {
    await page.goto(url, { waitUntil: 'load' });
    const from = Date.now();
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await runQuery(page);
    return { clickToResultMs: Date.now() - from };
  },
  /** The same, after reading the landing page for a while. */
  async openAfterDwell(page, url) {
    await page.goto(url, { waitUntil: 'load' });
    await sleep(DWELL_MS);
    const from = Date.now();
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await runQuery(page);
    return { clickToResultMs: Date.now() - from };
  },
  /** A bookmarked workspace address: navigation to first result. */
  async directWorkspace(page, url) {
    const from = Date.now();
    await page.goto(`${url}#/workspace`, { waitUntil: 'load' });
    await runQuery(page);
    return { navigationToResultMs: Date.now() - from };
  },
  /** Try the demo until the measured Verdict is on screen (clicking Analyze if the build waits for it). */
  async demoToVerdict(page, url) {
    await page.goto(url, { waitUntil: 'load' });
    const from = Date.now();
    await page.getByRole('button', { name: 'Try the demo' }).first().click();
    const verdict = page.locator('article.verdict').getByText(/The result has 8 rows/).first();
    const waiting = page.getByRole('heading', { name: /^Demo loaded/ });
    await verdict.or(waiting).first().waitFor({ timeout: 120_000 });
    let clicks = 1;
    if (!(await verdict.isVisible())) {
      await page.getByRole('button', { name: 'Analyze', exact: true }).first().click();
      clicks += 1;
    }
    await verdict.waitFor({ timeout: 120_000 });
    return { clickToVerdictMs: Date.now() - from, clicks };
  },
};

await new Promise((r) => server.listen(0, '127.0.0.1', () => r(undefined)));
const url = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}${BASE}`;
// Compress everything first, so no trial pays for the server's own gzip.
const warm = await chromium.launch({ channel: process.env.CI ? undefined : 'chrome' });
{
  const page = await warm.newPage();
  await page.goto(`${url}#/workspace`);
  await runQuery(page);
  await page.close();
}

/** @type {Record<string, Record<string, ReturnType<typeof summary>>>} */
const results = {};
for (const [name, scenario] of Object.entries(SCENARIOS)) {
  /** @type {Trial[]} */
  const trials = [];
  for (let i = 0; i < TRIALS; i += 1) {
    const context = await warm.newContext({ viewport: { width: 1440, height: 900 } });
    sent = [];
    trials.push(await scenario(await context.newPage(), url));
    await context.close();
    await networkQuiet();
  }
  results[name] = Object.fromEntries(Object.keys(trials[0] ?? {}).map((k) => [k, summary(trials.map((t) => t[k] ?? 0))]));
}

const env = {
  commit: execSync('git rev-parse --short HEAD').toString().trim(),
  workingTreeModified: execSync('git status --porcelain -- src index.html vite.config.ts').toString().trim() !== '',
  browser: `Chrome ${warm.version()} (headless)`,
  machine: `${cpus()[0]?.model}, ${Math.round(totalmem() / 2 ** 30)} GB, Darwin ${release()}`,
  link: MBPS ? `${MBPS} Mbit/s shared, ${LATENCY} ms before each response` : `loopback, no limit${LATENCY ? `, ${LATENCY} ms before each response` : ''}`,
  trials: TRIALS,
  dwellMs: DWELL_MS,
};
console.log(JSON.stringify({ env, results }, null, 2));
await warm.close();
server.close();
