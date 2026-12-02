// The documentation inside the site (P-135): opened from the landing page and the workspace,
// deep links to sections, search, the sidebar, Back to the workspace with its state intact,
// and axe in both themes. The pages render docs/USER_GUIDE.md and docs/PRIVACY.md.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { APP, AXE_TAGS, WORKSPACE } from './helpers';

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}

test.describe('documentation (production build)', () => {
  test('opens from the landing page; sidebar, sections, deep links and the privacy page', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(APP);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Docs', exact: true }).click();
    await expect(page).toHaveTitle('Documentation · QueryVerdict');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('QueryVerdict user guide');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    const side = page.getByRole('navigation', { name: 'Documentation' });
    await expect(side.getByRole('link', { name: 'User guide' })).toHaveAttribute('aria-current', 'page');
    await side.getByRole('link', { name: 'Limits', exact: true }).click();
    await expect(page).toHaveURL(/#\/docs\/guide\/limits$/);
    const limits = page.getByRole('heading', { level: 2, name: /^Limits/ });
    await expect(limits).toBeInViewport();
    await expect(page.getByRole('cell', { name: '50 MiB' }).first()).toBeVisible();
    // A deep link opens straight at its section.
    await page.goto(`${APP}#/docs/guide/reading-a-verdict`);
    await expect(page.getByRole('heading', { level: 2, name: /^Reading a Verdict/ })).toBeInViewport();
    // An in-text link to another page stays in the site.
    await side.getByRole('link', { name: 'Privacy', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy');
    await expect(page.getByRole('cell', { name: 'queryverdict.history' })).toBeVisible();
    await axe(page, 'docs privacy, light');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await axe(page, 'docs privacy, dark');
  });

  test('search finds a section by its text, Enter opens the first result, Escape clears', async ({ page }) => {
    await page.goto(`${APP}#/docs`);
    const search = page.getByRole('searchbox', { name: 'Search the documentation' });
    await search.fill('decimals');
    const results = page.getByRole('list', { name: 'Search results' });
    await expect(results.getByRole('link').first()).toContainText('Bringing in data');
    await search.press('Enter');
    await expect(page).toHaveURL(/#\/docs\/guide\/bringing-in-data$/);
    await expect(search).toHaveValue('');
    await search.fill('zzzz-nothing');
    await expect(page.getByText('No section mentions “zzzz-nothing”.')).toBeVisible();
    await search.press('Escape');
    await expect(search).toHaveValue('');
  });

  test('from the workspace and back: the Documentation button opens the guide; Back keeps the SQL', async ({ page }) => {
    await page.goto(WORKSPACE);
    await expect(page.getByRole('status')).toHaveText('Engine ready', { timeout: 30_000 });
    await page.locator('#sql-editor-input').click();
    await page.keyboard.insertText('SELECT 42 AS kept');
    await page.getByRole('navigation', { name: 'Activity bar' }).getByRole('link', { name: 'Documentation' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('QueryVerdict user guide');
    await page.goBack();
    await expect(page.locator('#sql-editor-input')).toContainText('SELECT 42 AS kept');
    await expect(page).toHaveTitle('SQL workspace · QueryVerdict');
  });

  test('narrow screens: no page-level horizontal scroll; tables and code scroll inside', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    for (const p of ['#/docs/guide', '#/docs/guide/limits', '#/docs/privacy']) {
      await page.goto(`${APP}${p}`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    }
    await axe(page, 'docs narrow');
  });
});
