// M13 landing page and demo, end to end. Production build (APP): UX-001 first use from an empty
// session (landing → Try the demo → real CSV import of the bundled files → explicit Run SQL →
// explicit Analyze), known answers from the actual engine and VerdictService, replacement
// confirmation and Cancel, repeated requests, name collisions, an open user transaction, view
// switching with Back/Forward, keyboard-only use, axe, reflow, network isolation and storage.
// Harness build (fault injection): engine replacement during the demo load, a partial load and
// re-import after recovery. Known answers are read from tests/fixtures/demo/expected.json, computed
// by scripts/fixtures/make_demo.py by brute force (never by the code under test).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { APP, APP_ORIGIN, AXE_TAGS, captureRequests, HARNESS, WORKSPACE, chooseImport } from './helpers';

const SHOTS = process.env.QV_SHOTS ?? '';
const EXPECTED = JSON.parse(readFileSync('tests/fixtures/demo/expected.json', 'utf8')) as {
  query: string;
  output: { rows: number; sortedRows: (number | string)[][] };
};

type Rt = {
  session: { restart(r: string): Promise<void> };
  queries: { run(s: string[], src: string): void; getSnapshot(): { state: { status: string; message?: string } } };
  analyses: { getSnapshot(): { status: string } };
  datasets: { registry: { getSnapshot(): { relation: string; state: string; origin: string; rowCount?: string }[] } };
  expectations: { values(): unknown[] };
};

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
async function axe(page: Page, label: string, exclude?: string) {
  if (isFirefox(page)) return; // P-083: a full axe run crashes Playwright's Firefox content process
  let b = new AxeBuilder({ page }).withTags(AXE_TAGS);
  if (exclude) b = b.exclude(exclude);
  const r = await b.analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
async function shot(page: Page, name: string, fullPage = false) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage });
}
const cells = (row: Locator) => row.evaluate((r) => [...r.querySelectorAll('th, td')].map((c) => (c.textContent ?? '').replace(/\s+/g, ' ').trim()));
const status = (page: Page) => page.getByRole('status');
const editorText = (page: Page) => page.locator('#sql-editor-input .cm-line').evaluateAll((ls) => ls.map((l) => {
  const c = l.cloneNode(true) as Element;
  c.querySelectorAll('.cm-placeholder').forEach((p) => p.remove());
  return (c.textContent ?? '').replace(/\u00a0/g, ' ');
}).join('\n'));
const tryDemo = (page: Page) => page.getByRole('button', { name: 'Try the demo' }).first();

async function landing(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(APP);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
}

/** Waits until the demo panel says the demo is loaded (shown while nothing has been run). */
async function demoLoaded(page: Page) {
  await expect(page.getByRole('heading', { name: /^Demo loaded/ })).toBeVisible({ timeout: 30_000 });
}

/** The landing page's demo has run and analyzed its example (P-141): the guide is up and the query is in the editor. */
async function demoShown(page: Page, query = EXPECTED.query) {
  await expect(page.getByRole('region', { name: 'About this example' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.app-header')).toContainText('Illustrative data');
  await expect.poll(() => editorText(page)).toBe(query);
}
const worksheets = (page: Page) => page.locator('[role="toolbar"][aria-label="Worksheets"] [data-worksheet]');

/** Result rows of the grid (data cells only), sorted for comparison: the display order is not guaranteed. */
async function resultRows(page: Page) {
  const table = page.getByRole('table', { name: /Result of Run SQL/ });
  await expect(table).toBeVisible({ timeout: 30_000 });
  const rows = await table.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('td')].map((c) => (c.textContent ?? '').trim())));
  return rows.map((r) => r.slice(-3)).sort((a, b) => a.join('|').localeCompare(b.join('|')));
}

/** The Verdict known answers (UI_SPECIFICATION §5, IMPLEMENTATION_PLAN M13 field 15), from the production report. */
async function expectKnownAnswers(page: Page, left = 'orders', right = 'customers') {
  const v = page.locator('article.verdict');
  await expect(v.locator('.vd-tags .badge')).toHaveText(['Current', 'Validated evidence'], { timeout: 30_000 });
  await expect(v.locator('.vd-identity')).toHaveText(`${left} AS o × ${right} AS c · INNER JOIN`);
  const overview = v.getByRole('region', { name: 'Join overview', exact: true });
  await expect(overview.locator('.join-node[data-side="left"] .node-meta:not(.node-flow)')).toHaveText(/8 rows\s*1 NULL-key row\s*0 duplicate key groups/);
  await expect(overview.locator('.join-node[data-side="right"] .node-meta:not(.node-flow)')).toHaveText(/9 rows\s*0 NULL-key rows\s*2 duplicate key groups/);
  await expect(overview.locator('.join-node[data-kind="output"]')).toContainText('8 rows');
  await expect(overview.locator('.join-node[data-kind="output"]')).toContainText('8 matched pairs');
  await expect(overview.locator('.join-node[data-side="left"] .node-flow')).toHaveText(/6 matched\s*2 unmatched, dropped\s*2 multiplied \(\+2 copies\)/);
  await expect(overview.locator('.join-node[data-side="right"] .node-flow')).toHaveText(/8 matched\s*1 unmatched, dropped\s*0 multiplied \(\+0 copies\)/);
  // The example expectation (no left fan-out) is violated; left loss with fan-out is a warning.
  const exp = v.getByRole('region', { name: 'Expectations', exact: true });
  await expect(exp.locator('.vd-outcome-badge')).toHaveText('Violated');
  const findings = v.getByRole('region', { name: 'Findings', exact: true });
  await expect(findings.locator('.vd-finding[data-category="expectation-violation"]')).toHaveCount(1);
  await expect(findings.locator('.vd-finding[data-category="suspicious"]')).toHaveCount(1);
  const rows = v.getByRole('region', { name: 'Witnesses', exact: true }).locator('table tbody tr');
  await expect(rows).toHaveCount(4);
  expect(await cells(rows.nth(0))).toEqual(['Fan-out', '102', '1', '2', '2']);
  expect(await cells(rows.nth(1))).toEqual(['Fan-out', '105', '1', '2', '2']);
  expect(await cells(rows.nth(2))).toEqual(['Unmatched left key', '107', '1', '0', '0']);
  expect(await cells(rows.nth(3))).toEqual(['Unmatched right key', '109', '0', '1', '0']);
  await expect(v.getByRole('region', { name: 'Witnesses', exact: true })).toContainText('NULL-key rows are counted separately and are never sample keys: 1 left, 0 right.');
}

/** Runs one statement through the production UI (editor text replaced, Run SQL pressed). */
async function runInEditor(page: Page, sql: string) {
  const editor = page.locator('#sql-editor-input');
  await editor.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
  await page.keyboard.insertText(sql);
  await page.getByRole('button', { name: 'Run SQL' }).click();
  await expect(page.locator('.output-body')).toContainText(/executed|Statement|error/i, { timeout: 30_000 });
}

test.describe('Landing and demo (production build)', () => {
  test('UX-001: landing → Try the demo from an empty session; real import; the example is run and analyzed (P-141); counts match the known answers; same-origin only; nothing stored', async ({ page, context, browserName }) => {
    const requests = captureRequests(context);
    await landing(page);
    await expect(page).toHaveTitle('QueryVerdict · Your query passed. Did your data?');
    // Landmarks, navigation and the two entry actions.
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await expect(page.getByRole('main')).toBeVisible();
    await expect(page.getByRole('contentinfo')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open workspace' })).toHaveCount(3); // header, hero, closing section
    await expect(page.getByRole('button', { name: 'Try the demo' })).toHaveCount(2);
    // The two illustrations are labelled and described in text.
    const ledger = page.getByRole('figure', { name: /^Same row count\. Different rows\./ });
    await expect(ledger).toContainText('Illustrative data');
    await expect(ledger).toHaveAccessibleName(/customers 102 and 105 each have two rows.*8 orders in, 8 rows out\.$/);
    await expect(page.getByRole('figure', { name: /^Illustrative Visual Verdict on the demo: orders, 8 rows, joined to customers, 9 rows, returns 8 rows from 8 matched pairs/ })).toContainText('Illustrative data');
    await expect(page.getByRole('status')).toHaveCount(0); // the landing page has no live status of its own
    await axe(page, 'landing, light');
    await shot(page, `m13-landing-light-${browserName}`);
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await axe(page, 'landing, dark');
    await shot(page, `m13-landing-dark-${browserName}`);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });

    // One action: no confirmation in an empty session; the workspace opens and the demo loads.
    await tryDemo(page).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(`${APP}#/workspace`);
    await expect(page).toHaveTitle('SQL workspace · QueryVerdict');
    await demoShown(page);
    await expect(status(page)).toHaveText(/^Verdict: The result has 8 rows from 8 orders rows/, { timeout: 30_000 });
    // Real session tables with the demo origin and measured row counts, from the bundled CSV files.
    const entries = await page.evaluate(() => (window as unknown as { __qvApp?: Rt }).__qvApp ?? null);
    expect(entries).toBeNull(); // the production build exposes no runtime
    const tree = page.locator('#datasets-panel');
    await expect(tree).toContainText('orders');
    await expect(tree).toContainText('customers');
    await expect(tree).toContainText('8 rows');
    await expect(tree).toContainText('9 rows');
    await expect(tree.getByText('Demo · CSV')).toHaveCount(2);
    // The example is in the editor, already run and analyzed, with nothing else to press: the actual
    // DuckDB result equals the brute-force rows and the production report carries the known answers.
    expect(await editorText(page)).toBe(EXPECTED.query);
    await expectKnownAnswers(page);
    await expect(page.getByRole('list', { name: 'Declared expectations' })).toHaveText(/1\. No left fan-out · Join 1 · left input/);
    await page.locator('.output-body').evaluate((el) => (el.scrollTop = 0));
    await shot(page, `m13-demo-verdict-${browserName}`);
    await axe(page, 'workspace, demo report');
    await page.getByRole('tab', { name: 'Results' }).click();
    expect(await resultRows(page)).toEqual(EXPECTED.output.sortedRows.map((r) => r.map(String)).sort((a, b) => a.join('|').localeCompare(b.join('|'))));
    await shot(page, `m13-demo-results-${browserName}`);
    await expect(page.locator('.app-header')).toContainText('Illustrative data'); // the marker stays

    // Same origin only (static assets of this site); nothing stored.
    // (WebKit also reports reads of this page's own blob: URLs, which never leave the browser.)
    expect(requests.map((r) => r.url()).filter((u) => !u.startsWith(APP_ORIGIN) && !u.startsWith(`blob:${APP_ORIGIN}/`))).toEqual([]);
    // Studio (P-126, P-129): only QueryVerdict's own keys (drafts, history, the demo marker), no data.
    const keys = await page.evaluate(() => Object.keys(localStorage).sort());
    expect(keys.every((k) => ['queryverdict.worksheets', 'queryverdict.history', 'queryverdict.demoLoaded', 'queryverdict.theme'].includes(k))).toBe(true);
    expect(await page.evaluate(() => Object.values(localStorage).join(' '))).not.toContain('North'); // no row values
    const stored = await page.evaluate(async () => ({
      local: 0,
      session: sessionStorage.length,
      cookie: document.cookie,
      idb: typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).length : 0,
      caches: typeof caches === 'undefined' ? 0 : (await caches.keys()).length,
    }));
    expect(stored).toEqual({ local: 0, session: 0, cookie: '', idb: 0, caches: 0 });
    expect(new URL(page.url()).search).toBe('');
    expect(new URL(page.url()).hash).toBe('#/workspace'); // only the public view identifier
  });

  test('Load demo inside the workspace runs nothing: Run SQL and Analyze stay explicit', async ({ page, browserName }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(WORKSPACE);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Load demo' }).click();
    await demoLoaded(page);
    await expect(status(page)).toHaveText(/^Demo loaded: session tables orders and customers/);
    await expect(worksheets(page)).toHaveCount(1); // the editor's own worksheet, not a new one
    // The example query is in the editor; nothing has run.
    expect(await editorText(page)).toBe(EXPECTED.query);
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'About this example' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Verdict' }).click();
    await expect(page.locator('article.verdict .vd-tags')).toHaveCount(0); // no report until Analyze
    await expect(page.getByRole('list', { name: 'Declared expectations' })).toHaveText(/1\. No left fan-out · Join 1 · left input/);
    await page.getByRole('tab', { name: 'Results' }).click();
    await axe(page, 'workspace, demo loaded');
    await shot(page, `m13-demo-loaded-${browserName}`);
    await page.getByRole('button', { name: 'Run SQL' }).click();
    await expect(status(page)).toHaveText(`SQL executed · ${EXPECTED.output.rows} rows shown.`, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expectKnownAnswers(page);
  });

  test('keyboard only: Tab to Try the demo, Enter, and focus lands in the workspace', async ({ page, browserName }) => {
    await landing(page);
    // Safari/WebKit moves Tab between text fields only by default; Option+Tab reaches links and buttons (as in shell.spec).
    const TAB = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press(TAB);
      if (await tryDemo(page).evaluate((el) => el === document.activeElement)) break;
    }
    await expect(tryDemo(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await demoShown(page);
    // Focus arrives with the evidence (P-141), not on a button the visitor never used.
    await expect(page.getByRole('region', { name: 'About this example' })).toBeFocused();
    // The workspace wordmark returns to the landing page, focus on its headline.
    await page.locator('a.wordmark').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Your query passed. Did your data?' })).toBeFocused();
  });

  test('the landing theme switch changes the theme for the session, and Settings in the workspace shows it', async ({ page }) => {
    await landing(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    // Keyboard activation (WebKit does not focus buttons on click): focus stays on the switch.
    await page.getByRole('button', { name: 'Switch to dark theme' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('button', { name: 'Switch to light theme' })).toBeFocused();
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('radio', { name: 'Dark' })).toBeChecked();
  });

  test('the name in the header returns to the first section and focuses the headline; section links scroll to their section', async ({ page }) => {
    await landing(page);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Privacy' }).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(500);
    await expect(page.getByRole('heading', { level: 2, name: 'Your data stays in this tab' })).toBeInViewport();
    await page.getByRole('banner').getByRole('link', { name: 'QueryVerdict, back to the top' }).click();
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    expect(new URL(page.url()).hash).toBe('#/');
  });

  test('the skip link moves focus to the landing headline', async ({ page, browserName }) => {
    await landing(page);
    await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  });

  test('an active workspace is asked first: Cancel keeps everything; confirming keeps the SQL in its worksheet', async ({ page, browserName }) => {
    await landing(page);
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await expect(page).toHaveURL(`${APP}#/workspace`);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await runInEditor(page, 'CREATE TABLE mine AS SELECT 42 AS answer');
    await runInEditor(page, 'SELECT answer FROM mine');
    const mySql = await editorText(page);
    // Back to the landing page with the wordmark; the workspace is kept.
    await page.locator('a.wordmark').click();
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await tryDemo(page).click();
    const dialog = page.getByRole('dialog', { name: 'Load the demo?' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expect(dialog).toContainText('runs and analyzes the example.');
    await expect(dialog).toContainText('The result shown now is replaced when the example is run and analyzed.');
    await expect(dialog).toContainText('Your worksheets are not changed: the example opens in its own worksheet.');
    await expect(dialog).toContainText('Your datasets are not changed: mine.');
    await axe(page, 'demo replacement dialog');
    await shot(page, `m13-demo-confirm-${browserName}`);
    // Cancel: nothing changes, focus returns to Try the demo, still on the landing page.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tryDemo(page)).toBeFocused();
    await expect(page).toHaveURL(`${APP}#/`);
    // Escape cancels as well.
    await tryDemo(page).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    expect(await editorText(page)).toBe(mySql);
    await expect(page.locator('#datasets-panel')).not.toContainText('orders');
    await expect(page.locator('.app-header')).not.toContainText('Illustrative data');
    // Confirm: the user's table stays, the demo loads in a new worksheet, the user's SQL is untouched.
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    await dialog.getByRole('button', { name: 'Load demo' }).click();
    await demoShown(page);
    await expect(page.locator('#datasets-panel')).toContainText('mine');
    await expect(worksheets(page)).toHaveCount(2);
    await worksheets(page).first().click();
    await expect.poll(() => editorText(page)).toBe(mySql);
  });

  test('repeated requests: one load at a time; loading again replaces the demo tables, never numbering them', async ({ page }) => {
    await landing(page);
    await tryDemo(page).click();
    // A second request while loading only shows the load in progress.
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    await demoShown(page);
    const tree = page.locator('#datasets-panel');
    await expect(tree.getByText('Demo · CSV')).toHaveCount(2);
    await expect(tree).not.toContainText('orders_2');
    // Loading again after it finished: confirmation names the demo reload only.
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    const dialog = page.getByRole('dialog', { name: 'Load the demo?' });
    await expect(dialog).toContainText('The demo tables (customers, orders) are loaded again from the bundled files.');
    await expect(dialog).not.toContainText('replaced by the example query');
    await dialog.getByRole('button', { name: 'Load demo' }).click();
    await demoShown(page);
    await expect(tree.getByText('Demo · CSV')).toHaveCount(2);
    await expect(tree).not.toContainText('_2');
    await expect(worksheets(page)).toHaveCount(2); // the example's worksheet is used again, not copied
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expectKnownAnswers(page);
  });

  test('name collision: a user table named orders is kept; the demo uses a numbered name and the example query follows it', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(WORKSPACE);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await runInEditor(page, 'CREATE TABLE orders AS SELECT 1 AS mine');
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    const dialog = page.getByRole('dialog', { name: 'Load the demo?' });
    await expect(dialog).toContainText('The name orders is already used, so the demo table gets a numbered name (for example orders_2)');
    await dialog.getByRole('button', { name: 'Load demo' }).click();
    await demoShown(page, EXPECTED.query.replace('FROM orders AS o', 'FROM orders_2 AS o'));
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expectKnownAnswers(page, 'orders_2');
  });

  test('an open user transaction: the demo is not loaded, the message says why, nothing is replaced; after ROLLBACK it loads', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(WORKSPACE);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await runInEditor(page, 'BEGIN TRANSACTION');
    const mine = await editorText(page);
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    const dialog = page.getByRole('dialog', { name: 'Load the demo?' });
    await dialog.getByRole('button', { name: 'Load demo' }).click();
    // Earlier results are shown, so the outcome is announced in the status region.
    await expect(status(page)).toHaveText(/^The demo was not loaded\..*transaction.*No demo table was loaded\. The example query and expectation were not added\.$/i, { timeout: 30_000 });
    expect(await editorText(page)).toBe(mine);
    await expect(page.locator('.app-header')).not.toContainText('Illustrative data');
    await runInEditor(page, 'ROLLBACK');
    // The Results view now shows ROLLBACK's outcome; load from the landing page.
    await page.locator('a.wordmark').click();
    await tryDemo(page).click();
    await page.getByRole('dialog', { name: 'Load the demo?' }).getByRole('button', { name: 'Load demo' }).click();
    await demoShown(page);
  });

  test('Try the demo before the engine is ready: the load waits for the engine and completes', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(APP);
    await tryDemo(page).click(); // the engine is usually still starting here
    await demoShown(page);
    expect(await editorText(page)).toBe(EXPECTED.query);
  });

  test('Back and Forward switch views without losing the session; a reload restores the demo tables and the SQL draft (P-129)', async ({ page }) => {
    await landing(page);
    await tryDemo(page).click();
    await demoShown(page);
    await page.goBack();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
    await page.goForward();
    await expect(page.locator('.app-header')).toContainText('Illustrative data');
    expect(await editorText(page)).toBe(EXPECTED.query);
    await page.waitForTimeout(500); // the SQL draft is written once typing pauses
    await page.reload();
    await expect(status(page)).toHaveText('Demo tables restored: orders and customers.', { timeout: 30_000 });
    await expect(page.locator('#datasets-panel')).toContainText('orders');
    expect(await editorText(page)).toBe(EXPECTED.query); // the draft, not re-applied by the demo
    await expect(page.locator('.app-header')).toContainText('Illustrative data');
  });

  test('responsive: no horizontal overflow at 320 px and at 200 % zoom (640 px); actions visible without scrolling at 375 × 667', async ({ page, browserName }) => {
    for (const [w, h] of [[320, 640], [375, 667], [640, 480], [768, 1024], [1024, 768]] as const) {
      await landing(page, w, h);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect([w, overflow]).toEqual([w, 0]);
      if (w === 375) {
        const box = await tryDemo(page).boundingBox();
        expect(box && box.y + box.height <= h).toBe(true);
        await shot(page, `m13-landing-narrow-${browserName}`, true);
        await axe(page, 'landing, 375 px');
      }
    }
  });
});

test.describe('Demo under faults (harness app view)', () => {
  const hold = (page: Page, re: string | null) => page.evaluate((r) => (window.__qvHarness!.engine.faults.hold = r === null ? null : new RegExp(r)), re);
  const heldCount = (page: Page) => page.evaluate(() => window.__qvHarness!.engine.held.length);
  const restart = (page: Page) => page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.session.restart('test: engine replaced'));
  const demoState = (page: Page) => page.evaluate(() => (window as unknown as { __qvDemo: { getSnapshot(): { status: string; message?: string } } }).__qvDemo.getSnapshot());
  const entries = (page: Page) => page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.datasets.registry.getSnapshot().map((e) => `${e.relation}:${e.origin}:${e.state}`).sort());

  async function ready(page: Page, query = '') {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${HARNESS}?view=app${query}`);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
  }

  test('engine replaced during the demo load: the outcome says exactly what was loaded; the editor is untouched; loading again completes', async ({ page }) => {
    await ready(page);
    await hold(page, 'read_csv');
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(() => heldCount(page)).toBe(1);
    await restart(page);
    await hold(page, null);
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('failed');
    const s = await demoState(page);
    // orders.csv was lost with the old engine; customers.csv was queued and ran on the new one.
    expect(s.message).toContain('The demo was not loaded.');
    expect(s.message).toContain('Loaded before it stopped: customers');
    expect(s.message).toContain('The example query and expectation were not added.');
    await expect(page.getByRole('heading', { name: 'Demo not loaded' })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __qvWorkspace: { getSnapshot(): { sql: string } } }).__qvWorkspace.getSnapshot().sql)).toBe('');
    expect(await page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.expectations.values())).toEqual([]);
    expect(await entries(page)).toEqual(['customers:demo:ready']);
    // Load demo again: the leftover demo table is replaced, both load, names unchanged.
    await page.getByRole('button', { name: 'Load demo again' }).click();
    await page.getByRole('dialog', { name: 'Load the demo?' }).getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('loaded');
    expect(await entries(page)).toEqual(['customers:demo:ready', 'orders:demo:ready']);
  });

  test('a partial load (customers.csv fails) is reported as such and keeps orders; the marker and query wait for a complete load', async ({ page }) => {
    await ready(page);
    // Make the customers import fail inside its own transaction (a table appears under its name first).
    await page.evaluate(() => (window.__qvHarness!.engine.faults.injectBefore = { match: /^CREATE TABLE "customers" AS/, sql: 'CREATE TABLE "customers" (x INTEGER)' }));
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('failed');
    const s = await demoState(page);
    expect(s.message).toContain('customers.csv:');
    expect(s.message).toContain('Loaded before it stopped: orders (kept as a session table).');
    expect(await entries(page)).toEqual(['orders:demo:ready']); // the failed import rolled back, injected table included
    await expect(page.locator('.app-header')).toContainText('Illustrative data'); // a demo table is present
    expect(await page.evaluate(() => (window as unknown as { __qvWorkspace: { getSnapshot(): { sql: string } } }).__qvWorkspace.getSnapshot().sql)).toBe('');
  });

  test('after an engine restart the demo tables need re-import; the recovery notice offers it and the marker goes away until then', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('loaded');
    await expect(page.locator('.app-header')).toContainText('Illustrative data');
    await restart(page);
    const n = page.getByRole('region', { name: 'The engine was restarted' });
    await expect(n).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.app-header')).not.toContainText('Illustrative data');
    expect(await entries(page)).toEqual(['customers:demo:needs-reimport', 'orders:demo:needs-reimport']);
    await n.getByRole('button', { name: 'Re-import orders' }).click();
    await expect(status(page)).toHaveText('Re-imported orders.', { timeout: 30_000 });
    await n.getByRole('button', { name: 'Re-import customers' }).click();
    await expect(status(page)).toHaveText('Re-imported customers.', { timeout: 30_000 });
    await expect(page.locator('.app-header')).toContainText('Illustrative data');
  });

  test('cancel during loading: nothing is applied and the panel says so', async ({ page }) => {
    await ready(page);
    await hold(page, 'read_csv');
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(() => heldCount(page)).toBe(1);
    await page.getByRole('button', { name: 'Cancel loading' }).click();
    await hold(page, null);
    await expect(page.getByRole('heading', { name: 'Demo loading cancelled' })).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.demo-notice')).toContainText('The example query and expectation were not added.');
    expect(await page.evaluate(() => (window as unknown as { __qvWorkspace: { getSnapshot(): { sql: string } } }).__qvWorkspace.getSnapshot().sql)).toBe('');
    expect((await entries(page)).filter((e) => e.startsWith('orders'))).toEqual([]);
  });
});

// Codex M13 review regressions.
test.describe('Codex M13 regressions', () => {
  const hold = (page: Page, re: string | null) => page.evaluate((r) => (window.__qvHarness!.engine.faults.hold = r === null ? null : new RegExp(r)), re);
  const heldCount = (page: Page) => page.evaluate(() => window.__qvHarness!.engine.held.length);
  /** Stops holding and lets the held statements proceed. */
  const release = (page: Page) => page.evaluate(() => {
    const e = window.__qvHarness!.engine;
    e.faults.hold = null;
    for (const h of e.held.splice(0)) h.release();
  });
  const demoState = (page: Page) => page.evaluate(() => (window as unknown as { __qvDemo: { getSnapshot(): { status: string; message?: string; example?: string } } }).__qvDemo.getSnapshot());
  const sqlText = (page: Page) => page.evaluate(() => (window as unknown as { __qvWorkspace: { getSnapshot(): { sql: string } } }).__qvWorkspace.getSnapshot().sql);
  const declared = (page: Page) => page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.expectations.values());
  async function ready(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`${HARNESS}?view=app`);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
  }

  test('HIGH: work entered while the demo loads is kept; the example is offered, never applied silently', async ({ page }) => {
    await ready(page);
    await hold(page, 'read_csv');
    await page.getByRole('button', { name: 'Load demo' }).click(); // empty workspace: no confirmation needed
    await expect.poll(() => heldCount(page)).toBe(1);
    // New work during the load: a SQL draft and an expectation.
    await page.evaluate(() => {
      (window as unknown as { __qvWorkspace: { setSql(s: string): void } }).__qvWorkspace.setSql('SELECT 42 AS my_draft');
      (window as unknown as { __qvApp: { expectations: { add(v: unknown): unknown } } }).__qvApp.expectations.add({ kind: 'row-count', min: 1 });
    });
    await release(page);
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('loaded');
    expect((await demoState(page)).example).toBe('pending');
    expect(await sqlText(page)).toBe('SELECT 42 AS my_draft');
    expect(await declared(page)).toEqual([{ kind: 'row-count', min: 1 }]);
    const notice = page.getByRole('region', { name: 'Demo tables loaded' });
    await expect(notice).toContainText('Your query or expectations changed while the demo was loading, so they were kept.');
    await axe(page, 'pending example notice', 'body > p');
    // Only the explicit action applies the example.
    await notice.getByRole('button', { name: 'Use the example query and expectation' }).click();
    await expect.poll(() => sqlText(page)).toBe(EXPECTED.query);
    expect(await declared(page)).toEqual([{ kind: 'no-fan-out', join: 0, side: 'left' }]);
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#sql-editor-input')).toBeFocused();
  });

  test('HIGH: "Keep mine" keeps the newer work and closes the notice', async ({ page }) => {
    await ready(page);
    await hold(page, 'read_csv');
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(() => heldCount(page)).toBe(1);
    await page.evaluate(() => (window as unknown as { __qvWorkspace: { setSql(s: string): void } }).__qvWorkspace.setSql('SELECT 7'));
    await release(page);
    const notice = page.getByRole('region', { name: 'Demo tables loaded' });
    await notice.getByRole('button', { name: 'Keep mine' }).click();
    await expect(notice).toHaveCount(0);
    expect(await sqlText(page)).toBe('SELECT 7');
    expect((await demoState(page)).example).toBe('kept');
  });

  test('HIGH: a demo table dropped by queued SQL before the load finishes is reported, not loaded', async ({ page }) => {
    await ready(page);
    await hold(page, '^CREATE TABLE "orders" AS');
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect.poll(() => heldCount(page)).toBe(1);
    // Queued behind both imports.
    await page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.queries.run(['DROP TABLE orders'], 'DROP TABLE orders'));
    await release(page);
    await expect.poll(async () => (await demoState(page)).status, { timeout: 30_000 }).toBe('failed');
    const s = await demoState(page);
    expect(s.message).toContain('orders.csv: imported as orders, but the table was dropped or renamed by SQL before the demo finished.');
    expect(s.message).toContain('Loaded before it stopped: customers (kept as a session table).');
    expect(await sqlText(page)).toBe('');
    expect(await declared(page)).toEqual([]);
    await expect(page.getByRole('region', { name: 'Demo not loaded' })).toBeVisible();
  });

  test('MEDIUM: with earlier results on screen, Cancel loading is still offered and stops the load', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => (window as unknown as { __qvApp: Rt }).__qvApp.queries.run(['SELECT 1 AS earlier'], 'SELECT 1 AS earlier'));
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toBeVisible({ timeout: 30_000 });
    await hold(page, 'read_csv');
    await page.evaluate(() => (window as unknown as { __qvDemo: { load(): boolean } }).__qvDemo.load());
    await expect.poll(() => heldCount(page)).toBe(1);
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toBeVisible(); // the earlier result stays
    const notice = page.getByRole('region', { name: 'Loading the demo' });
    await notice.getByRole('button', { name: 'Cancel loading' }).click();
    await hold(page, null);
    await expect(page.getByRole('region', { name: 'Demo loading cancelled' })).toBeVisible({ timeout: 30_000 });
    expect(await sqlText(page)).toBe('');
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByRole('region', { name: 'Demo loading cancelled' })).toHaveCount(0);
  });

  for (const which of ['Settings', 'Shortcuts', '+ Import'] as const) {
    test(`HIGH: browser Back with the workspace's ${which} dialog open leaves the landing page usable; Forward shows the workspace with no dialog`, async ({ page }) => {
      await landing(page);
      await page.getByRole('button', { name: 'Open workspace' }).first().click();
      await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
      await chooseImport(page.getByRole('button', { name: which, exact: true }));
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.goBack();
      await expect(page.getByRole('heading', { level: 1, name: 'Your query passed. Did your data?' })).toBeVisible();
      expect(await page.evaluate(() => document.querySelectorAll('dialog[open]').length)).toBe(0);
      await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
      // The landing page is interactive again.
      await page.getByRole('button', { name: 'Switch to dark theme' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await page.goForward();
      await expect(page.locator('.app-header')).toBeVisible();
      expect(await page.evaluate(() => document.querySelectorAll('dialog[open]').length)).toBe(0);
      await tryDemoFromWorkspace(page);
    });
  }
});

/** The workspace's Settings button still works after a Back/Forward round trip. */
async function tryDemoFromWorkspace(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
