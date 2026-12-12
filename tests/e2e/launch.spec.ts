// The launch pass (P-145) on the production build: what aggregate checks claim when HAVING and
// LIMIT run later, NaN and infinities in the grid and the profiler, and the homepage's broken
// revenue walkthrough (keyboard, narrow screen, reduced motion, the user's own worksheets).
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { APP, AXE_TAGS, WORKSPACE } from './helpers';

const status = (page: Page) => page.getByRole('status').first();
const guide = (page: Page) => page.getByRole('region', { name: 'Revenue example' });
const resultTable = (page: Page) => page.getByRole('table', { name: /Result of Run SQL/ });
const start = (page: Page) => page.getByRole('button', { name: 'Try the broken revenue query' });

async function axe(page: Page, browserName: string, label: string) {
  if (browserName === 'firefox') return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
async function ready(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(WORKSPACE);
  await expect(page.getByRole('status')).toHaveText('Engine ready', { timeout: 30_000 });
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

test('Checks never call a figure measured before HAVING or LIMIT the query total', async ({ page }) => {
  await ready(page);
  await run(page, "CREATE TABLE sold AS SELECT * FROM (VALUES (1,'East',100),(2,'West',20)) t(id,region,amount)");
  await run(page, 'CREATE TABLE paid_for AS SELECT * FROM (VALUES (1),(2),(2)) t(sale_id)');
  const base = 'SELECT s.region, sum(s.amount) AS revenue FROM sold s JOIN paid_for p ON p.sale_id = s.id GROUP BY s.region';
  for (const [clause, sql] of [['HAVING', `${base} HAVING sum(s.amount) > 50`], ['LIMIT', `${base} ORDER BY revenue DESC LIMIT 1`]] as const) {
    await run(page, sql);
    // What the query returns: East alone, 100.
    await expect(resultTable(page).locator('tbody tr')).toHaveCount(1);
    await expect(resultTable(page)).toContainText('East');
    await expect(resultTable(page)).toContainText('100');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    const ck = page.locator('section.ck');
    await page.getByRole('tab', { name: 'Checks' }).click();
    await expect(ck).toContainText('the joined rows give 140, each row once gives 120', { timeout: 30_000 });
    await expect(ck).toContainText(`${clause} is not applied to these figures`);
    await expect(ck).not.toContainText('the query gets');
    await page.getByRole('tab', { name: 'Results' }).click();
  }
});

test('NaN and infinities: engine order, min and max, finite-only sums with the number excluded', async ({ page }) => {
  await ready(page);
  await run(page, "CREATE TABLE odd AS SELECT CAST(v AS DOUBLE) AS x FROM (VALUES ('nan'),('5'),('inf'),(NULL),('-inf')) t(v)");
  await run(page, 'SELECT x FROM odd');
  const header = resultTable(page).getByRole('columnheader', { name: /x/ }).getByRole('button');
  await header.click();
  await expect(resultTable(page).locator('tbody td:last-child')).toHaveText([/-inf/, /5/, /^inf/, /nan/, /NULL/]);
  const stats = page.locator('.result-stats');
  await expect(stats).toContainText('min -inf, max nan');
  await expect(stats).toContainText('sum of finite values ≈ 5');
  await expect(stats).toContainText('3 NaN or infinite values excluded from sum and average');
  await page.getByRole('navigation', { name: 'Activity bar' }).getByRole('button', { name: 'Profiler', exact: true }).click();
  const view = page.getByRole('region', { name: 'Profiler' });
  await view.getByRole('button', { name: /^(Profile|Refresh)/ }).first().click();
  await view.getByRole('button', { name: /^x\b/ }).first().click();
  await expect(page.getByText('3 NaN or infinite values are excluded from the mean')).toBeVisible({ timeout: 30_000 });
});

test.describe('the broken revenue walkthrough', () => {
  test('shows its figures before any engine file is requested', async ({ page }) => {
    const wasm: string[] = [];
    page.on('request', (r) => {
      if (/\.wasm|worker/.test(r.url())) wasm.push(r.url());
    });
    await page.goto(APP);
    const card = page.getByRole('region', { name: /Or a revenue total that is wrong/ });
    await expect(card).toContainText('11,134');
    await expect(card).toContainText('9,004');
    await expect(start(page)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try the demo' }).first()).toBeVisible();
    await page.waitForLoadState('load');
    expect(wasm).toEqual([]);
    expect((await page.request.get(`${APP}favicon.svg`)).status()).toBe(200);
    expect((await page.request.get(`${APP}social-card.png`)).status()).toBe(200);
  });

  test('by keyboard: broken total, the duplicated purchases, the corrected total; own worksheets untouched', async ({ page, browserName }) => {
    await ready(page);
    await type(page, 'SELECT 1 AS mine');
    await page.goto(`${APP}#/`);
    await start(page).focus();
    await page.keyboard.press('Enter');
    await expect(guide(page)).toContainText('This result totals 11,134.00. The expected total is 9,004.00.', { timeout: 45_000 });
    await expect(resultTable(page)).toContainText('3802.00');
    const step = (name: string) => guide(page).getByRole('button', { name: new RegExp(name) });
    await guide(page).getByRole('button', { name: 'See the evidence in Query Checks' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('section.ck')).toContainText('sum(p.total) counts some purchases rows more than once', { timeout: 30_000 });
    await expect(page.locator('section.ck')).toContainText('the joined rows give 11134.00, each row once gives 9004.00');
    await step('Duplicated purchases').focus();
    await page.keyboard.press('Enter');
    await expect(guide(page)).toContainText('40 purchases have more than one payment row. Their values add up to 2,130.00', { timeout: 30_000 });
    await expect(step('Duplicated purchases')).toBeFocused();
    await axe(page, browserName, 'revenue duplicates');
    await step('Corrected query').focus();
    await page.keyboard.press('Space');
    await expect(guide(page)).toContainText('This result totals 9,004.00. It matches the expected total.', { timeout: 30_000 });
    await expect(step('Corrected query')).toHaveAttribute('aria-pressed', 'true');
    await expect(step('Corrected query')).toBeFocused();
    // One status region, and it says the total.
    await expect(page.getByRole('status')).toHaveCount(1);
    await expect(page.getByRole('status')).toHaveText(/It matches the expected total/);
    // Going back opens the same worksheet again instead of adding another.
    await step('Broken query').click();
    await expect(guide(page)).toContainText('This result totals 11,134.00', { timeout: 30_000 });
    const tabs = page.getByRole('toolbar', { name: 'Worksheets' });
    await expect(tabs.getByRole('button', { name: /^broken_revenue\.sql/ })).toHaveCount(1);
    await tabs.getByRole('button', { name: /^worksheet_1\.sql/ }).click();
    await expect(page.locator('#sql-editor-input')).toContainText('SELECT 1 AS mine');
    await expect(guide(page)).toHaveCount(0);
    await axe(page, browserName, 'revenue workspace');
  });

  test('at 320 px with reduced motion: the card and every step fit', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(APP);
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await sideways()).toBe(0);
    await start(page).click();
    await expect(guide(page)).toContainText('This result totals 11,134.00', { timeout: 45_000 });
    for (const name of ['Duplicated purchases', 'Corrected query']) {
      const button = guide(page).getByRole('button', { name: new RegExp(name) });
      await expect(button).toBeInViewport();
      await button.click();
    }
    await expect(guide(page)).toContainText('It matches the expected total.', { timeout: 30_000 });
    expect(await sideways()).toBe(0);
  });

  test('a failed engine download says so and Try again completes it', async ({ page, context }) => {
    await context.route('**/duckdb-*.wasm', (route) => route.abort());
    await page.goto(APP);
    await start(page).click();
    await expect(page.getByRole('heading', { name: 'Revenue example not opened' })).toBeVisible({ timeout: 45_000 });
    await context.unroute('**/duckdb-*.wasm');
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(guide(page)).toContainText('This result totals 11,134.00', { timeout: 45_000 });
  });
});
