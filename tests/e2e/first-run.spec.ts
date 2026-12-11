// What a first visitor meets (P-144): a build made for a domain root, the engine download on the
// landing page's demo and its retry, the selected tab on a narrow screen, still scrolling with
// Animations off, and what the landing page says Analyze covers.
import { expect, test, type Page } from '@playwright/test';
import { APP, WORKSPACE } from './helpers';

/** The production build made with QV_BASE_PATH=/ (playwright.config.ts). */
const ROOT = 'http://127.0.0.1:4175/';
const status = (page: Page) => page.getByRole('status');
const tryDemo = (page: Page) => page.getByRole('button', { name: 'Try the demo' }).first();
const guide = (page: Page) => page.getByRole('region', { name: 'About this example' });
const failedResponses = (page: Page) => {
  const found: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400) found.push(`${r.status()} ${r.url()}`);
  });
  return found;
};

test.describe('served at a domain root', () => {
  test('the home page loads its files and the demo reaches its evidence', async ({ page }) => {
    const failed = failedResponses(page);
    await page.goto(ROOT);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
    await tryDemo(page).click();
    await expect(page.locator('article.verdict .vd-summary')).toContainText('Expectation violated', { timeout: 30_000 });
    expect(failed).toEqual([]);
  });

  test('a direct workspace link starts the engine, with its extensions, and runs SQL', async ({ page }) => {
    const failed = failedResponses(page);
    await page.goto(`${ROOT}#/workspace`);
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await page.locator('#sql-editor-input').click();
    await page.keyboard.insertText('SELECT 41 + 1 AS answer');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Run SQL' }).click();
    await expect(page.getByRole('table', { name: /Result of Run SQL/ })).toContainText('42', { timeout: 30_000 });
    expect(failed).toEqual([]);
  });
});

test.describe('the engine download', () => {
  const ENGINE = '**/duckdb-*.wasm';

  test('is shown while the demo waits for it, and the demo then completes', async ({ page, context }) => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await context.route(ENGINE, async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(APP);
    await tryDemo(page).click();
    const notice = page.getByRole('region', { name: 'Loading the demo' });
    await expect(notice).toContainText('the DuckDB engine');
    await expect(notice.getByRole('progressbar', { name: 'DuckDB engine download' })).toBeVisible();
    release();
    await expect(guide(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('progressbar', { name: 'DuckDB engine download' })).toHaveCount(0);
  });

  test('that fails says so, and Load demo again downloads it again', async ({ page, context }) => {
    await context.route(ENGINE, (route) => route.abort());
    await page.goto(APP);
    await tryDemo(page).click();
    const again = page.getByRole('button', { name: 'Load demo again' });
    await expect(again).toBeVisible({ timeout: 45_000 });
    await expect(page.getByRole('heading', { name: 'Demo not loaded' })).toBeVisible();
    await context.unroute(ENGINE);
    await again.click();
    await expect(guide(page)).toBeVisible({ timeout: 45_000 });
  });
});

for (const width of [320, 390]) {
  test(`at ${width} px the tab the app switches to is visible, and focus stays off it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(APP);
    await tryDemo(page).click();
    await expect(guide(page)).toBeVisible({ timeout: 30_000 });
    await guide(page).getByRole('button', { name: /^Query Checks/ }).click();
    const views = page.getByRole('tablist', { name: 'Workspace view' });
    const tab = views.getByRole('tab', { name: 'Checks' });
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    const strip = (await views.boundingBox())!;
    await expect.poll(async () => {
      const box = (await tab.boundingBox())!;
      return box.x >= strip.x - 1 && box.x + box.width <= strip.x + strip.width + 1 && box.x + box.width <= width + 1;
    }).toBe(true);
    await expect(tab).not.toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

test('Animations: Off also stops the landing page gliding to a section', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(WORKSPACE);
  const behaviour = () => page.evaluate(() => getComputedStyle(document.documentElement).scrollBehavior);
  await page.locator('.wordmark').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
  expect(await behaviour()).toBe('smooth');
  await page.getByRole('button', { name: 'Open workspace' }).first().click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByLabel('Animations').selectOption('off');
  await page.keyboard.press('Escape');
  await page.locator('.wordmark').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
  expect(await behaviour()).toBe('auto');
});

test('the landing page says what Join Verdict and Query Checks each cover, down to 320 px', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(APP);
  const section = page.getByRole('region', { name: 'Supported SQL' });
  await expect(section.getByRole('heading', { level: 3 })).toHaveText(['Join Verdict', 'Query Checks']);
  await expect(section).toContainText('unsupported by Join Verdict');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
