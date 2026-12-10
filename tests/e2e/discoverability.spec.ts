// Getting to the evidence (P-141), end to end on the production build: the landing and
// documentation pages download no engine; the landing demo runs and analyses its example in its own
// worksheet; Analyze opens Query checks when Verdict measures nothing; and the inspector and the
// output height follow the window and the user's choices.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { APP, AXE_TAGS, captureRequests, WORKSPACE } from './helpers';

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(r.violations.map((v) => `${label} ${theme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
}

const status = (page: Page) => page.getByRole('status');
const tab = (page: Page, name: string) => page.getByRole('tablist', { name: 'Output' }).getByRole('tab', { name, exact: true });
const worksheets = (page: Page) => page.locator('[role="toolbar"][aria-label="Worksheets"] [data-worksheet]');
const result = (page: Page) => page.getByRole('table', { name: /Result of Run SQL/ });
const setting = (page: Page, name: string) => page.getByRole('dialog', { name: 'Settings' }).getByRole('combobox', { name });
const guide = (page: Page) => page.getByRole('region', { name: 'About this example' });
const tryDemo = (page: Page) => page.getByRole('button', { name: 'Try the demo' }).first();
const inspector = (page: Page) => page.getByRole('complementary', { name: 'Inspector' });
const editorHeight = (page: Page) => page.locator('#ws-editor-panel').evaluate((e) => e.getBoundingClientRect().height);

async function open(page: Page, url: string, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
}
async function ready(page: Page, width = 1440, height = 900) {
  await open(page, WORKSPACE, width, height);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function type(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape');
}
/** Runs SQL and waits for what it shows: these tests use the production build, which exposes no runtime. */
async function run(page: Page, sql: string, shows: () => Promise<void>) {
  await type(page, sql);
  await page.getByRole('button', { name: 'Run SQL' }).click();
  await shows();
}
const createTable = (page: Page, name: string, sql: string) => run(page, sql, () => expect(page.locator('#datasets-panel')).toContainText(name, { timeout: 30_000 }));
const analyze = (page: Page) => page.getByRole('button', { name: 'Analyze', exact: true }).click();

/** Requests for the engine: its WebAssembly, its worker and its extensions. */
const engineRequests = (urls: string[]) => urls.filter((u) => /\.wasm($|\?)|duckdb-browser-.*\.js|\/extensions\//.test(u));

test.describe('engine start (P-141)', () => {
  test('the landing and documentation pages download no engine; opening the workspace does', async ({ page, context }) => {
    const requests = captureRequests(context);
    const urls = () => requests.map((r) => r.url());
    await open(page, APP);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
    await page.waitForLoadState('networkidle');
    await page.getByRole('link', { name: 'Docs', exact: true }).first().click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    expect(engineRequests(urls())).toEqual([]);

    await page.goto(WORKSPACE);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    expect(engineRequests(urls()).some((u) => u.endsWith('.wasm'))).toBe(true);
    await run(page, 'SELECT 41 + 1 AS answer', () => expect(result(page)).toContainText('42', { timeout: 30_000 }));
  });

  test('Open workspace from the landing page starts the engine, and SQL asked for at once waits for it', async ({ page }) => {
    await open(page, APP);
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await type(page, 'SELECT 7 AS seven');
    await page.getByRole('button', { name: 'Run SQL' }).click();
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toContainText('7', { timeout: 30_000 });
  });
});

test.describe('the landing page demo (P-141)', () => {
  test('one click shows the evidence: own worksheet, run and analyzed, the four numbers and both analyses', async ({ page }) => {
    await open(page, APP);
    await tryDemo(page).click();
    await expect(guide(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(worksheets(page).filter({ hasText: 'demo.sql' })).toHaveAttribute('aria-current', 'page');
    await expect(tab(page, 'Verdict')).toHaveAttribute('aria-selected', 'true');
    const tally = guide(page).locator('.demo-guide-tally > div');
    await expect(tally.locator('dt')).toHaveText(['orders rows in', 'result rows out', 'orders rows duplicated', 'orders rows dropped']);
    await expect(tally.locator('dd')).toHaveText(['8', '8', '2', '2']);
    await expect(guide(page)).toContainText('Join Verdict');
    await expect(guide(page)).toContainText('Query Checks');
    await expect(page.locator('article.verdict .vd-summary')).toContainText('SQL executed · 8 rows');
    await expect(page.locator('article.verdict .vd-summary')).toContainText('Expectation violated');
    await axe(page, 'demo evidence');

    await guide(page).getByRole('button', { name: 'Query Checks' }).click();
    await expect(tab(page, 'Checks')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('section.ck .ck-summary')).toContainText('result 8 rows');
    await guide(page).getByRole('button', { name: 'Join Verdict' }).click();
    await expect(tab(page, 'Verdict')).toHaveAttribute('aria-selected', 'true');
    await tab(page, 'Results').click();
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toBeVisible();

    // Editing the example takes the guide away: its numbers belong to the example only.
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT 1');
    await expect(guide(page)).toHaveCount(0);
  });

  test('a visitor’s own SQL stays in its worksheet, and the guide can be dismissed', async ({ page }) => {
    await ready(page);
    await type(page, 'SELECT my_own_work');
    await page.locator('.wordmark').click();
    await tryDemo(page).click();
    await expect(guide(page)).toBeVisible({ timeout: 30_000 });
    await expect(worksheets(page)).toHaveCount(2);
    await guide(page).getByRole('button', { name: 'Dismiss the example guide' }).click();
    await expect(guide(page)).toHaveCount(0);
    await expect(page.locator('#ws-output-view')).toBeFocused();
    await worksheets(page).first().click();
    await expect(page.locator('#sql-editor-input')).toContainText('SELECT my_own_work');
  });

  test('on a narrow screen the demo lands on the Verdict, without horizontal scrolling', async ({ page }) => {
    await open(page, APP, 390, 844);
    await tryDemo(page).click();
    await expect(guide(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('tablist', { name: 'Workspace view' }).getByRole('tab', { name: 'Verdict' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('article.verdict .vd-summary')).toContainText('Expectation violated');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await axe(page, 'demo narrow');
  });
});

test.describe('where Analyze lands (P-141)', () => {
  const TABLE = "CREATE TABLE sales AS SELECT * FROM (VALUES ('north', 1), ('south', 2), ('north', 3), ('east', 4), ('west', 5), ('mid', 6)) t(region, amount)";
  const GROUPED = 'SELECT region, sum(amount) AS total FROM sales GROUP BY region';

  test('an unsupported query whose checks measured it opens Checks, which says no join was measured', async ({ page }) => {
    await ready(page);
    await createTable(page, 'sales', TABLE);
    await type(page, GROUPED);
    await analyze(page);
    await expect(tab(page, 'Checks')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    const checks = page.locator('section.ck');
    await expect(checks.locator('.ck-verdict-note')).toContainText('Verdict measured no join. No join to analyze: this query reads a single table.');
    await expect(checks.locator('.ck-summary')).toContainText('result 5 rows');
    await expect(status(page)).toHaveText('Verdict: No join to analyze: this query reads a single table. Query checks counted the rows of the whole query: see the Checks tab.');
    await axe(page, 'checks after unsupported');

    await checks.getByRole('button', { name: 'Open Verdict' }).click();
    const summary = page.locator('article.verdict .vd-summary');
    await expect(summary).toContainText('No join measured');
    await expect(summary).toContainText('Unsupported by Verdict, so nothing was checked.');
    await expect(summary).not.toContainText('findings from deterministic checks');
    await expect(page.locator('article.verdict .vd-tags')).toContainText('Unsupported');
    await page.getByRole('tablist', { name: 'Verdict sections' }).getByRole('tab', { name: 'Findings' }).click();
    await expect(page.getByRole('button', { name: /^All 0$/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Coverage notes (not findings)' })).toBeVisible();
    // Going back to the Verdict is the user's choice: it is not taken away again.
    await expect(tab(page, 'Verdict')).toHaveAttribute('aria-selected', 'true');
  });

  test('a supported join stays on the Verdict', async ({ page }) => {
    await ready(page);
    await createTable(page, 'join_left', 'CREATE TABLE join_left (id INTEGER)');
    await createTable(page, 'join_right', 'CREATE TABLE join_right (id INTEGER)');
    await type(page, 'SELECT * FROM join_left AS a JOIN join_right AS b ON a.id = b.id');
    await analyze(page);
    await expect(page.locator('article.verdict .vd-tags')).toContainText('Validated evidence', { timeout: 30_000 });
    // The query checks have finished too (their summary line is on the Verdict), and the view did not move.
    await expect(page.locator('.ck-teaser')).toContainText('Whole query:', { timeout: 30_000 });
    await expect(tab(page, 'Verdict')).toHaveAttribute('aria-selected', 'true');
  });
});

test.describe('room for results (P-141)', () => {
  test('the inspector starts closed below 1440 px, and the setting overrides the window and survives a reload', async ({ page }) => {
    await ready(page, 1280, 800);
    await expect(inspector(page)).toHaveCount(0);
    await page.getByRole('button', { name: 'Show inspector' }).click();
    await expect(inspector(page)).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).click();
    await setting(page, 'Inspector').selectOption('true');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await expect(inspector(page)).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).click();
    await setting(page, 'Inspector').selectOption('false');
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await expect(inspector(page)).toHaveCount(0);
  });

  test('from 1440 px the inspector is open at start', async ({ page }) => {
    await ready(page, 1440, 900);
    await expect(inspector(page)).toBeVisible();
  });

  test('Analyze gives the output more height; a split the user chose is kept', async ({ page }) => {
    await ready(page);
    await type(page, 'SELECT 1');
    const even = await editorHeight(page);
    await page.getByRole('button', { name: 'Run SQL' }).click();
    await expect(result(page)).toBeVisible({ timeout: 30_000 });
    expect(await editorHeight(page)).toBe(even);
    await analyze(page);
    await expect.poll(() => editorHeight(page)).toBeLessThan(even - 50);
    await expect(page.locator('article.verdict .vd-summary')).toContainText('No join measured', { timeout: 30_000 });

    const divider = page.getByRole('separator', { name: 'Query' });
    await divider.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const chosen = await editorHeight(page);
    await analyze(page);
    await expect(page.locator('article.verdict .vd-summary')).toContainText('No join measured', { timeout: 30_000 });
    expect(await editorHeight(page)).toBe(chosen);
  });

  test('the taller output can be turned off', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Taller results after Analyze').uncheck();
    await page.keyboard.press('Escape');
    await type(page, 'SELECT 1');
    const even = await editorHeight(page);
    await analyze(page);
    await expect(page.locator('article.verdict .vd-summary')).toContainText('No join measured', { timeout: 30_000 });
    expect(await editorHeight(page)).toBe(even);
  });
});
