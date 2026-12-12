// Query checks and the workspace features beside them (P-140), end to end on the production build:
// findings and row flow after Analyze, row tracing, grid sorting and copying, the practice gallery,
// likely relationships, the import report, folder rename and table move, accent colours, editor
// shortcuts, narrow reflow and axe in both themes.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AXE_TAGS, WORKSPACE, chooseImport } from './helpers';

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
const isChromium = (page: Page) => page.context().browser()?.browserType().name() === 'chromium';
const status = (page: Page) => page.getByRole('status');
async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(r.violations.map((v) => `${label} ${theme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
}
async function ready(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(WORKSPACE);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function type(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape');
}
async function run(page: Page, sql: string) {
  await type(page, sql);
  const before = await status(page).innerText();
  await page.getByRole('button', { name: 'Run SQL' }).click();
  await expect.poll(() => status(page).innerText(), { timeout: 30_000 }).not.toBe(before);
  await expect(status(page)).toHaveText(/executed|failed|Not run/i, { timeout: 30_000 });
}
const checks = (page: Page) => page.locator('section.ck');
const SETUP = [
  "CREATE TABLE orders AS SELECT * FROM (VALUES (1,10,100,'shipped'),(2,10,50,'Shipped'),(3,NULL,30,'new'),(4,9,20,'new')) t(order_id,customer_id,total,status)",
  'CREATE TABLE payments AS SELECT * FROM (VALUES (1,1,60),(2,1,40),(3,2,50)) t(payment_id,order_id,amount)',
];
const JOINED = 'SELECT o.status, sum(o.total) AS revenue FROM orders o JOIN payments p ON p.order_id = o.order_id GROUP BY o.status ORDER BY revenue DESC';

test.describe('Query checks (production build)', () => {
  test('Analyze also checks the whole query: findings, journey, row flow, coverage; historical after an edit', async ({ page }) => {
    await ready(page);
    for (const s of SETUP) await run(page, s);
    await type(page, JOINED);
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    // Verdict does not support the aggregation, so the checks open by themselves (P-141); the
    // Verdict still says what they measured and leads back.
    await expect(page.getByRole('tab', { name: 'Checks' })).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await page.getByRole('tab', { name: 'Verdict' }).click();
    await expect(page.locator('.ck-teaser')).toContainText('Whole query:');
    await page.locator('.ck-teaser').getByRole('button', { name: 'Open Checks' }).click();
    const ck = checks(page);
    await expect(ck.locator('.ck-summary h3')).toContainText('suspicious pattern');
    await expect(ck).toContainText('sum(o.total) counts some orders rows more than once');
    await expect(ck).toContainText('the joined rows give 250, each row once gives 150');
    await expect(ck.getByRole('region', { name: 'Row journey' })).toContainText('INNER JOIN');
    await axe(page, 'checks findings');
    await ck.getByRole('tab', { name: /^Row flow/ }).click();
    await ck.getByRole('button', { name: /INNER JOIN/ }).last().click();
    await ck.getByRole('button', { name: /^Unmatched orders o \(2\)/ }).click();
    await expect(ck.getByRole('region', { name: /Unmatched orders o: sample rows/ })).toContainText('30');
    await axe(page, 'checks row flow');
    await ck.getByRole('tab', { name: 'Coverage' }).click();
    await expect(ck.locator('.ck-coverage')).toContainText('rows in and out of every join');
    await expect(ck.locator('.ck-coverage')).toContainText('whether the query expresses what you meant');
    await type(page, `${JOINED} LIMIT 1`.replace('ORDER BY revenue DESC LIMIT 1', 'LIMIT 1'));
    await expect(ck.locator('.ck-historical')).toContainText('The SQL was edited');
  });

  test('a result row traces to its source rows with repeats marked; headers sort and show statistics', async ({ page }) => {
    await ready(page);
    for (const s of SETUP) await run(page, s);
    await run(page, JOINED);
    await page.getByRole('button', { name: 'Trace', exact: true }).click();
    const d = page.getByRole('dialog', { name: 'Where result row 1 came from' });
    await expect(d).toContainText('2 source rows were combined', { timeout: 30_000 });
    await expect(d.locator('tr[data-marked]')).toHaveCount(2);
    await expect(d).toContainText('o ×2');
    await axe(page, 'trace dialog');
    await d.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.locator('.col-sort').nth(1).click();
    await expect(page.locator('.result-stats')).toContainText('revenue');
    await expect(page.locator('.result-stats')).toContainText('sum 250');
    await expect(page.locator('.result-table tbody tr[data-row]').first()).toContainText('50');
    await page.locator('.col-sort').nth(1).click();
    await expect(page.locator('.result-table tbody tr[data-row]').first()).toContainText('200');
    await page.getByRole('button', { name: 'Back to query order' }).click();
    await axe(page, 'sortable grid');
  });

  test('copies the result as TSV and Markdown', async ({ page, context }) => {
    test.skip(!isChromium(page), 'reading the clipboard needs Chromium permissions');
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await ready(page);
    await run(page, "SELECT 1 AS a, 'x|y' AS b");
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: /^Copy result as Markdown/ }).click();
    await expect(status(page)).toContainText('Copied 1 rows as a Markdown table');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('| a | b |\n| --- | --- |\n| 1 | x\\|y |\n');
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: /^Copy result as TSV/ }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('a\tb\r\n1\tx|y\r\n');
  });

  test('practice traps load their own folder, run the checks, and the fix clears the finding; relationships write a join', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Practice traps' }).click();
    const gallery = page.getByRole('dialog', { name: 'Practice traps' });
    await expect(gallery.locator('.trap')).toHaveCount(11);
    await axe(page, 'trap gallery');
    await gallery.getByRole('button', { name: 'Open the broken query: NOT IN returns nothing' }).click();
    await expect(checks(page)).toContainText('NOT IN met a NULL', { timeout: 30_000 });
    await expect(page.getByRole('radio', { name: /^practice_shop/ })).toBeChecked();
    await page.getByRole('button', { name: 'Commands' }).click();
    await page.getByRole('combobox', { name: 'Type a command' }).fill('practice traps');
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Open the fix: NOT IN returns nothing' }).click();
    await expect(checks(page).locator('.ck-summary h3')).not.toContainText('Counting', { timeout: 30_000 });
    await expect(checks(page)).not.toContainText('NOT IN met a NULL');
    await page.getByRole('button', { name: 'Find likely relationships' }).click();
    const rel = page.getByRole('dialog', { name: 'Likely relationships' });
    await expect(rel).toContainText('payments.purchase_id', { timeout: 30_000 });
    await axe(page, 'relationships');
    await rel.getByRole('button', { name: 'Write join of payments and purchases' }).click();
    await expect(page.locator('#sql-editor-input')).toContainText('LEFT JOIN "purchases"');
  });

  test('import report explains types; folders are renamed and tables moved with their data', async ({ page }) => {
    await ready(page);
    await chooseImport(page.getByRole('button', { name: '+ Import' }));
    const imp = page.getByRole('dialog', { name: 'Import data' });
    await imp.getByLabel('Choose local files').setInputFiles({ name: 'zips.csv', mimeType: 'text/csv', buffer: Buffer.from('zip,price\n00123,12.50\n04000,3.25\n') });
    await imp.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(imp).toContainText('Finished: 1 imported', { timeout: 30_000 });
    await imp.getByRole('button', { name: 'Done' }).click();
    await page.locator('#datasets-panel').getByText('zips', { exact: true }).click();
    await page.getByRole('button', { name: 'Explain column types' }).click();
    const report = page.getByRole('region', { name: 'Import report of zips' });
    await expect(report).toContainText('leading zero values keep their zeros', { timeout: 30_000 });
    await expect(report).toContainText('rather than rounded');
    await axe(page, 'import report');

    await chooseImport(page.getByRole('button', { name: '+ Import' }), 'New folder…');
    const nf = page.getByRole('dialog', { name: 'New folder' });
    await nf.getByLabel('Folder name').fill('archive');
    await nf.getByRole('checkbox', { name: 'Make it the active folder' }).uncheck();
    await nf.getByRole('button', { name: 'Create folder' }).click();
    await page.locator('#datasets-panel').getByText('zips', { exact: true }).click();
    await page.getByRole('button', { name: 'Move to folder…' }).click();
    const mv = page.getByRole('dialog', { name: 'Move zips' });
    await mv.getByLabel('Folder').selectOption('archive');
    await mv.getByRole('button', { name: 'Move table' }).click();
    await expect(status(page)).toContainText('Moved zips to the folder archive', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Rename folder archive' }).click();
    const rn = page.getByRole('dialog', { name: 'Rename folder archive' });
    await rn.getByLabel('New name').fill('old_imports');
    await axe(page, 'rename dialog');
    await rn.getByRole('button', { name: 'Rename folder' }).click();
    await expect(status(page)).toContainText('Renamed folder archive to old_imports', { timeout: 30_000 });
    await page.getByRole('radio', { name: /^old_imports/ }).check({ force: true });
    await run(page, 'SELECT zip FROM zips ORDER BY zip');
    await expect(page.locator('.output-body')).toContainText('00123');
    await page.reload();
    await expect(status(page)).toHaveText(/Engine ready|Restored/, { timeout: 30_000 });
    await expect(page.getByRole('radio', { name: /^old_imports/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^archive/ })).toHaveCount(0);
  });

  test('a folder holding a macro cannot be renamed: nothing changes and the macro still works', async ({ page }) => {
    await ready(page);
    await chooseImport(page.getByRole('button', { name: '+ Import' }), 'New folder…');
    const nf = page.getByRole('dialog', { name: 'New folder' });
    await nf.getByLabel('Folder name').fill('tools');
    await nf.getByRole('button', { name: 'Create folder' }).click(); // and makes it the active folder
    await expect(page.getByRole('radio', { name: /^tools/ })).toBeChecked();
    await run(page, 'CREATE TABLE rates AS SELECT 2 AS r');
    await run(page, 'CREATE MACRO twice(x) AS x * 2');
    await expect(status(page)).toHaveText(/Statement executed/);
    await page.getByRole('button', { name: 'Rename folder tools' }).click();
    const rn = page.getByRole('dialog', { name: 'Rename folder tools' });
    await rn.getByLabel('New name').fill('kit');
    await rn.getByRole('button', { name: 'Rename folder' }).click();
    await expect(page.locator('body')).toContainText('holds macros, which a copy would lose', { timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('radio', { name: /^tools/ })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^kit/ })).toHaveCount(0);
    await run(page, 'SELECT twice(r) * 1000 AS doubled FROM rates');
    await expect(status(page)).toHaveText(/SQL executed/);
    await expect(page.locator('.output-body')).toContainText('4000');
  });

  test('accent colour and striped rows persist; editor closes brackets, comments and duplicates lines', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const s = page.getByRole('dialog', { name: 'Settings' });
    await s.getByRole('radio', { name: 'Plum' }).check();
    await s.getByRole('checkbox', { name: 'Striped result rows' }).check();
    await axe(page, 'settings appearance');
    await page.keyboard.press('Escape');
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'plum');
    await run(page, 'SELECT * FROM range(4)');
    await expect(page.locator('.result-table tr[data-alt]')).toHaveCount(2);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-accent', 'plum');
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('select count(');
    await expect(page.locator('#sql-editor-input')).toHaveText('select count()');
    await page.keyboard.press('Escape');
    await page.keyboard.press('ControlOrMeta+d');
    await expect(page.locator('#sql-editor-input .cm-line')).toHaveCount(2);
    await page.keyboard.press('ControlOrMeta+/');
    await expect(page.locator('#sql-editor-input')).toContainText('-- select count()');
  });

  test('the Checks tab reflows at 320 CSS px without horizontal page scrolling', async ({ page }) => {
    await ready(page);
    for (const s of SETUP) await run(page, s);
    await type(page, JOINED);
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByRole('tab', { name: 'Checks' }).click();
    await expect(checks(page).locator('.ck-summary h3')).toContainText('suspicious', { timeout: 30_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await checks(page).getByRole('tab', { name: /^Row flow/ }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
});
