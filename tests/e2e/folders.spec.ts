// Folders (P-136) end to end on the production build: create, activate, strict isolation in both
// directions (unqualified and qualified names, Analyze too), the missing-table hint, suggestions
// limited to the active folder, delete, names kept across a reload, kept datasets restored into
// their own folder, and axe in both themes.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AXE_TAGS, WORKSPACE, chooseImport } from './helpers';

const isFirefox = (page: Page) => page.context().browser()?.browserType().name() === 'firefox';
const status = (page: Page) => page.getByRole('status');
async function axe(page: Page, label: string) {
  if (isFirefox(page)) return; // P-083
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
  expect(r.violations.map((v) => `${label}: ${v.id} ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
}
async function ready(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('about:blank');
  await page.goto(WORKSPACE);
  await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
}
async function run(page: Page, sql: string) {
  await page.locator('#sql-editor-input').click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText(sql);
  await page.keyboard.press('Escape'); // close any suggestion list
  const before = await status(page).innerText();
  await page.getByRole('button', { name: 'Run SQL' }).click();
  // Wait for this run's own outcome (the status may still show the previous one for a moment).
  await expect.poll(() => status(page).innerText(), { timeout: 30_000 }).not.toBe(before);
  await expect(status(page)).toHaveText(/executed|failed|Not run/i, { timeout: 30_000 });
  return status(page).innerText();
}
async function newFolder(page: Page, name: string, activate = true) {
  await chooseImport(page.getByRole('button', { name: '+ Import' }), 'New folder…');
  const d = page.getByRole('dialog', { name: 'New folder' });
  await d.getByLabel('Folder name').fill(name);
  if (!activate) await d.getByRole('checkbox', { name: 'Make it the active folder' }).uncheck();
  await d.getByRole('button', { name: 'Create folder' }).click();
  await expect(d).toHaveCount(0);
}
const folderRadio = (page: Page, name: string | RegExp) => page.getByRole('radio', { name });
async function activate(page: Page, name: string | RegExp) {
  await folderRadio(page, name).check({ force: true });
  await expect(folderRadio(page, name)).toBeChecked();
}

test.describe('Folders (production build)', () => {
  test('strict isolation: unqualified and qualified names, both directions; Default is shown as Default', async ({ page }) => {
    await ready(page);
    await expect(folderRadio(page, /^Default/)).toBeChecked();
    await run(page, 'CREATE TABLE base AS SELECT 1 AS id');
    await newFolder(page, 'sales');
    await expect(folderRadio(page, /^sales/)).toBeChecked();
    await expect(page.locator('.fd-in')).toContainText('Tables in sales');
    // From sales: the Default table is unreachable, by any name.
    expect(await run(page, 'SELECT * FROM base')).toMatch(/does not exist.*base is in the folder Default; activate it/s);
    expect(await run(page, 'SELECT * FROM default_folder.base')).toMatch(/Not run: default_folder\.base is in the folder Default, but the active folder is sales/);
    expect(await run(page, 'SELECT * FROM main.base')).toMatch(/Not run: main is reserved/);
    expect(await run(page, 'SELECT * FROM memory.default_folder.base')).toMatch(/Not run:/);
    expect(await run(page, "SELECT * FROM query_table('default_folder.base')")).toMatch(/Not run: query_table\(\)/);
    expect(await run(page, 'USE default_folder')).toMatch(/Not run: Folders are chosen in the Explorer/);
    expect(await run(page, 'CREATE TEMP TABLE leak AS SELECT 1')).toMatch(/Not run: Temporary tables/);
    // A table created here lives here only.
    expect(await run(page, 'CREATE TABLE target AS SELECT 7 AS goal')).toMatch(/Statement executed/);
    expect(await run(page, 'SELECT goal FROM target')).toMatch(/SQL executed · 1 row/);
    await expect(page.locator('#datasets-panel')).toContainText('target');
    // Back in Default: the sales table is unreachable; the Default table works again.
    await activate(page, /^Default/);
    expect(await run(page, 'SELECT * FROM target')).toMatch(/target is in the folder sales/);
    expect(await run(page, 'SELECT * FROM sales.target')).toMatch(/Not run: sales\.target is in the folder sales, but the active folder is Default/);
    expect(await run(page, 'SELECT * FROM base')).toMatch(/SQL executed · 1 row/);
    // The same name in two folders is two tables.
    expect(await run(page, 'CREATE TABLE target AS SELECT 1 AS goal')).toMatch(/Statement executed/);
    await activate(page, /^sales/);
    expect(await run(page, 'SELECT goal FROM target')).toMatch(/SQL executed · 1 row/);
    await expect(page.locator('.output-body')).toContainText('7');
  });

  test('Analyze is refused outside the active folder and works inside it; the toolbar picker switches folders', async ({ page }) => {
    await ready(page);
    await page.getByRole('button', { name: 'Load demo' }).click();
    await expect(status(page)).toHaveText(/^Demo loaded/, { timeout: 30_000 });
    await newFolder(page, 'empty_one');
    await page.locator('#sql-editor-input').click();
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    // The demo query names orders and customers, which are in Default: not visible from empty_one.
    await expect(page.locator('article.verdict')).toContainText(/does not exist|not a table|Not analyzed/i, { timeout: 30_000 });
    await page.getByRole('combobox', { name: 'Active folder' }).selectOption({ label: 'Default' });
    await expect(folderRadio(page, /^Default/)).toBeChecked();
    await page.locator('#sql-editor-input').click();
    await page.getByRole('button', { name: 'Analyze', exact: true }).click();
    await expect(page.locator('article.verdict .vd-summary')).toContainText('Expectation violated', { timeout: 30_000 });
  });

  test('suggestions list only the active folder\'s tables', async ({ page }) => {
    await ready(page);
    await run(page, 'CREATE TABLE alpha_default AS SELECT 1 AS a');
    await newFolder(page, 'proj');
    await run(page, 'CREATE TABLE alpha_proj AS SELECT 1 AS a');
    await page.locator('#sql-editor-input').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('SELECT * FROM alpha');
    const list = page.locator('.cm-tooltip-autocomplete');
    await expect(list.getByRole('option', { name: /^alpha_proj/ })).toBeVisible();
    await expect(list.getByRole('option', { name: /^alpha_default/ })).toHaveCount(0);
  });

  test('delete a folder: confirmation, its tables go, Default becomes active; folder names survive a reload', async ({ page }) => {
    await ready(page);
    await newFolder(page, 'keepme', false);
    await newFolder(page, 'scratch');
    await run(page, 'CREATE TABLE tmp_rows AS SELECT 1 AS x');
    await expect(page.locator('.fd-row', { hasText: 'scratch' })).toContainText('1 table');
    await page.getByRole('button', { name: 'Delete folder scratch' }).click();
    const d = page.getByRole('dialog', { name: 'Delete folder scratch?' });
    await expect(d).toContainText('its 1 table');
    await axe(page, 'delete folder dialog');
    await d.getByRole('button', { name: 'Delete folder' }).click();
    await expect(d).toHaveCount(0);
    await expect(folderRadio(page, /^scratch/)).toHaveCount(0);
    await expect(folderRadio(page, /^Default/)).toBeChecked();
    expect(await run(page, 'SELECT * FROM tmp_rows')).toMatch(/does not exist/);
    // Names are kept in this browser; the reload re-creates the folder (empty).
    await page.reload();
    await expect(status(page)).toHaveText('Engine ready', { timeout: 30_000 });
    await expect(folderRadio(page, /^keepme/)).toBeVisible();
    expect(JSON.parse(await page.evaluate(() => localStorage.getItem('queryverdict.folders') ?? '{}'))).toEqual({ version: 1, folders: ['keepme'], active: 'default_folder' });
  });

  test('new folder dialog validates names; panel and dialog pass axe in both themes', async ({ page }) => {
    await ready(page);
    await chooseImport(page.getByRole('button', { name: '+ Import' }), 'New folder…');
    const d = page.getByRole('dialog', { name: 'New folder' });
    for (const [bad, msg] of [['1abc', /starting with a letter/], ['main', /reserved/], ['my folder', /letters, digits and underscores/i]] as const) {
      await d.getByLabel('Folder name').fill(bad);
      await d.getByRole('button', { name: 'Create folder' }).click();
      await expect(d.getByRole('alert')).toHaveText(msg);
    }
    await axe(page, 'new folder dialog, light');
    await page.keyboard.press('Escape');
    await newFolder(page, 'qa');
    await axe(page, 'folders panel, light');
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await axe(page, 'folders panel, dark');
  });

  test('kept datasets are restored into their own folder after a reload', async ({ page, browserName }) => {
    test.skip(browserName === 'webkit', 'WebKit in Playwright: private file storage support is checked separately');
    await ready(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const keep = page.getByRole('checkbox', { name: 'Keep imported datasets in this browser' });
    if (await keep.isDisabled()) test.skip(true, 'This browser has no writable private file storage');
    await keep.check();
    await page.keyboard.press('Escape');
    await newFolder(page, 'hr');
    await chooseImport(page.getByRole('button', { name: '+ Import' }));
    const dialog = page.getByRole('dialog', { name: 'Import data' });
    await dialog.getByLabel('Choose local files').setInputFiles('tests/fixtures/import/people.csv');
    await dialog.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(dialog.getByText(/^Finished:/)).toBeVisible({ timeout: 20_000 });
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('queryverdict.keptDatasets') ?? '[]').map((k: { folder: string; relation: string }) => `${k.folder}.${k.relation}`))).toEqual(['hr.people']);
    // Switching folders hides the table; it must not delete its kept copy.
    await activate(page, /^Default/);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('queryverdict.keptDatasets') ?? '[]').length)).toBe(1);
    await page.reload();
    await expect(status(page)).toHaveText(/Restored 1 dataset kept in this browser/, { timeout: 30_000 });
    expect(await run(page, 'SELECT count(*) FROM people')).toMatch(/people is in the folder hr/);
    await activate(page, /^hr/);
    expect(await run(page, 'SELECT count(*) FROM people')).toMatch(/SQL executed · 1 row/);
  });
});
