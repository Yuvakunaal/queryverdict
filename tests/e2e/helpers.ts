import { expect, type BrowserContext, type Locator, type Page, type Request } from '@playwright/test';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const APP_ORIGIN = 'http://127.0.0.1:4173';
export const APP = `${APP_ORIGIN}/queryverdict/`;
export const HARNESS = 'http://127.0.0.1:4174/queryverdict/';
/** The production workspace view (M13: the site root is the landing page). */
export const WORKSPACE = `${APP}#/workspace`;

/** Records every request the page (and any worker) makes in this context. */
export function captureRequests(context: BrowserContext): Request[] {
  const requests: Request[] = [];
  context.on('request', (r) => requests.push(r));
  return requests;
}

/** WCAG 2.0/2.1/2.2 A and AA rule tags checked by axe (docs/TESTING_STRATEGY.md §5.11). */
export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * A loopback HTTP listener standing in for a foreign origin. It records every request that
 * actually reaches it, which is the evidence that a request left the page (a browser may report
 * a request event for a request its CSP then blocks).
 */
export async function startListener() {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(404, { 'Access-Control-Allow-Origin': '*' });
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, hits, close: () => new Promise<void>((r) => server.close(() => r())) };
}

/**
 * Query checks (P-140) start by themselves once a Verdict settles. Waits until no operation is
 * queued or running, so a baseline of issued SQL taken afterwards includes them.
 */
export async function operationsSettled(page: Page) {
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __qvApp: { operations: { getSnapshot(): { phase: string }[] } } }).__qvApp.operations.getSnapshot().filter((o) => o.phase !== 'settled').length), { timeout: 30_000 })
    .toBe(0);
}

/**
 * Analyze moves to the Checks tab for an unsupported query that its checks measured (P-141). For
 * tests about the Verdict itself: waits for the checks, then goes back to the Verdict if the view
 * moved. Harness build only (it reads the operation list).
 */
export async function showVerdict(page: Page) {
  await operationsSettled(page);
  const verdict = page.getByRole('tablist', { name: 'Output' }).getByRole('tab', { name: 'Verdict' });
  if ((await verdict.count()) && (await verdict.getAttribute('aria-selected')) !== 'true') await verdict.click();
}

/**
 * "+ Import" in the workspace opens a menu (Import dataset…, New folder…); "Import files" and the
 * folder-less "+ Import" open the Import dialog directly. Clicks the button, then the item if a menu opened.
 */
export async function chooseImport(button: Locator, item: 'Import dataset…' | 'New folder…' = 'Import dataset…') {
  await button.click();
  if ((await button.getAttribute('aria-haspopup')) === 'menu') await button.page().getByRole('menuitem', { name: item }).click();
}
