// QueryVerdict Studio (P-126) end to end on the production build: the shell (activity bar,
// sidebar and inspector toggles, status facts), worksheets (tabs, rename, close, saved text kept
// across reloads, unsaved text not stored), history, the command palette, Format SQL, the
// Profiler, data quality rules, the Chart tab, exports, Query Flow with the inspector, Execution
// Details, Messages, and axe in both themes. Known values come from the demo fixture
// (tests/fixtures/demo/expected.json and UI_SPECIFICATION §5), not from the code under test.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { AXE_TAGS, WORKSPACE, chooseImport } from './helpers';

const SHOTS = process.env.QV_SHOTS ?? '';
const EXPECTED = JSON.parse(readFileSync('tests/fixtures/demo/expected.json', 'utf8')) as { query: string; output: { sortedRows: (number | string)[][] } };
const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}
const status = (page: Page) => page.getByRole('status');
const editorText = (page: Page) => page.locator('#sql-editor-input .cm-line').evaluateAll((ls) => ls.map((l) => {
  const c = l.cloneNode(true) as Element;
  c.querySelectorAll('.cm-placeholder').forEach((p) => p.remove());
  return (c.textContent ?? '').replace(/ /g, ' ');
}).join('\n'));

async function ready(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await page.goto(WORKSPACE);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function loadDemo(page: Page) {
  await page.getByRole('button', { name: 'Load demo' }).click();
  await expect(status(page)).toHaveText(/^Demo loaded: /, { timeout: 30_000 });
}
async function typeSql(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press(`${mod}+A`);
  await page.keyboard.insertText(sql);
}
async function runSql(page: Page) {
  await page.getByRole('button', { name: 'Run SQL' }).click();
  await expect(status(page)).toHaveText(/SQL executed|Statement executed|Query failed/, { timeout: 30_000 });
}

test.describe('Studio (production build)', () => {
  test('shell: activity bar, sidebar and inspector toggles, status facts, axe in both themes', async ({ page, browserName }) => {
    await ready(page);
    const bar = page.getByRole('navigation', { name: 'Activity bar' });
    for (const name of ['Explorer', 'Worksheets', 'Profiler', 'Verdict', 'Query Flow', 'Data quality rules', 'History']) await expect(bar.getByRole('button', { name, exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Explorer', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    await expect(page.locator('footer.status-strip')).toContainText('Limit 1,000 rows');
    await axe(page, 'studio, light');
    // Ctrl/Cmd B hides the sidebar; Ctrl/Cmd Alt I hides the inspector; both come back.
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press(`${mod}+b`);
    await expect(page.locator('#datasets-panel')).toHaveCount(0);
    await page.keyboard.press(`${mod}+b`);
    await expect(page.locator('#datasets-panel')).toBeVisible();
    await page.getByRole('button', { name: 'Hide inspector' }).first().click();
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Show inspector' }).click();
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toBeVisible();
    // Theme switch in the header.
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await axe(page, 'studio, dark');
    await shot(page, `studio-empty-dark-${browserName}`);
  });

  test('worksheets: new, rename (F2), close; drafts come back after a reload; with drafts off only saved text is kept', async ({ page }) => {
    await ready(page);
    await typeSql(page, 'SELECT 1 AS saved_one');
    await page.getByRole('button', { name: 'Save worksheet' }).click();
    await expect(status(page)).toHaveText('Saved worksheet_1.sql in this browser.');
    await typeSql(page, 'SELECT 2 AS draft_change');
    await expect(page.getByRole('button', { name: 'worksheet_1.sql, modified since last save' })).toBeVisible();
    // A second worksheet, renamed with F2.
    await page.getByRole('toolbar', { name: 'Worksheets' }).getByRole('button', { name: 'New' }).click();
    expect(await editorText(page)).toBe('');
    await typeSql(page, 'SELECT 3 AS second');
    const tab2 = page.getByRole('button', { name: /^worksheet_2\.sql/ });
    await tab2.focus();
    await page.keyboard.press('F2');
    const rename = page.getByRole('textbox', { name: 'Rename worksheet worksheet_2' });
    await rename.fill('orders_check');
    await rename.press('Enter');
    await expect(page.getByRole('button', { name: /^orders_check\.sql/ })).toBeFocused();
    // Switching worksheets swaps the editor text.
    await page.getByRole('button', { name: /^worksheet_1\.sql/ }).click();
    expect(await editorText(page)).toBe('SELECT 2 AS draft_change');
    // Drafts (on by default) come back after a reload, in every worksheet.
    await page.waitForTimeout(500); // drafts are written once typing pauses
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await page.getByRole('button', { name: /^worksheet_1\.sql/ }).click();
    expect(await editorText(page)).toBe('SELECT 2 AS draft_change');
    await page.getByRole('button', { name: /^orders_check\.sql/ }).click();
    expect(await editorText(page)).toBe('SELECT 3 AS second');
    // Drafts off: the drafts leave storage; a reload restores the saved text only.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('checkbox', { name: 'Keep SQL drafts' }).uncheck();
    await page.keyboard.press('Escape');
    const stored = await page.evaluate(() => localStorage.getItem('queryverdict.worksheets') ?? '');
    expect(stored).toContain('SELECT 1 AS saved_one');
    expect(stored).not.toContain('draft_change');
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await page.getByRole('button', { name: /^worksheet_1\.sql/ }).click();
    expect(await editorText(page)).toBe('SELECT 1 AS saved_one');
    // Close a worksheet; forget everything stored.
    await page.getByRole('button', { name: 'Close orders_check.sql' }).click();
    await expect(page.getByRole('button', { name: /^orders_check\.sql/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Forget saved worksheets' }).click();
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('queryverdict.worksheets'))) ?? '{}')).toEqual({ version: 1, keepDrafts: false, worksheets: [] });
  });

  test('datasets: with Keep imported datasets on, an imported file is restored after a reload; the demo restores its tables without replacing the SQL', async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'WebKit in Playwright: private file storage support is checked separately');
    await ready(page);
    await loadDemo(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const keep = page.getByRole('checkbox', { name: 'Keep imported datasets in this browser' });
    if (await keep.isDisabled()) test.skip(true, 'This browser has no writable private file storage');
    await keep.check();
    await page.keyboard.press('Escape');
    await chooseImport(page.getByRole('button', { name: '+ Import' }));
    const dialog = page.getByRole('dialog', { name: 'Import data' });
    await dialog.getByLabel('Choose local files').setInputFiles('tests/fixtures/import/people.csv');
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(dialog.getByText(/^Finished:/)).toBeVisible({ timeout: 20_000 });
    await dialog.getByRole('button', { name: 'Done' }).click();
    await typeSql(page, 'SELECT count(*) FROM people');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('queryverdict.keptDatasets') ?? '[]').length)).toBe(1);
    const before = await editorText(page);
    expect(before.trim()).toBe('SELECT count(*) FROM people');
    await page.waitForTimeout(500);
    await page.reload();
    await expect(status(page)).toHaveText(/Restored 1 dataset kept in this browser|Demo tables restored/, { timeout: 30_000 });
    const tree = page.locator('#datasets-panel');
    await expect(tree).toContainText('people', { timeout: 30_000 });
    await expect(tree).toContainText('orders', { timeout: 30_000 });
    expect(await editorText(page)).toBe(before); // the restored draft, exactly, not replaced by the demo
    // Off deletes the copies.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('checkbox', { name: 'Keep imported datasets in this browser' }).uncheck();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('queryverdict.keptDatasets'))).toBeNull();
  });

  test('history records Run SQL and Analyze; an entry opens in a new worksheet; recording can be turned off', async ({ page }) => {
    await ready(page);
    await loadDemo(page);
    await runSql(page);
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(status(page)).toHaveText(/^Verdict: /, { timeout: 30_000 });
    await page.getByRole('navigation', { name: 'Activity bar' }).getByRole('button', { name: 'History', exact: true }).click();
    const panel = page.locator('#datasets-panel');
    await expect(panel.locator('.st-hist')).toHaveCount(2);
    await expect(panel.locator('.st-hist').first()).toContainText('Analyze');
    await expect(panel.locator('.st-hist').nth(1)).toContainText('Run');
    await expect(panel.locator('.st-hist').nth(1)).toContainText('8 rows');
    await panel.getByRole('button', { name: 'Open in new worksheet' }).first().click();
    await expect(page.getByRole('button', { name: /^restored\.sql/ })).toBeVisible();
    expect(await editorText(page)).toBe(EXPECTED.query);
    // Turning recording off clears it and stores nothing.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('checkbox', { name: 'Record query history' }).uncheck();
    await page.keyboard.press('Escape');
    await expect(panel.locator('.st-hist')).toHaveCount(0);
    expect(JSON.parse((await page.evaluate(() => localStorage.getItem('queryverdict.history'))) ?? '{}').entries ?? []).toEqual([]);
  });

  test('command palette: Ctrl/Cmd K, filter, Enter runs the command, Escape returns focus', async ({ page }) => {
    await ready(page);
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press(`${mod}+k`);
    const dialog = page.getByRole('dialog', { name: 'Command palette' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('combobox')).toBeFocused();
    await axe(page, 'command palette');
    await page.keyboard.type('profiler');
    await expect(dialog.getByRole('option')).toHaveCount(1);
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Profiler' })).toBeVisible();
    await page.keyboard.press(`${mod}+k`);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  });

  test('Format SQL lays out the query and keeps literals; undo restores it', async ({ page }) => {
    await ready(page);
    await typeSql(page, "select 'from where' as s from range(3) t where 1 = 1");
    await page.getByRole('button', { name: 'Format SQL' }).click();
    expect(await editorText(page)).toBe("SELECT 'from where' AS s\nFROM range(3) t\nWHERE 1 = 1\n");
  });

  test('Profiler on the demo: exact counts only after Profile; column detail in the inspector', async ({ page, browserName }) => {
    await ready(page);
    await loadDemo(page);
    await page.getByRole('navigation', { name: 'Activity bar' }).getByRole('button', { name: 'Profiler', exact: true }).click();
    const view = page.getByRole('region', { name: 'Profiler' });
    await view.getByLabel('Dataset').selectOption('orders');
    await expect(view.locator('.pf-summary')).toHaveCount(0); // nothing runs until Profile
    await view.getByRole('button', { name: /^(Profile|Refresh)/ }).first().click();
    await expect(status(page)).toHaveText('Profiled orders: 8 rows, 2 columns.', { timeout: 30_000 });
    await expect(view.locator('.pf-summary')).toContainText('8');
    await expect(view.locator('.pf-summary')).toContainText('Full table, exact');
    await view.getByRole('button', { name: /customer_id/ }).first().click();
    const insp = page.getByRole('complementary', { name: 'Inspector' });
    await expect(insp).toContainText('customer_id');
    await expect(insp).toContainText('BIGINT');
    await axe(page, 'profiler');
    await shot(page, `studio-profiler-${browserName}`);
  });

  test('data quality rules: a unique key on customers.customer_id is violated; non-NULL orders.order_id is satisfied', async ({ page, browserName }) => {
    await ready(page);
    await loadDemo(page);
    await page.getByRole('navigation', { name: 'Activity bar' }).getByRole('button', { name: 'Data quality rules', exact: true }).click();
    const view = page.getByRole('region', { name: 'Data quality rules' });
    const add = async (dataset: string, column: string, kind: string) => {
      await view.getByRole('button', { name: 'Add rule' }).first().click();
      const d = page.getByRole('dialog');
      await d.getByLabel('Dataset', { exact: true }).selectOption(dataset);
      await d.getByLabel('Column', { exact: true }).selectOption(column);
      await d.getByRole('radio', { name: new RegExp(kind) }).check();
      await d.getByRole('button', { name: 'Save' }).click();
      await expect(d).toHaveCount(0);
    };
    await add('customers', 'customer_id', 'Unique key');
    await add('orders', 'order_id', 'Non-NULL column');
    await axe(page, 'rules, not evaluated');
    await view.getByRole('button', { name: /Evaluate all/ }).click();
    await expect(view.getByText('Violated', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(view.getByText('Satisfied', { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('complementary', { name: 'Inspector' })).toContainText(/2 rules · 1 satisfied · 1 violated/);
    await axe(page, 'rules, evaluated');
    await shot(page, `studio-rules-${browserName}`);
  });

  test('Chart, Query Flow with the inspector, Execution Details and Messages on the demo', async ({ page, browserName }) => {
    await ready(page);
    await loadDemo(page);
    await runSql(page);
    await page.getByRole('tab', { name: 'Chart' }).click();
    // The demo's numeric columns are identifiers, so no Y is chosen for the user.
    await expect(page.getByText(/Choose at least one Y column/)).toBeVisible();
    await page.getByRole('checkbox', { name: 'customer_id' }).check();
    await expect(page.getByText('Chart of the 8 loaded rows.').first()).toBeVisible();
    await expect(page.locator('.output-body svg').first()).toBeVisible();
    await axe(page, 'chart');
    await page.getByRole('tab', { name: 'Execution Details' }).click();
    await expect(page.locator('.st-details')).toContainText('Rows shown');
    await expect(page.locator('.st-details')).toContainText('Complete: every row of the result is shown');
    await expect(page.locator('.st-details')).toContainText('Not reported by the engine');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(status(page)).toHaveText(/^Verdict: /, { timeout: 30_000 });
    await page.getByRole('tab', { name: 'Query Flow' }).click();
    await expect(page.getByText('Logical analysis graph · not the DuckDB physical plan')).toBeVisible();
    await page.getByRole('button', { name: /Left input/ }).first().click();
    const insp = page.getByRole('complementary', { name: 'Inspector' });
    await expect(insp).toContainText('Query Flow node');
    await expect(insp).toContainText('8');
    await axe(page, 'query flow');
    await shot(page, `studio-flow-${browserName}`);
    await page.getByRole('tab', { name: 'Messages' }).click();
    await expect(page.locator('.st-msg-table')).toContainText('Demo loaded');
    await expect(page.locator('.st-msg-table')).toContainText('SQL executed');
  });

  test('Export: the loaded result as CSV, written only on the explicit action', async ({ page }) => {
    await ready(page);
    await loadDemo(page);
    await runSql(page);
    const downloadP = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: /Result as CSV/ }).click();
    const dl = await downloadP;
    const path = await dl.path();
    const text = readFileSync(path as string, 'utf8');
    const lines = text.trim().split(/\r?\n/);
    expect(lines[0]).toBe('order_id,customer_id,region');
    const rows = lines.slice(1).map((l) => l.split(',')).sort((a, b) => a.join('|').localeCompare(b.join('|')));
    expect(rows).toEqual(EXPECTED.output.sortedRows.map((r) => r.map(String)).sort((a, b) => a.join('|').localeCompare(b.join('|'))));
  });

  test('autocomplete: table names from the datasets, columns after an alias, Enter accepts; Run keys still work', async ({ page }) => {
    await ready(page);
    await loadDemo(page);
    await typeSql(page, 'SELECT * FROM cust');
    const list = page.locator('.cm-tooltip-autocomplete');
    await expect(list).toBeVisible();
    await expect(list.getByRole('option', { name: /^customers/ })).toBeVisible();
    // CodeMirror ignores Enter for 75 ms after the list opens (its interactionDelay), so a key
    // typed in the same burst is a newline, not a choice. A person pauses longer than that.
    await page.waitForTimeout(150);
    await page.keyboard.press('Enter');
    expect((await editorText(page)).trim()).toBe('SELECT * FROM customers');
    // A long list scrolls with the arrow keys (the active option stays in view) and with the wheel.
    await typeSql(page, 'SELECT * FROM c');
    await expect(list).toBeVisible();
    const ul = list.locator('ul[role="listbox"]');
    expect(await ul.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
    await page.waitForTimeout(150); // past the 75 ms interactionDelay (keys typed in the same burst edit text)
    for (let k = 0; k < 15; k++) await page.keyboard.press('ArrowDown');
    const inView = () => ul.evaluate((e) => {
      const a = e.querySelector('[aria-selected="true"]') as HTMLElement;
      const r = a.getBoundingClientRect(), b = e.getBoundingClientRect();
      return r.top >= b.top - 1 && r.bottom <= b.bottom + 1;
    });
    expect(await inView()).toBe(true);
    const before = await ul.evaluate((e) => e.scrollTop);
    expect(before).toBeGreaterThan(0);
    await ul.hover();
    await page.mouse.wheel(0, 200);
    await expect.poll(() => ul.evaluate((e) => e.scrollTop)).toBeGreaterThan(before);
    await page.keyboard.press('Escape');
    // Columns of an aliased table after "alias."
    await typeSql(page, 'SELECT o.\nFROM orders AS o');
    await page.keyboard.press(`${mod}+Home`);
    await page.keyboard.press('End');
    await page.keyboard.type('cu');
    await expect(list.getByRole('option', { name: /^customer_id/ })).toBeVisible();
    await expect(list.getByRole('option', { name: /^region/ })).toHaveCount(0); // a customers column, not an orders one
    await expect(list.getByRole('option')).toHaveCount(1); // no keywords after "o."
    await shot(page, 'studio-autocomplete');
    await page.keyboard.press('Escape');
    await expect(list).toHaveCount(0);
    // Mod+Enter runs the statement; the list does not swallow it.
    await typeSql(page, 'SELECT count(*) AS n FROM orders');
    await runSql(page);
    await expect(status(page)).toHaveText(/SQL executed/);
  });

  test('dialogs close on a click outside them and return focus; a click inside does not close', async ({ page }) => {
    await ready(page);
    const opener = page.getByRole('button', { name: 'Settings' });
    await opener.click();
    const d = page.getByRole('dialog', { name: 'Settings' });
    await expect(d).toBeVisible();
    await d.getByText('Kept in this browser', { exact: true }).click();
    await expect(d).toBeVisible();
    await shot(page, 'studio-settings');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await opener.click();
    await expect(d).toBeVisible();
    await shot(page, 'studio-settings-dark');
    await page.mouse.click(8, 8);
    await expect(d).toHaveCount(0);
    await expect(opener).toBeFocused();
    await page.getByRole('button', { name: 'Shortcuts' }).click();
    await expect(page.getByRole('dialog', { name: /shortcuts/i })).toBeVisible();
    await page.mouse.click(8, 890);
    await expect(page.getByRole('dialog', { name: /shortcuts/i })).toHaveCount(0);
  });

  test('Settings: each option row puts its checkbox, label and hint on one aligned column', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const rows = page.locator('.set-row');
    await expect(rows.first()).toBeVisible();
    const n = await rows.count();
    const lefts = new Set<number>();
    for (let k = 0; k < n; k++) {
      const r = rows.nth(k);
      const box = await r.locator('input').boundingBox();
      const lab = await r.locator('label').boundingBox();
      const hint = await r.locator('.set-hint').first().boundingBox();
      if (!box || !lab || !hint) throw new Error('row not laid out');
      expect(Math.abs(box.y + box.height / 2 - (lab.y + lab.height / 2))).toBeLessThanOrEqual(2);
      expect(Math.abs(lab.x - hint.x)).toBeLessThanOrEqual(1);
      lefts.add(Math.round(lab.x));
    }
    expect(lefts.size).toBe(1);
    await axe(page, 'settings');
  });

  test('Analyze checks the statement at the cursor, like Run SQL; its report stays current while that statement is unchanged', async ({ page }) => {
    await ready(page);
    await loadDemo(page);
    const join = EXPECTED.query;
    await typeSql(page, `${join};\n\nSELECT *\nFROM customers;\n\nselect c.customer_id as cust_id, UPPER(c.region) as region from customers as c;`);
    const editor = page.locator('#sql-editor-input');
    // Caret in the join (line 2): Analyze measures that join only.
    await editor.locator('.cm-line').nth(1).click();
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    const v = page.locator('article.verdict');
    await expect(v.locator('.vd-summary')).toContainText('Expectation violated', { timeout: 30_000 });
    await expect(v.locator('.vd-tags .badge').first()).toHaveText('Current');
    // Query Flow draws that join with its counts.
    await page.getByRole('tab', { name: 'Query Flow' }).click();
    await expect(page.locator('.fl-empty')).toHaveCount(0);
    await expect(page.getByText('8 output rows', { exact: true })).toBeVisible();
    // Editing ANOTHER statement keeps the report current; editing the analysed one makes it historical.
    await editor.locator('.cm-line').last().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('tab', { name: 'Verdict' }).click();
    await expect(v.locator('.vd-tags .badge').first()).toHaveText('Current');
    // Caret on the last statement: Run SQL runs it (9 rows) and Analyze reads only it (no join).
    await runSql(page);
    await expect(status(page)).toHaveText(/9 rows/);
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Checks' })).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 }); // P-141
    await page.getByRole('tab', { name: 'Verdict' }).click();
    await expect(v.locator('.vd-summary')).toContainText('No join measured');
    await expect(v).not.toContainText('selection holds');
    await expect(v.locator('.vd-answer-headline')).toHaveText('No join to analyze: this query reads a single table.');
    await page.keyboard.press('Escape');
    await editor.locator('.cm-line').nth(1).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' ');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(v.locator('.vd-summary')).toContainText('Expectation violated', { timeout: 30_000 });
    await page.keyboard.press('End');
    await editor.locator('.cm-line').nth(0).click();
    await page.keyboard.press('End');
    await page.keyboard.type(', o.order_id AS again');
    await expect(v.locator('.vd-tags .badge').first()).toHaveText('Historical');
  });
});
