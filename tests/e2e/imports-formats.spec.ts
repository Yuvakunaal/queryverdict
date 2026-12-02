// TSV, JSON and NDJSON ingestion against the real engine (DuckDB v1.5.4), through the same
// transactional importer as CSV/Parquet (tests/e2e/imports.spec.ts). Known answers come from
// tests/fixtures/import/expected.json, written by scripts/fixtures/make_import_fixtures.py from
// Python data and Python's JSON parser, never from DuckDB.
//
// Every test enables all formats explicitly through the harness profile, so this spec does not
// depend on which formats the default release profile admits.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { captureRequests, HARNESS } from './helpers';

type Expected = {
  columns: string[];
  /** One type per column; a list gives the accepted alternatives. */
  types?: (string | string[])[];
  rows: (string | null)[][];
  nested?: (string | null)[][];
  lossy?: Record<string, string>;
};
const FIX = path.resolve('tests/fixtures/import');
const EXPECTED = JSON.parse(readFileSync(path.join(FIX, 'expected.json'), 'utf8')) as Record<string, Expected>;
const b64 = (name: string) => readFileSync(path.join(FIX, name)).toString('base64');
const text64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const ALL_FORMATS = ['csv', 'tsv', 'json', 'ndjson', 'parquet'];

type Src = { name: string; data: string; requestedName?: string };
type Outcome = { status: string; detail?: string; relation?: string };
const fx = (name: string, requestedName?: string): Src => ({ name, data: b64(name), ...(requestedName ? { requestedName } : {}) });

async function open(page: Page, imports: Record<string, unknown> = {}, bounds: Record<string, number> = {}) {
  await page.goto(HARNESS);
  await page.waitForFunction(() => window.__qvHarness?.datasets !== undefined);
  await page.evaluate(([i, b]) => window.__qvHarness!.datasets!.setup(i as never, b), [{ formats: ALL_FORMATS, ...imports }, bounds] as const);
}

/** Imports the files in one batch and waits for every outcome. */
function importAll(page: Page, files: Src[]): Promise<Outcome[]> {
  return page.evaluate(async (files) => {
    const D = window.__qvHarness!.datasets!;
    const { handles } = D.current().datasets.importer.import(files.map((f) => ({ file: D.file(f.name, f.data), ...(f.requestedName ? { requestedName: f.requestedName } : {}) })));
    const out = [];
    for (const h of handles) {
      const r = await h.result;
      const t = r.terminal as { status: string; message?: string; reason?: string };
      out.push({ status: t.status, detail: t.message ?? t.reason, relation: r.value?.relation });
    }
    return out;
  }, files);
}

/** The engine-side evidence that nothing was left behind. */
function leftovers(page: Page) {
  return page.evaluate(async () => {
    const D = window.__qvHarness!.datasets!;
    const probes = [];
    for (const p of D.registrationLog) probes.push(await D.readable(p));
    return { tables: await D.tables(), registered: [...D.registeredFiles], anyPathReadable: probes.some(Boolean), noOpenTransaction: await D.noOpenTransaction() };
  });
}

const dump = (page: Page, relation: string) => page.evaluate((r) => window.__qvHarness!.datasets!.dump(r), relation);

/** Rows of one query as text (NULL stays null). */
const select = (page: Page, sql: string) =>
  page.evaluate(async (q) => {
    const D = window.__qvHarness!.datasets!;
    const r = await D.sql(D.current().session, q);
    return { status: r.terminal.status, rows: r.rows };
  }, sql);

/** Each observed type equals the expected one, or one of the listed alternatives. */
function expectTypes(observed: string[], expected: (string | string[])[]) {
  expect(observed).toHaveLength(expected.length);
  observed.forEach((t, i) => {
    const want = expected[i]!;
    if (Array.isArray(want)) expect(want, `column ${i}: ${t}`).toContain(t);
    else expect(t, `column ${i}`).toBe(want);
  });
}

test.describe('TSV, JSON and NDJSON ingestion', () => {
  test('TSV known answers: NULL vs empty string, quoted tabs and newlines, escaped quotes, commas as text', async ({ page }) => {
    await open(page);
    expect(await importAll(page, [fx('people.tsv'), fx('numbers.tsv')])).toEqual([{ status: 'ok', relation: 'people' }, { status: 'ok', relation: 'numbers' }]);
    for (const [rel, file] of [['people', 'people.tsv'], ['numbers', 'numbers.tsv']] as const) {
      const d = await dump(page, rel);
      expect(d.columns).toEqual(EXPECTED[file]!.columns);
      expectTypes(d.types, EXPECTED[file]!.types!);
      expect(d.rows).toEqual(EXPECTED[file]!.rows);
    }
    expect(await leftovers(page)).toMatchObject({ registered: [], anyPathReadable: false, noOpenTransaction: true });
  });

  test('TSV never rounds: int64 stays BIGINT, wider integers and decimals stay exact text (no DOUBLE candidate)', async ({ page }) => {
    await open(page);
    await importAll(page, [fx('numbers.tsv')]);
    const d = await dump(page, 'numbers');
    expect(d.types).toEqual(['BIGINT', 'VARCHAR', 'VARCHAR', 'BOOLEAN', 'DATE']);
    expect(d.rows?.[0]?.slice(0, 3)).toEqual(['9007199254740993', '18446744073709551616', '12345678901234567.89']);
  });

  test('malformed and ragged TSV files fail and leave no table, registered file or open transaction', async ({ page }) => {
    await open(page);
    const r = await importAll(page, [fx('malformed_quote.tsv'), fx('ragged.tsv')]);
    expect(r.map((x) => x.status)).toEqual(['error', 'error']);
    expect(await leftovers(page)).toEqual({ tables: [], registered: [], anyPathReadable: false, noOpenTransaction: true });
    expect(await importAll(page, [{ name: 'ragged.tsv', data: text64('a\tb\n1\t2\n') }])).toEqual([{ status: 'ok', relation: 'ragged' }]);
  });

  test('JSON array known answers: escapes, NULL vs empty string vs missing key, dates, LIST and STRUCT columns', async ({ page }) => {
    await open(page);
    expect(await importAll(page, [fx('people.json')])).toEqual([{ status: 'ok', relation: 'people' }]);
    const e = EXPECTED['people.json']!;
    const d = await dump(page, 'people');
    expect(d.columns).toEqual(e.columns);
    expectTypes(d.types, e.types!);
    const scalars = await select(page, `SELECT ${e.rows[0]!.map((_, i) => `"${e.columns[i]}"::VARCHAR`).join(', ')} FROM people ORDER BY rowid`);
    expect(scalars).toEqual({ status: 'ok', rows: e.rows });
    // Nested values through SQL (not through the engine's text rendering of LIST/STRUCT).
    const nested = await select(page, 'SELECT len(tags)::VARCHAR, tags[1]::VARCHAR, addr.zip::VARCHAR, addr.street::VARCHAR FROM people ORDER BY rowid');
    expect(nested).toEqual({ status: 'ok', rows: e.nested });
    expect(await leftovers(page)).toMatchObject({ registered: [], anyPathReadable: false, noOpenTransaction: true });
  });

  test('NDJSON known answers: exact 64-bit integers, HUGEINT beyond int64, JSON column for mixed values, and the documented DOUBLE rounding', async ({ page }) => {
    await open(page);
    expect(await importAll(page, [fx('numbers.ndjson'), fx('events.jsonl')])).toEqual([{ status: 'ok', relation: 'numbers' }, { status: 'ok', relation: 'events' }]);
    const e = EXPECTED['numbers.ndjson']!;
    const d = await dump(page, 'numbers');
    expect(d.columns).toEqual(e.columns);
    expectTypes(d.types, e.types!);
    expect(d.rows).toEqual(e.rows);
    // Precision caveat (disclosed in the import dialog): these values are not kept exactly.
    for (const [col, source] of Object.entries(e.lossy!)) expect(d.rows?.[col === 'huge' ? 0 : 1]?.[e.columns.indexOf(col)]).not.toBe(source);
    const ev = await dump(page, 'events');
    expect(ev).toMatchObject({ columns: EXPECTED['events.jsonl']!.columns, types: EXPECTED['events.jsonl']!.types, rows: EXPECTED['events.jsonl']!.rows });
  });

  test('malformed JSON, malformed NDJSON and non-record JSON fail and leave nothing behind; no row is dropped silently', async ({ page }) => {
    await open(page);
    const r = await importAll(page, [fx('malformed.json'), fx('malformed.ndjson'), fx('not_records.json')]);
    expect(r.map((x) => x.status)).toEqual(['error', 'error', 'error']);
    expect(await leftovers(page)).toEqual({ tables: [], registered: [], anyPathReadable: false, noOpenTransaction: true });
    expect(await page.evaluate(() => window.__qvHarness!.datasets!.registrationLog.length)).toBe(3);
    // The session is still usable and the names are still free.
    expect(await importAll(page, [{ name: 'malformed.ndjson', data: text64('{"a": 1}\n{"a": 2}\n') }])).toEqual([{ status: 'ok', relation: 'malformed' }]);
    expect((await dump(page, 'malformed')).rows).toEqual([['1'], ['2']]);
  });

  test('a JSON array file is never read as NDJSON and an NDJSON file never as an array', async ({ page }) => {
    await open(page);
    const ndjsonText = text64('{"a": 1}\n{"a": 2}\n');
    const arrayText = text64('[{"a": 1}, {"a": 2}]\n');
    const r = await importAll(page, [{ name: 'lines.json', data: ndjsonText }, { name: 'array.ndjson', data: arrayText }]);
    expect(r.map((x) => x.status)).toEqual(['error', 'error']);
    expect(await leftovers(page)).toMatchObject({ tables: [], registered: [], noOpenTransaction: true });
  });

  test('admission: unknown extensions (.tab, .json.gz, .txt) and formats the profile does not enable are refused before the engine', async ({ page }) => {
    await open(page, { formats: ['csv', 'tsv'] });
    const r = await importAll(page, [
      { name: 'a.tab', data: text64('a\tb\n1\t2\n') }, { name: 'b.json.gz', data: text64('x') }, { name: 'c.txt', data: text64('a\n') },
      fx('people.json'), fx('people.tsv'),
    ]);
    expect(r.map((x) => x.status)).toEqual(['refused', 'refused', 'refused', 'refused', 'ok']);
    expect(r[0]?.detail).toBe('Unsupported file type. Choose a .csv or .tsv file.');
    expect(await page.evaluate(() => window.__qvHarness!.datasets!.registrationLog.length)).toBe(1);
  });

  test('size limits apply to the new formats exactly as to CSV', async ({ page }) => {
    await open(page, { maxFileBytes: 60, maxCombinedBytes: 100 });
    const r = await importAll(page, [fx('people.json'), fx('events.jsonl'), fx('events.jsonl', 'events_again')]); // >60 B; 53 B; 53 + 53 > 100
    expect(r.map((x) => x.status)).toEqual(['refused', 'ok', 'refused']);
    expect(r[0]?.detail).toMatch(/per file/);
    expect(r[2]?.detail).toMatch(/combined/);
  });

  test('an active NDJSON import cancelled during CREATE rolls back and unregisters its file', async ({ page }) => {
    await open(page);
    const r = await page.evaluate(async (data) => {
      const D = window.__qvHarness!.datasets!;
      D.faults.hold = /^CREATE TABLE/;
      const { handles, progress } = D.current().datasets.importer.import([{ file: D.file('slow.ndjson', data) }]);
      await D.waitFor(() => D.held.length === 1);
      const during = { registered: D.registeredFiles.size, stage: progress.getSnapshot()[0]?.stage };
      handles[0]!.cancel();
      const t = (await handles[0]!.result).terminal;
      D.faults.hold = null;
      return { during, t, stage: progress.getSnapshot()[0]?.stage };
    }, b64('numbers.ndjson'));
    expect(r).toMatchObject({ during: { registered: 1, stage: 'reading' }, t: { status: 'cancelled', by: 'user', stop: 'cooperative' }, stage: 'cancelled' });
    expect(await leftovers(page)).toEqual({ tables: [], registered: [], anyPathReadable: false, noOpenTransaction: true });
  });

  test('after engine recovery a TSV and a JSON dataset re-import with their original format and the same values', async ({ page }) => {
    await open(page);
    await importAll(page, [fx('people.tsv'), fx('events.jsonl')]);
    const r = await page.evaluate(async () => {
      const D = window.__qvHarness!.datasets!;
      const { session, datasets } = D.current();
      await session.restart('test: recovery');
      await datasets.registry.reconcile();
      const states = datasets.registry.getSnapshot().map((e) => [e.relation, e.state, e.source?.format]);
      const a = (await datasets.registry.reimport('people').result).terminal.status;
      const b = (await datasets.registry.reimport('events').result).terminal.status;
      return { states, a, b };
    });
    expect(r.states).toEqual(expect.arrayContaining([['people', 'needs-reimport', 'tsv'], ['events', 'needs-reimport', 'ndjson']]));
    expect([r.a, r.b]).toEqual(['ok', 'ok']);
    expect((await dump(page, 'people')).rows).toEqual(EXPECTED['people.tsv']!.rows);
    expect((await dump(page, 'events')).rows).toEqual(EXPECTED['events.jsonl']!.rows);
  });

  test('importing TSV, JSON and NDJSON makes no request outside the page origin', async ({ page, context }) => {
    const requests = captureRequests(context);
    await open(page);
    const before = requests.length;
    const r = await importAll(page, [fx('people.tsv'), fx('people.json', 'people_json'), fx('numbers.ndjson'), fx('events.jsonl')]);
    expect(r.map((x) => x.status)).toEqual(['ok', 'ok', 'ok', 'ok']);
    const during = requests.slice(before).map((q) => q.url());
    expect(during.filter((u) => !u.startsWith(new URL(HARNESS).origin) && !u.startsWith('blob:') && !u.startsWith('data:'))).toEqual([]);
  });
});
