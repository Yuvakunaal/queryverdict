// The workspace's diagrams (P-143), end to end on the production build: Query Flow, the row
// journey and the table map are drawn with their real connections, work with pointer and keyboard,
// stay readable (axe, both themes), load only when shown, and raise no page or policy errors.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { APP, AXE_TAGS, WORKSPACE } from './helpers';

const SHOTS = process.env.QV_SHOTS ?? '';
const status = (page: Page) => page.getByRole('status');
const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';

async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  for (const theme of ['light', 'dark'] as const) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    expect(r.violations.map((v) => `${label} ${theme}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label}-${theme}.png` });
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
}
const problems = (page: Page) => {
  const found: string[] = [];
  page.on('pageerror', (e) => found.push(e.message));
  page.on('console', (m) => {
    if (/Content Security Policy|Uncaught|Maximum update depth|React Flow/i.test(m.text())) found.push(m.text());
  });
  return found;
};
const graphFiles = (page: Page) => {
  const seen: string[] = [];
  page.on('request', (r) => {
    if (/\/assets\/reactflow-/.test(r.url())) seen.push(r.url());
  });
  return seen;
};
async function ready(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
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
}
const SETUP = [
  "CREATE TABLE orders AS SELECT * FROM (VALUES (1,10,100),(2,10,50),(3,NULL,30),(4,9,20)) t(order_id,customer_id,total)",
  'CREATE TABLE payments AS SELECT * FROM (VALUES (1,1,60),(2,1,40),(3,2,50)) t(payment_id,order_id,amount)',
];

test.describe('diagrams (production build)', () => {
  test('React Flow is downloaded only when a diagram is shown', async ({ page }) => {
    const files = graphFiles(page);
    await page.goto(APP);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await ready(page);
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect(status(page)).toHaveText(/^Demo loaded: /, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(status(page)).toHaveText(/^Verdict: /, { timeout: 30_000 });
    expect(files).toEqual([]);
    await page.getByRole('tab', { name: 'Query Flow' }).click();
    await expect(page.locator('.fl-node').first()).toBeVisible();
    expect(files.length).toBeGreaterThan(0);
  });

  test('Query Flow: four cards, three connections, keyboard, zoom and selection', async ({ page }) => {
    const errors = problems(page);
    await ready(page);
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect(status(page)).toHaveText(/^Demo loaded: /, { timeout: 30_000 });
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(status(page)).toHaveText(/^Verdict: /, { timeout: 30_000 });
    await page.getByRole('tab', { name: 'Query Flow' }).click();
    const canvas = page.getByRole('group', { name: 'Query Flow canvas' });
    await expect(canvas.locator('.fl-node')).toHaveCount(4);
    await expect(canvas.locator('.react-flow__edge')).toHaveCount(3);
    await expect(canvas.locator('.fl-edge-label')).toHaveCount(3);
    await expect(canvas.locator('.fl-edge-label').first()).toContainText('2 dropped');

    const left = canvas.locator('[data-node="left"]');
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ArrowRight');
    await expect(canvas.locator('[data-node="right"]')).toBeFocused();
    await page.keyboard.press('End');
    await expect(canvas.locator('[data-node="output"]')).toBeFocused();
    await expect(canvas.locator('[data-node="output"]')).toBeInViewport();
    await page.keyboard.press('Enter');
    await expect(canvas.locator('[data-node="output"]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(canvas.locator('[aria-pressed="true"]')).toHaveCount(0);

    const zoom = canvas.locator('.fl-zoom');
    await canvas.getByRole('button', { name: 'Reset zoom' }).click();
    await expect(zoom).toHaveText('100%');
    await canvas.getByRole('button', { name: 'Zoom in' }).click();
    await expect(zoom).toHaveText('120%');
    await canvas.focus();
    await page.keyboard.press('-');
    await expect(zoom).toHaveText('100%');
    await page.keyboard.press('f');
    for (const id of ['left', 'right', 'join', 'output']) await expect(canvas.locator(`[data-node="${id}"]`)).toBeInViewport();
    await axe(page, 'query-flow');
    expect(errors).toEqual([]);
  });

  test('row journey: branches as the query reads them; a step opens in the row flow', async ({ page }) => {
    const errors = problems(page);
    await ready(page);
    for (const s of SETUP) await run(page, s);
    await type(page, 'WITH paid AS (SELECT order_id, sum(amount) AS paid FROM payments GROUP BY order_id) SELECT o.order_id, p.paid FROM orders o LEFT JOIN paid p ON p.order_id = o.order_id WHERE o.total > 20');
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Checks' })).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    const journey = page.getByRole('region', { name: 'Row journey' });
    // SCAN payments → GROUP BY → READ paid, SCAN orders → LEFT JOIN → WHERE → RESULT.
    await expect(journey.locator('.ck-node')).toHaveCount(7, { timeout: 30_000 });
    await expect(journey.locator('.react-flow__edge')).toHaveCount(6);
    await expect(journey.getByRole('button', { name: /^LEFT JOIN.*reads .* and /i })).toBeVisible();
    for (const node of await journey.locator('.ck-node').all()) await expect(node).toBeInViewport();
    // Nothing inside a card is squeezed or cut off.
    // A plain selector: Playwright's Firefox crashes its page when a script runs through a role
    // locator here (a plain selector, clicks and keys all work), like the axe crash of P-083.
    expect(await page.locator('.ck-journey .ck-node').evaluateAll((ns) => ns.map((n) => [n.scrollHeight - n.clientHeight, n.querySelector<HTMLElement>('.ck-node-label')!.getBoundingClientRect().height / (n.getBoundingClientRect().height / (n as HTMLElement).offsetHeight)].map(Math.round)).filter(([over, label]) => over! > 1 || label! < 12))).toEqual([]);
    await journey.scrollIntoViewIfNeeded();
    await axe(page, 'row-journey');
    await journey.getByRole('button', { name: /^LEFT JOIN/i }).click();
    await expect(page.getByRole('tab', { name: /^Row flow/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.ck-step-head[aria-expanded="true"]')).toContainText('LEFT JOIN');
    expect(errors).toEqual([]);
  });

  test('likely relationships: a table map above the list, in the dialog at desktop and phone widths', async ({ page }) => {
    const errors = problems(page);
    await ready(page);
    for (const s of SETUP) await run(page, s);
    await page.getByRole('button', { name: 'Find likely relationships' }).click();
    const dialog = page.getByRole('dialog', { name: 'Likely relationships' });
    const map = dialog.getByRole('group', { name: /^Table map/ });
    await expect(map.locator('.rel-table')).toHaveCount(2, { timeout: 30_000 });
    await expect(map.locator('.react-flow__edge')).toHaveCount(1);
    await expect(map.locator('.fl-edge-label')).toContainText('-to-');
    for (const table of await map.locator('.rel-table').all()) await expect(table).toBeInViewport();
    await expect(dialog.locator('.rel-item')).toHaveCount(1);
    await axe(page, 'table-map');
    await page.setViewportSize({ width: 390, height: 800 });
    await expect(map).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
});
