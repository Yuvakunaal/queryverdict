#!/usr/bin/env node
// Draws public/social-card.png (1200×630), the image shown when the site is shared (P-145). Every
// figure is read from the demo's brute-force answers, so the card cannot disagree with the demo.
//   node scripts/social-card.mjs          (needs a Playwright Chromium, or QV_CHANNEL=chrome)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

/** @param {string} path */
const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const expected = JSON.parse(readFileSync(at('tests/fixtures/demo/expected.json'), 'utf8'));

/** @type {[number, string, string][]} */
export const FIGURES = [
  [expected.left.inputRows, 'rows in', '#e9eef7'],
  [expected.output.rows, 'rows out', '#e9eef7'],
  [expected.left.multipliedRows, 'duplicated', '#ffd88f'],
  [expected.left.droppedRows, 'dropped', '#ffc5ca'],
];

const logo = readFileSync(at('public/favicon.svg'), 'utf8').replace('<svg ', '<svg width="64" height="64" ');
const html = `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; margin: 0; }
  body { width: 1200px; height: 630px; padding: 72px 80px; background: #121824; color: #e9eef7;
    font-family: system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; display: flex; flex-direction: column; justify-content: space-between; }
  header { display: flex; align-items: center; gap: 20px; font-size: 34px; font-weight: 600; }
  h1 { font-size: 76px; line-height: 1.08; letter-spacing: -0.02em; font-weight: 650; }
  h1 span { display: block; color: #a3b8ff; }
  p { font-size: 24px; color: #aab6cc; margin-bottom: 18px; }
  dl { display: grid; grid-template-columns: repeat(4, 1fr); border-top: 1px solid #33415c; padding-top: 28px; }
  dt { font-size: 24px; color: #aab6cc; }
  dd { font-size: 76px; line-height: 1.1; font-weight: 650; font-variant-numeric: tabular-nums; }
</style>
<header>${logo}QueryVerdict</header>
<h1>Your query passed.<span>Did your data?</span></h1>
<section><p>The bundled example join</p>
<dl>${FIGURES.map(([n, label, color]) => `<div><dd style="color:${color}">${n}</dd><dt>${label}</dt></div>`).join('')}</dl></section>`;

const browser = await chromium.launch(process.env.QV_CHANNEL ? { channel: process.env.QV_CHANNEL } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.screenshot({ path: at('public/social-card.png') });
await browser.close();
console.log(`social-card: public/social-card.png (${FIGURES.map(([n, l]) => `${n} ${l}`).join(', ')})`);
