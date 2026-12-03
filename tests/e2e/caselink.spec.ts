// CaseLink (P-139) end to end on the production build, served under its deployment base path.
// Every scenario opens the generated link or file in a FRESH browser context (another person's
// browser): successful SQL, dataset only, a failing query, a reproducible investigation, an
// oversized case shared as a file, privacy isolation (decoded independently), hostile input,
// a modified copy that leaves the original intact, a verified reduced case and a synthetic one.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { decodeFragment } from '../../src/core/cases/codec';
import { AXE_TAGS, WORKSPACE } from './helpers';

const status = (page: Page) => page.getByRole('status');
const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
async function ready(page: Page, url = WORKSPACE) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function run(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape');
  const before = await status(page).innerText();
  await page.getByRole('button', { name: 'Run SQL' }).click();
  // The status changes, unless this statement reports exactly what the previous one did.
  await expect.poll(() => status(page).innerText(), { timeout: 3_000 }).not.toBe(before).catch(() => undefined);
  await expect(status(page)).toHaveText(/executed|failed|Not run/i, { timeout: 30_000 });
  return status(page).innerText();
}
const share = (page: Page) => page.getByRole('dialog', { name: 'Share with CaseLink' });
async function openShare(page: Page, mode: 'Workspace' | 'Investigation' = 'Workspace') {
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(share(page)).toBeVisible();
  if (mode === 'Investigation') await share(page).getByRole('radio', { name: /^Investigation/ }).check({ force: true });
}
async function include(page: Page, table: string, choice: 'Not included' | 'Schema only' | 'All rows' | 'First rows…') {
  await share(page).getByRole('combobox', { name: `Include ${table}` }).selectOption({ label: choice });
}
/** Consents once the measured case is shown; returns the generated link. */
async function generate(page: Page, timeout = 30_000): Promise<string> {
  const d = share(page);
  const consent = d.getByRole('checkbox', { name: 'I reviewed what this case contains and want to share it' });
  await expect(consent).toBeEnabled({ timeout });
  await consent.check();
  await d.getByRole('button', { name: 'Generate CaseLink' }).click();
  const link = await d.getByRole('textbox', { name: /^CaseLink/ }).inputValue();
  expect(link).toMatch(/\/queryverdict\/#case=v1\.gz\.[A-Za-z0-9_-]+$/);
  return link;
}
/** Opens a link in a fresh context (another person's browser). */
async function recipient(browser: Browser, link: string): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(link);
  await expect(page.getByText('No SQL has been run. Your workspace has not been changed.')).toBeVisible({ timeout: 30_000 });
  return { ctx, page };
}
async function openCase(page: Page, reproduce = false) {
  const button = page.getByRole('button', { name: reproduce ? 'Open and reproduce' : 'Open in QueryVerdict' });
  await expect(button).toBeEnabled({ timeout: 30_000 }); // the engine is ready in this tab
  await button.click();
  await expect(page.getByRole('region', { name: 'Shared case' })).toBeVisible({ timeout: 30_000 });
}

test.describe('CaseLink (production build)', () => {
  test('1. successful SQL: data, query and result shared; the recipient previews, opens and re-runs it', async ({ page, browser }) => {
    await ready(page);
    await run(page, "CREATE TABLE sales AS SELECT * FROM (VALUES (1, 'North', 10.50::DECIMAL(10,2), NULL), (2, '', 20.00, 'x'), (3, 'Zürich 🦆', 30.25, '')) t(id, region, amount, note)");
    expect(await run(page, 'SELECT region, sum(amount) AS total FROM sales GROUP BY region ORDER BY region')).toMatch(/SQL executed · 3 rows/);
    await openShare(page);
    await share(page).getByLabel('Title').fill('Regional totals');
    await include(page, 'sales', 'All rows');
    await share(page).getByRole('checkbox', { name: 'The last result' }).check();
    await expect(share(page).getByText('Review the exact contents')).toBeVisible({ timeout: 30_000 });
    await share(page).getByText('Review the exact contents').click();
    await expect(share(page).getByRole('region', { name: 'Rows of sales' })).toContainText('Zürich 🦆');
    await axe(page, 'share dialog');
    const link = await generate(page);
    const r = await recipient(browser, link);
    await expect(r.page.getByRole('heading', { level: 1 })).toHaveText('Regional totals');
    await expect(r.page.getByText('sales', { exact: true }).first()).toBeVisible();
    await axe(r.page, 'case viewer');
    await openCase(r.page);
    expect(await run(r.page, 'SELECT region, sum(amount) AS total, count(note) AS notes, count(*) FILTER (WHERE note = \'\') AS empty_notes FROM sales GROUP BY region ORDER BY region')).toMatch(/SQL executed · 3 rows/);
    const grid = r.page.locator('.output-body');
    await expect(grid).toContainText('Zürich 🦆');
    await expect(grid).toContainText('30.25');
    // NULL and the empty string survived the trip separately.
    expect(await run(r.page, "SELECT count(*) FILTER (WHERE note IS NULL) AS nulls, count(*) FILTER (WHERE note = '') AS empties, typeof(amount) AS t FROM sales GROUP BY ALL")).toMatch(/1 row/);
    await expect(grid).toContainText('DECIMAL(10,2)');
    await r.ctx.close();
  });

  test('2. dataset only and 3. a failing query: shared and reproduced', async ({ page, browser }) => {
    await ready(page);
    await run(page, 'CREATE TABLE items AS SELECT range AS id FROM range(5)');
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT * FROM missing_table');
    await openShare(page);
    await include(page, 'items', 'All rows');
    const link = await generate(page);
    const r = await recipient(browser, link);
    await openCase(r.page);
    await expect(r.page.locator('#datasets-panel')).toContainText('items');
    expect(await run(r.page, 'SELECT * FROM missing_table')).toMatch(/Query failed: .*missing_table does not exist/);
    expect(await run(r.page, 'SELECT count(*) FROM items')).toMatch(/SQL executed · 1 row/);
    await expect(r.page.locator('.output-body')).toContainText('5');
    await r.ctx.close();
  });

  test('a second link pasted into a tab already showing a case is decoded (no endless Opening…)', async ({ page, browser }) => {
    await ready(page);
    const links: string[] = [];
    for (const title of ['First case', 'Second case']) {
      await openShare(page);
      await share(page).getByLabel('Title').fill(title);
      links.push(await generate(page));
      await share(page).getByRole('button', { name: 'Done' }).click();
      await expect(share(page)).toBeHidden();
    }
    const r = await recipient(browser, links[0] as string);
    await expect(r.page.getByRole('heading', { level: 1 })).toHaveText('First case');
    await r.page.goto(links[1] as string); // only the fragment changes: no reload
    await expect(r.page.getByRole('heading', { level: 1 })).toHaveText('Second case', { timeout: 30_000 });
    await r.ctx.close();
  });

  test('4. investigation: the recipient independently reproduces the reported evidence', async ({ page, browser }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect(status(page)).toHaveText(/^Demo loaded/, { timeout: 30_000 });
    await page.locator('#sql-editor-input').click();
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.locator('article.verdict .vd-summary')).toContainText('Expectation violated', { timeout: 30_000 });
    await page.getByRole('button', { name: 'Share investigation…' }).click();
    await expect(share(page).getByRole('radio', { name: /^Investigation/ })).toBeChecked();
    await expect(share(page).getByRole('combobox', { name: 'Include orders' })).toHaveValue('all');
    const link = await generate(page);
    const r = await recipient(browser, link);
    await expect(r.page.getByText('Not independently verified')).toBeVisible();
    await openCase(r.page, true);
    const repro = r.page.getByRole('dialog', { name: 'Reproduction' });
    await expect(repro).toContainText('Reproduced.', { timeout: 30_000 });
    await expect(repro.getByRole('row', { name: /Left rows multiplied/ })).toContainText('2');
    await axe(r.page, 'reproduction');
    await r.ctx.close();
  });

  test('5. oversized: no link, a .qvcase file instead; the file opens and restores the data', async ({ page, browser }) => {
    await ready(page);
    await run(page, 'CREATE TABLE big AS SELECT range AS id, md5(range::VARCHAR) AS h FROM range(20000)');
    await openShare(page);
    await include(page, 'big', 'All rows');
    const d = share(page);
    await expect(d.getByText(/Too long for a link/)).toBeVisible({ timeout: 30_000 });
    await d.getByRole('checkbox', { name: 'I reviewed what this case contains and want to share it' }).check();
    await expect(d.getByRole('button', { name: 'Generate CaseLink' })).toBeDisabled();
    const [download] = await Promise.all([page.waitForEvent('download'), d.getByRole('button', { name: /Export \.qvcase/ }).click()]);
    const file = await download.path();
    const ctx = await browser.newContext();
    const r = await ctx.newPage();
    await r.setViewportSize({ width: 1440, height: 900 });
    await r.goto(WORKSPACE);
    await expect(status(r)).toHaveText('Engine ready', { timeout: 30_000 });
    await r.locator('input[type=file][accept*=".qvcase"]').setInputFiles(file);
    await expect(r.getByText('No SQL has been run. Your workspace has not been changed.')).toBeVisible({ timeout: 30_000 });
    await openCase(r);
    expect(await run(r, 'SELECT count(*) AS n, count(DISTINCT h) AS d FROM big')).toMatch(/1 row/);
    await expect(r.locator('.output-body')).toContainText('20000');
    await ctx.close();
  });

  test('6. privacy: only the selected table and SQL are in the payload (decoded independently)', async ({ page }) => {
    await ready(page);
    await run(page, "CREATE TABLE public_t AS SELECT 1 AS a, 'shareable' AS v");
    await run(page, "CREATE TABLE secret_t AS SELECT 'TOP-SECRET-VALUE' AS s");
    // The secret SQL stays in its own worksheet, which is not selected; the shared one is harmless.
    await page.getByRole('button', { name: 'New worksheet' }).click();
    await page.locator('#sql-editor-input').click();
    await page.keyboard.insertText('SELECT * FROM public_t');
    await openShare(page);
    await expect(share(page).getByRole('checkbox', { name: 'worksheet_1.sql' })).not.toBeChecked();
    await include(page, 'public_t', 'All rows');
    const link = await generate(page);
    const decoded = await decodeFragment(link.slice(link.indexOf('#')));
    expect(decoded.header.datasets.map((d) => d.name)).toEqual(['public_t']);
    expect(decoded.blobs).toHaveLength(1);
    const text = JSON.stringify(decoded.header) + new TextDecoder().decode(decoded.blobs[0]);
    expect(text).not.toContain('secret_t');
    expect(text).not.toContain('TOP-SECRET-VALUE');
    expect(decoded.header.result).toBeNull();
    expect(decoded.header.expectations).toEqual([]);
  });

  test('7. hostile links are rejected: nothing runs, nothing reaches the network, the workspace stays', async ({ page }) => {
    await ready(page);
    await run(page, 'CREATE TABLE mine AS SELECT 42 AS x');
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    for (const bad of ['#case=v1.gz.not$valid', '#case=v1.gz.AAAA', '#case=v9.gz.AAAA', `#case=v1.gz.${'A'.repeat(70_000)}`]) {
      await page.goto(`${WORKSPACE.replace('#/workspace', '')}${bad}`);
      await expect(page.getByRole('heading', { name: /This case cannot be opened/ })).toBeVisible({ timeout: 20_000 });
    }
    await page.getByRole('button', { name: 'Go to the workspace' }).click();
    expect(await run(page, 'SELECT x FROM mine')).toMatch(/SQL executed · 1 row/);
    expect(requests.filter((u) => !u.startsWith(new URL(WORKSPACE).origin))).toEqual([]);
  });

  test('8. a modified copy gets its own link; the original link still opens the original', async ({ page, browser }) => {
    await ready(page);
    await run(page, 'CREATE TABLE t AS SELECT 1 AS v');
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT v FROM t -- original');
    await openShare(page);
    await include(page, 't', 'All rows');
    const original = await generate(page);
    const r = await recipient(browser, original);
    await openCase(r.page);
    await run(r.page, 'SELECT v + 1 AS v2 FROM t -- modified');
    await openShare(r.page);
    await include(r.page, 't', 'All rows');
    const modified = await generate(r.page);
    expect(modified).not.toBe(original);
    expect((await decodeFragment(modified.slice(modified.indexOf('#')))).header.queries[0]?.sql).toContain('-- modified');
    expect((await decodeFragment(original.slice(original.indexOf('#')))).header.queries[0]?.sql).toContain('-- original');
    await r.ctx.close();
  });

  test('9. reduced and 10. synthetic investigation: verified, small, and reproduced by the recipient', async ({ page, browser }) => {
    test.setTimeout(180_000);
    await ready(page);
    await run(page, 'CREATE TABLE orders AS SELECT range AS order_id, (range % 3000)::INTEGER AS customer_id, \'note \' || range AS note FROM range(6000)');
    await run(page, "CREATE TABLE customers AS SELECT range::INTEGER AS customer_id, 'region ' || (range % 7) AS region FROM range(2990) UNION ALL SELECT 5::INTEGER, 'duplicate'");
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT o.order_id, c.region FROM orders AS o INNER JOIN customers AS c ON o.customer_id = c.customer_id');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.locator('article.verdict .vd-summary')).toContainText(/Analysis/, { timeout: 60_000 });
    await page.getByRole('button', { name: 'Share investigation…' }).click();
    await share(page).getByRole('checkbox', { name: 'Reduce to the rows that show the problem' }).check();
    await share(page).getByRole('checkbox', { name: 'Replace values with synthetic ones' }).check();
    const link = await generate(page, 120_000);
    const decoded = await decodeFragment(link.slice(link.indexOf('#')));
    for (const d of decoded.header.datasets) {
      expect(d.data.kind === 'rows' && d.data.origin).toBe('reduced-redacted');
      expect(Number(d.data.kind === 'rows' ? d.data.rows : 0)).toBeLessThan(40);
    }
    expect(new TextDecoder().decode(decoded.blobs[0])).not.toContain('note 1');
    expect(decoded.header.investigation?.notes).toMatch(/reducer: reduced to the rows of/);
    const r = await recipient(browser, link);
    await openCase(r.page, true);
    await expect(r.page.getByRole('dialog', { name: 'Reproduction' })).toContainText('Reproduced.', { timeout: 60_000 });
    await r.ctx.close();
  });
});
