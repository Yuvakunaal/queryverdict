// Settings (v1.1) end to end on the production build: the dialog's groups and order, each
// setting's visible effect (Editor, Results, Exports, Behaviour), Reset to defaults, the stored
// key, the dialog at 375 px, and axe in both themes. Values come from the SQL each test runs, not
// from the code under test.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { APP, AXE_TAGS, WORKSPACE } from './helpers';

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
const status = (page: Page) => page.getByRole('status');
const editorText = (page: Page) => page.locator('#sql-editor-input .cm-line').evaluateAll((ls) => ls.map((l) => {
  const c = l.cloneNode(true) as Element;
  c.querySelectorAll('.cm-placeholder').forEach((p) => p.remove());
  return (c.textContent ?? '').replace(/ /g, ' ');
}).join('\n'));

async function ready(page: Page, url = WORKSPACE) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await page.goto(url);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function typeSql(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press(`${mod}+A`);
  // Firefox's automation refuses to insert an empty string: clearing is a Backspace.
  if (sql === '') await page.keyboard.press('Backspace');
  else await page.keyboard.insertText(sql);
}
async function runSql(page: Page) {
  await page.getByRole('button', { name: 'Run SQL' }).click();
  await expect(status(page)).toHaveText(/SQL executed|Statement executed|Query failed/, { timeout: 30_000 });
}
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Settings' });
async function openSettings(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(dialog(page)).toBeVisible();
  return dialog(page);
}
async function closeSettings(page: Page) {
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
}
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('queryverdict.settings') ?? 'null') as Record<string, unknown> | null);
const firstRowCells = (page: Page) => page.locator('.result-table tbody tr[data-row]').first().locator('td');

test.describe('Settings (production build)', () => {
  test('groups in order, controls labelled, nothing stored until a change, axe in light and dark', async ({ page }) => {
    await ready(page);
    const d = await openSettings(page);
    await expect(d.locator('legend')).toHaveText(['Theme', 'Appearance', 'Accent colour', 'Editor', 'Results', 'Exports', 'Behaviour', 'Layout', 'Kept in this browser']);
    for (const name of ['Font size', 'Keyword case', 'Row density', 'Show NULL as', 'Rows to load', 'Default format', 'Start on', 'Inspector']) await expect(d.getByRole('combobox', { name })).toBeVisible();
    for (const name of ['Show line numbers', 'Wrap long lines by default', 'Suggest tables, columns and keywords', 'Group digits in numbers (1,234,567)', 'Include a header row in CSV and TSV', 'Ask before closing unsaved worksheets', 'Show the sidebar', 'Taller results after Analyze']) await expect(d.getByRole('checkbox', { name })).toBeVisible();
    // The defaults reproduce the earlier behaviour.
    await expect(d.getByRole('combobox', { name: 'Font size' })).toHaveValue('14');
    await expect(d.getByRole('combobox', { name: 'Rows to load' })).toHaveValue('1000');
    await expect(d.getByRole('combobox', { name: 'Inspector' })).toHaveValue('auto');
    await expect(d.getByRole('checkbox', { name: 'Ask before closing unsaved worksheets' })).toBeChecked();
    expect(await stored(page)).toBeNull();
    // Every select sits in one column.
    const lefts = new Set<number>();
    // boundingBox() per element: evaluating getBoundingClientRect over these selects inside the open
    // dialog crashes Playwright's Firefox build (reproduced in isolation; not an app error).
    const selects = d.locator('.set-select');
    for (let k = 0; k < (await selects.count()); k++) lefts.add(Math.round((await selects.nth(k).boundingBox())?.x ?? -1));
    expect(lefts.size).toBe(1);
    await axe(page, 'settings, light');
    await closeSettings(page);
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await openSettings(page);
    await axe(page, 'settings, dark');
  });

  test('the dialog stays usable at 375 px: it scrolls inside itself and every control can be reached', async ({ page }) => {
    await ready(page);
    await page.setViewportSize({ width: 375, height: 700 });
    const d = await openSettings(page);
    const fits = await d.evaluate((el) => ({ width: el.getBoundingClientRect().width, scrolls: el.scrollHeight > el.clientHeight, inner: el.scrollWidth <= el.clientWidth }));
    expect(fits.width).toBeLessThanOrEqual(375);
    expect(fits.scrolls).toBe(true); // taller than the window: it scrolls inside the dialog
    expect(fits.inner).toBe(true); // and never sideways
    const reset = d.getByRole('button', { name: 'Reset to defaults' });
    await reset.scrollIntoViewIfNeeded();
    await expect(reset).toBeInViewport();
    // Selects stack under their labels, inside the dialog.
    const box = await d.getByRole('combobox', { name: 'Rows to load' }).boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(375);
    await axe(page, 'settings, 375 px');
  });

  test('Editor: font size, line numbers, wrap default, suggestions and keyword case apply at once', async ({ page }) => {
    await ready(page);
    const fontSize = () => page.locator('.sql-editor .cm-content').evaluate((el) => getComputedStyle(el).fontSize);
    expect(await fontSize()).toBe('14px');
    await expect(page.locator('.sql-editor .cm-lineNumbers')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'false');
    const d = await openSettings(page);
    await d.getByRole('combobox', { name: 'Font size' }).selectOption('18');
    await expect(status(page)).toHaveText('Editor font size 18 px.');
    await d.getByRole('checkbox', { name: 'Show line numbers' }).uncheck();
    await d.getByRole('checkbox', { name: 'Wrap long lines by default' }).check();
    await d.getByRole('combobox', { name: 'Keyword case' }).selectOption('lower');
    await closeSettings(page);
    expect(await fontSize()).toBe('18px');
    await expect(page.locator('.sql-editor .cm-lineNumbers')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'true');
    // Keyword case: Format SQL and keyword suggestions.
    await typeSql(page, "SELECT 'FROM x' AS S FROM range(3) T WHERE 1 = 1");
    await page.getByRole('button', { name: 'Format SQL' }).click();
    expect(await editorText(page)).toBe("select 'FROM x' as S\nfrom range(3) T\nwhere 1 = 1\n");
    await typeSql(page, '');
    await page.keyboard.type('sele');
    await expect(page.locator('.cm-tooltip-autocomplete')).toBeVisible();
    await expect(page.locator('.cm-tooltip-autocomplete li', { hasText: /^select$/ }).first()).toBeVisible();
    await page.keyboard.press('Escape');
    // Suggestions off: nothing opens while typing.
    await openSettings(page);
    await dialog(page).getByRole('checkbox', { name: 'Suggest tables, columns and keywords' }).uncheck();
    await closeSettings(page);
    await typeSql(page, '');
    await page.keyboard.type('sele');
    await page.waitForTimeout(300);
    await expect(page.locator('.cm-tooltip-autocomplete')).toHaveCount(0);
    // Kept across a reload.
    expect(await stored(page)).toEqual({ version: 1, editorFontSize: 18, lineNumbers: false, wrapByDefault: true, suggestions: false, keywordCase: 'lower' });
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    expect(await fontSize()).toBe('18px');
    await expect(page.getByRole('button', { name: 'Wrap lines' })).toHaveAttribute('aria-pressed', 'true');
  });

  test('Results: density, NULL display and digit grouping change the grid only; exports stay exact', async ({ page }) => {
    await ready(page);
    await typeSql(page, "SELECT CAST(NULL AS VARCHAR) AS n, '' AS e, 1234567 AS big, -9876543.25::DECIMAL(10,2) AS dec, 1e20::DOUBLE AS dbl, '1234567' AS txt");
    await runSql(page);
    const cells = firstRowCells(page);
    await expect(cells.nth(0)).toHaveText('NULL (no value)');
    await expect(cells.nth(1)).toHaveText('empty string');
    await expect(cells.nth(2)).toHaveText('1234567');
    const rowHeight = () => page.locator('.result-table tbody tr[data-row]').first().evaluate((r) => r.getBoundingClientRect().height);
    const comfortable = await rowHeight();
    const d = await openSettings(page);
    await d.getByRole('combobox', { name: 'Row density' }).selectOption('compact');
    await d.getByRole('combobox', { name: 'Show NULL as' }).selectOption('∅');
    await d.getByRole('checkbox', { name: 'Group digits in numbers (1,234,567)' }).check();
    await expect(status(page)).toHaveText('Digit grouping on.');
    await closeSettings(page);
    const compact = await rowHeight();
    expect(compact).toBeLessThan(comfortable - 2);
    expect(compact).toBeGreaterThanOrEqual(24);
    await expect(cells.nth(0).locator('[data-token="null"] [aria-hidden="true"]')).toHaveText('∅');
    await expect(cells.nth(1).locator('[data-token="empty"]')).toBeVisible(); // still distinct from NULL
    await expect(cells.nth(2)).toHaveText('1,234,567');
    await expect(cells.nth(3)).toHaveText('-9,876,543.25');
    await expect(cells.nth(5)).toHaveText('1234567'); // text columns are never grouped
    // An empty cell for NULL: no visible token text.
    await openSettings(page);
    await dialog(page).getByRole('combobox', { name: 'Show NULL as' }).selectOption('blank');
    await closeSettings(page);
    await expect(cells.nth(0).locator('[data-token="null"][data-blank]')).toHaveCount(1);
    await expect(cells.nth(0)).toHaveText('NULL (no value)'); // the accessible text stays
    // The export is the exact engine text.
    const downloadP = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: /Result as CSV/ }).click();
    const text = readFileSync((await (await downloadP).path()) as string, 'utf8');
    expect(text.split('\r\n')[1]).toMatch(/^,"",1234567,-9876543\.25,[^,]+,1234567$/);
    await axe(page, 'results with settings');
  });

  test('Results: Rows to load limits Run SQL and the interface says so', async ({ page }) => {
    await ready(page);
    const d = await openSettings(page);
    await d.getByRole('combobox', { name: 'Rows to load' }).selectOption('100');
    await expect(status(page)).toHaveText('Run SQL loads up to 100 rows.');
    await closeSettings(page);
    await expect(page.locator('footer.status-strip')).toContainText('Limit 100 rows');
    await typeSql(page, 'SELECT range AS n FROM range(150)');
    await runSql(page);
    await expect(status(page)).toHaveText('SQL executed · 100 rows shown.');
    await expect(page.getByText(/The result has more rows; the row limit is 100\./)).toBeVisible();
    await expect(page.locator('.result-table')).toHaveAttribute('aria-rowcount', '101');
    // Back to 1,000: the next run loads all 150.
    await openSettings(page);
    await dialog(page).getByRole('combobox', { name: 'Rows to load' }).selectOption('1000');
    await closeSettings(page);
    await runSql(page);
    await expect(status(page)).toHaveText('SQL executed · 150 rows shown.');
  });

  test('Exports: the default format is listed first; TSV is exact and the header row can be left out', async ({ page }) => {
    await ready(page);
    await typeSql(page, "SELECT 1 AS id, 'a\tb' AS note UNION ALL SELECT 2, NULL UNION ALL SELECT 3, '' ORDER BY id");
    await runSql(page);
    await page.getByRole('button', { name: 'Export' }).click();
    await expect(page.getByRole('menuitem').first()).toHaveText(/^Result as CSV/);
    await page.keyboard.press('Escape');
    const d = await openSettings(page);
    await d.getByRole('combobox', { name: 'Default format' }).selectOption('tsv');
    await closeSettings(page);
    await page.getByRole('button', { name: 'Export' }).click();
    await expect(page.getByRole('menuitem').nth(0)).toHaveText(/^Result as TSV \(3 rows\)$/);
    await expect(page.getByRole('menuitem').nth(1)).toHaveText(/^Result as CSV/);
    await expect(page.getByRole('menuitem').nth(2)).toHaveText(/^Result as JSON/);
    let downloadP = page.waitForEvent('download');
    await page.getByRole('menuitem', { name: /Result as TSV/ }).click();
    let dl = await downloadP;
    expect(dl.suggestedFilename()).toBe('queryverdict-result-3-rows.tsv');
    expect(readFileSync((await dl.path()) as string, 'utf8')).toBe('id\tnote\r\n1\t"a\tb"\r\n2\t\r\n3\t""\r\n');
    await expect(status(page)).toHaveText('Downloaded the result as TSV.');
    // Header off.
    await openSettings(page);
    await dialog(page).getByRole('checkbox', { name: 'Include a header row in CSV and TSV' }).uncheck();
    await closeSettings(page);
    downloadP = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: /Result as CSV/ }).click();
    dl = await downloadP;
    // CSV quotes only commas, quotes, CR and LF (RFC 4180), so the tab stays unquoted.
    expect(readFileSync((await dl.path()) as string, 'utf8')).toBe('1,a\tb\r\n2,\r\n3,""\r\n');
  });

  test('Behaviour: closing an unsaved worksheet asks first; Cancel keeps it; the setting turns it off', async ({ page }) => {
    await ready(page);
    await page.getByRole('toolbar', { name: 'Worksheets' }).getByRole('button', { name: 'New' }).click();
    await typeSql(page, 'SELECT 42 AS unsaved');
    const close = page.getByRole('button', { name: 'Close worksheet_2.sql' });
    await close.click();
    const confirm = page.getByRole('dialog', { name: 'Close without saving?' });
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await axe(page, 'close confirmation');
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(close).toBeFocused();
    await expect(page.getByRole('button', { name: /^worksheet_2\.sql/ })).toBeVisible();
    await close.click();
    await page.getByRole('dialog', { name: 'Close without saving?' }).getByRole('button', { name: 'Close without saving' }).click();
    await expect(page.getByRole('button', { name: /^worksheet_2\.sql/ })).toHaveCount(0);
    await expect(status(page)).toHaveText('Closed worksheet_2.sql.');
    // A worksheet without unsaved changes closes at once.
    await page.getByRole('toolbar', { name: 'Worksheets' }).getByRole('button', { name: 'New' }).click();
    await page.getByRole('button', { name: 'Close worksheet_2.sql' }).click();
    await expect(page.getByRole('dialog', { name: 'Close without saving?' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^worksheet_2\.sql/ })).toHaveCount(0);
    // Setting off: an unsaved worksheet closes without asking (as before v1.1).
    const d = await openSettings(page);
    await d.getByRole('checkbox', { name: 'Ask before closing unsaved worksheets' }).uncheck();
    await closeSettings(page);
    await page.getByRole('toolbar', { name: 'Worksheets' }).getByRole('button', { name: 'New' }).click();
    await typeSql(page, 'SELECT 7');
    await page.getByRole('button', { name: 'Close worksheet_2.sql' }).click();
    await expect(page.getByRole('dialog', { name: 'Close without saving?' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^worksheet_2\.sql/ })).toHaveCount(0);
  });

  test('Behaviour: Start on Workspace opens the workspace for an address without a view; an explicit view wins', async ({ page }) => {
    await ready(page);
    const d = await openSettings(page);
    await d.getByRole('combobox', { name: 'Start on' }).selectOption('workspace');
    await closeSettings(page);
    await page.goto('about:blank');
    await page.goto(APP);
    await expect(page).toHaveURL(/#\/workspace$/);
    await expect(page.getByRole('heading', { level: 1, name: 'SQL workspace' })).toBeAttached();
    await expect(page.getByRole('button', { name: 'Run SQL' })).toBeVisible();
    await page.goto('about:blank');
    await page.goto(`${APP}#/`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
    await page.goto('about:blank');
    await page.goto(`${APP}#/docs`);
    await expect(page).toHaveTitle(/^Documentation/);
  });

  test('Behaviour: sidebar and inspector start-up choices apply now and after a reload; Reset to defaults restores everything', async ({ page }) => {
    await ready(page);
    await expect(page.locator('#datasets-panel')).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    const d = await openSettings(page);
    await d.getByRole('checkbox', { name: 'Show the sidebar' }).uncheck();
    await d.getByRole('combobox', { name: 'Inspector' }).selectOption('false');
    await d.getByRole('combobox', { name: 'Row density' }).selectOption('compact');
    await closeSettings(page);
    await expect(page.locator('#datasets-panel')).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toHaveCount(0);
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await expect(page.locator('#datasets-panel')).toHaveCount(0);
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toHaveCount(0);
    // The toggles still work for this tab.
    await page.getByRole('button', { name: 'Show sidebar' }).click();
    await expect(page.locator('#datasets-panel')).toBeVisible();
    // Reset: every new setting back to its default, the key removed.
    await openSettings(page);
    await dialog(page).getByRole('button', { name: 'Reset to defaults' }).click();
    await expect(status(page)).toHaveText('Editor, results, export and behaviour settings reset to their defaults.');
    await expect(dialog(page).getByRole('combobox', { name: 'Inspector' })).toHaveValue('auto');
    await expect(dialog(page).getByRole('combobox', { name: 'Row density' })).toHaveValue('comfortable');
    await closeSettings(page);
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    expect(await stored(page)).toBeNull();
  });
});
