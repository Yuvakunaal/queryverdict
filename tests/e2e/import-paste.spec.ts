// v1.1.0: paste or type data in the Import dialog, end to end on the real engine (harness app
// view: the same App with its runtime exposed, so the imported tables can be queried directly).
// Each case pastes text, checks the "Detected:" line, imports through the normal importer and
// queries the table. Known answers are written here by hand, never read back from the engine.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { AXE_TAGS, HARNESS, chooseImport } from './helpers';

const APP_VIEW = `${HARNESS}?view=app`;

async function ready(page: Page) {
  await page.goto(APP_VIEW);
  await expect(page.getByRole('status')).toHaveText('Engine ready', { timeout: 30_000 });
}

async function axe(page: Page, what: string) {
  if (page.context().browser()?.browserType().name() === 'firefox') return; // see explorer.spec.ts
  await page.waitForTimeout(200);
  const r = await new AxeBuilder({ page }).withTags(AXE_TAGS).exclude('body > p').analyze();
  expect(r.violations.map((v) => `${what}: ${v.id} (${v.nodes.length})`)).toEqual([]);
}

async function openDialog(page: Page) {
  // Below 900 px "+ Import" sits in the datasets drawer: open it first when no Import control shows.
  const visible = page.getByRole('button', { name: /^(\+ Import|Import files)$/ }).filter({ visible: true });
  if (!(await visible.count())) await page.locator('button[aria-controls="datasets-panel"]').click();
  await chooseImport(visible.first());
  return page.getByRole('dialog', { name: 'Import data' });
}

/** Rows of one query as text (NULL stays null). */
const select = (page: Page, q: string) =>
  page.evaluate(async (q) => {
    const H = window.__qvHarness!.engine;
    const rt = (window as unknown as { __qvApp: { session: InstanceType<typeof H.EngineSession> } }).__qvApp;
    const r = await H.sql(rt.session, q);
    if (r.terminal.status !== 'ok') throw new Error(`${q}: ${JSON.stringify(r.terminal)}`);
    return r.rows as (string | null)[][];
  }, q);

/** Pastes text, checks the detection, imports it under `name` and waits for the outcome. */
async function pasteAndImport(page: Page, text: string, detected: RegExp, name: string) {
  const dialog = await openDialog(page);
  const box = dialog.getByRole('textbox', { name: 'Data to import' });
  await box.fill(text);
  await expect(dialog.getByText(detected)).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Table name for the pasted data' }).fill(name);
  await expect(dialog.getByText(`Ready to import as ${name}.`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Import pasted data' }).click();
  await expect(dialog.getByRole('heading', { name: 'Import progress' })).toBeFocused();
  await expect(dialog.getByText(/^Finished: 1 imported, 0 failed, 0 cancelled\.$/)).toBeVisible({ timeout: 20_000 });
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toBeHidden();
}

test.describe('paste data in the Import dialog (harness app view, real engine)', () => {
  test('CSV, TSV, semicolon, pipe, JSON and NDJSON become queryable tables with the pasted values', async ({ page }) => {
    await ready(page);

    await pasteAndImport(page, 'id,name,city\n1,Ada,London\n2,Grace,"New York, NY"', /CSV, comma-separated · header row · 3 columns · 2 rows/, 'p_csv');
    expect(await select(page, 'SELECT id::VARCHAR, name, city FROM p_csv ORDER BY id')).toEqual([['1', 'Ada', 'London'], ['2', 'Grace', 'New York, NY']]);

    await pasteAndImport(page, 'id\tnote\n1\tfirst\n2\tsecond', /TSV, tab-separated · header row · 2 columns · 2 rows/, 'p_tsv');
    expect(await select(page, 'SELECT id::VARCHAR, note FROM p_tsv ORDER BY id')).toEqual([['1', 'first'], ['2', 'second']]);

    // Decimal commas stay inside the text values: the separator is the semicolon.
    await pasteAndImport(page, 'item;price\nx;1,5\ny;"2;5"', /Semicolon-separated · header row · 2 columns · 2 rows/, 'p_semi');
    expect(await select(page, 'SELECT item, price FROM p_semi ORDER BY item')).toEqual([['x', '1,5'], ['y', '2;5']]);

    await pasteAndImport(page, 'a|b|c\n1|two|3', /Pipe-separated · header row · 3 columns · 1 row/, 'p_pipe');
    expect(await select(page, 'SELECT a::VARCHAR, b, c::VARCHAR FROM p_pipe')).toEqual([['1', 'two', '3']]);

    await pasteAndImport(page, '[{"id": 1, "tag": "Zoë"}, {"id": 2, "tag": "東京"}]', /JSON array of 2 objects/, 'p_json');
    expect(await select(page, 'SELECT id::VARCHAR, tag FROM p_json ORDER BY id')).toEqual([['1', 'Zoë'], ['2', '東京']]);

    await pasteAndImport(page, '{"id": 1, "ok": true}\n{"id": 2, "ok": false}\n{"id": 3, "ok": null}', /NDJSON, 3 lines/, 'p_ndjson');
    expect(await select(page, 'SELECT id::VARCHAR, ok::VARCHAR FROM p_ndjson ORDER BY id')).toEqual([['1', 'true'], ['2', 'false'], ['3', null]]);
  });

  test('the default name is pasted_data, made unique like a file name', async ({ page }) => {
    await ready(page);
    for (const expected of ['pasted_data', 'pasted_data_2']) {
      const dialog = await openDialog(page);
      await dialog.getByRole('textbox', { name: 'Data to import' }).fill('a,b\n1,2');
      await expect(dialog.getByRole('textbox', { name: 'Table name for the pasted data' })).toHaveValue(expected);
      await dialog.getByRole('button', { name: 'Import pasted data' }).click();
      await expect(dialog.getByText(/^Finished: 1 imported/)).toBeVisible({ timeout: 20_000 });
      await dialog.getByRole('button', { name: 'Done' }).click();
    }
    expect(await select(page, 'SELECT count(*)::VARCHAR FROM pasted_data_2')).toEqual([['1']]);
  });

  test('invalid text disables the import with a visible reason; nothing is imported; axe passes', async ({ page }) => {
    await ready(page);
    const dialog = await openDialog(page);
    const box = dialog.getByRole('textbox', { name: 'Data to import' });
    const button = dialog.getByRole('button', { name: 'Import pasted data' });
    await expect(button).toBeDisabled();
    await expect(dialog.getByText('Paste or type data to import it.')).toBeVisible();

    await box.fill('just one column\nof words\nhere');
    await expect(dialog.getByText('Could not find a consistent separator. Use a header row and separate columns with commas, tabs, semicolons or pipes.')).toBeVisible();
    await expect(box).toHaveAttribute('aria-invalid', 'true');
    await expect(button).toBeDisabled();
    await expect(dialog.getByText('Correct the pasted data to continue.')).toBeVisible();
    await axe(page, 'paste error');

    await box.fill('a,b\n1,2');
    const name = dialog.getByRole('textbox', { name: 'Table name for the pasted data' });
    await name.fill('1bad');
    await expect(dialog.getByText('Use letters, digits and underscores, starting with a letter or underscore.')).toBeVisible();
    await expect(button).toBeDisabled();
    await name.fill('');
    await expect(dialog.getByText('Enter a table name.')).toBeVisible();
    await name.fill('good_name');
    await expect(button).toBeEnabled();
    await axe(page, 'paste ready');

    // The page keeps a single status region (the announcer); the dialog adds none.
    await expect(page.getByRole('status')).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(await select(page, "SELECT count(*)::VARCHAR FROM duckdb_tables() WHERE table_name IN ('good_name', 'pasted_data')")).toEqual([['0']]);
  });

  test('works at 375 px wide without horizontal scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 740 });
    await ready(page);
    const dialog = await openDialog(page);
    await dialog.getByRole('textbox', { name: 'Data to import' }).fill(`a,b\n${'x'.repeat(400)},1`);
    await expect(dialog.getByText(/CSV, comma-separated · header row · 2 columns · 1 row/)).toBeVisible();
    const overflow = await dialog.evaluate((d) => d.scrollWidth - d.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    await axe(page, 'paste at 375 px');
  });
});
