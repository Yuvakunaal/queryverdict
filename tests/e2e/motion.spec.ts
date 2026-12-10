// Motion (P-142), end to end on the production build. Most specs ask for reduced motion, so this one
// covers what animation changes: sections reveal, tallies reach their real values, the theme wipe
// lands on the chosen theme, the tab underline follows the selection, the copy icon turns into a
// check only after a real write, and reduced motion or Animations: Off draws everything still.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { APP, AXE_TAGS, WORKSPACE } from './helpers';

const tryDemo = (page: Page) => page.getByRole('button', { name: 'Try the demo' }).first();
const tallyShown = (page: Page) => page.locator('.lp-tally dd').evaluateAll((ds) => ds.map((d) => {
  // What is drawn: the animated number keeps a hidden copy of its final value for screen readers.
  const c = d.cloneNode(true) as Element;
  c.querySelectorAll('.sr-only').forEach((n) => n.remove());
  return c.textContent?.trim() ?? '';
}));

async function open(page: Page, url: string, reducedMotion: 'reduce' | 'no-preference', width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion, colorScheme: 'light' });
  await page.goto(url);
}
const problems = (page: Page) => {
  const found: string[] = [];
  page.on('pageerror', (e) => found.push(e.message));
  page.on('console', (m) => {
    if (/Content Security Policy|Uncaught|Maximum update depth/i.test(m.text())) found.push(m.text());
  });
  return found;
};

test.describe('motion on', () => {
  test('landing: sections appear as they are reached, tallies end on the real values, no errors', async ({ page, browserName }) => {
    const errors = problems(page);
    await open(page, APP, 'no-preference');
    await expect.poll(() => tallyShown(page)).toEqual(['8', '8', '+2', '−2']);
    const sections = page.locator('[data-reveal]');
    await expect(sections).toHaveCount(5);
    await expect(sections.last()).toHaveCSS('opacity', '0');
    for (let i = 0; i < 5; i++) {
      await sections.nth(i).scrollIntoViewIfNeeded();
      await page.mouse.wheel(0, 200);
      await expect(sections.nth(i)).toHaveCSS('opacity', '1');
    }
    if (browserName !== 'firefox') {
      // P-083: a full axe run crashes Playwright's Firefox content process.
      const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
      expect(r.violations.map((v) => `${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
    }
    expect(errors).toEqual([]);
  });

  test('the theme switch lands on the chosen theme, on the landing page and in the workspace', async ({ page }) => {
    const errors = problems(page);
    await open(page, APP, 'no-preference');
    const html = page.locator('html');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Open workspace' }).first().click();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(html).toHaveAttribute('data-theme', 'light');
    // At once, while the wipe is still running: the choice is already saved.
    await page.reload();
    await expect(html).toHaveAttribute('data-theme', 'light');
    expect(errors).toEqual([]);
  });

  test('the underline follows the selected tab, and the copy check appears only after a write', async ({ page, context, browserName }) => {
    if (browserName === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const errors = problems(page);
    await open(page, APP, 'no-preference');
    await tryDemo(page).click();
    await expect(page.getByRole('region', { name: 'About this example' })).toBeVisible({ timeout: 30_000 });
    const list = page.getByRole('tablist', { name: 'Output' });
    const offBy = () => list.evaluate((el) => {
      const t = el.querySelector('[role="tab"][aria-selected="true"]')!.getBoundingClientRect();
      const u = el.querySelector('.tab-indicator')!.getBoundingClientRect();
      return Math.round(Math.max(Math.abs(t.left - u.left), Math.abs(t.width - u.width), Math.abs(t.bottom - u.bottom)));
    });
    for (const name of ['Messages', 'Results', 'Checks', 'Verdict']) {
      await list.getByRole('tab', { name, exact: true }).click();
      await expect.poll(offBy, { message: name }).toBeLessThanOrEqual(1);
    }
    // The keyboard moves it the same way.
    await page.keyboard.press('ArrowLeft');
    await expect.poll(offBy).toBeLessThanOrEqual(1);
    await list.getByRole('tab', { name: 'Verdict', exact: true }).click();

    await page.getByRole('button', { name: 'Copy summary…' }).click();
    const copy = page.getByRole('dialog').getByRole('button', { name: 'Copy summary' });
    await expect(copy).not.toHaveAttribute('data-copied', '');
    if (browserName === 'chromium') {
      await copy.click();
      await expect(page.getByRole('dialog').getByRole('status')).toContainText('copied to the clipboard');
      await expect(copy).toHaveAttribute('data-copied', '');
      // The preview changed: the clipboard no longer holds what is shown.
      await page.getByRole('dialog').getByRole('checkbox', { name: 'SQL text' }).check();
      await expect(copy).not.toHaveAttribute('data-copied', '');
    }
    expect(errors).toEqual([]);
  });
});

test.describe('motion off', () => {
  test('with reduced motion the landing page is drawn still', async ({ page }) => {
    await open(page, APP, 'reduce');
    await expect(page.locator('.lp-tally dd')).toHaveText(['8', '8', '+2', '−2']);
    await expect(page.locator('[data-reveal]')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your query passed. Did your data?');
  });

  test('Settings → Animations → Off stills the app and is remembered', async ({ page }) => {
    await open(page, WORKSPACE, 'no-preference');
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('combobox', { name: 'Animations' }).selectOption('off');
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
    await page.locator('a.wordmark').click();
    await expect(page.locator('.lp-tally dd')).toHaveText(['8', '8', '+2', '−2']);
    await expect(page.locator('[data-reveal]')).toHaveCount(0);
  });
});
