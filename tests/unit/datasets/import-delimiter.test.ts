// Pasted semicolon- and pipe-separated text through the importer (v1.1.0), against the scripted
// stand-in engine (M02 fake driver): the separator reaches read_csv, is refused for other formats,
// is recorded on the dataset, and is kept for a re-import of the same File after an engine restart.
// The stand-in engine scaffolding is copied from importer.test.ts.
import { afterEach, describe, expect, it } from 'vitest';
import { createDatasets } from '../../../src/core/datasets/registry';
import { EngineSession } from '../../../src/core/engine/session';
import { DEFAULT_PROFILE, type ReleaseProfile } from '../../../src/core/profile/profile';
import { FakeDriver, type FakeInstance } from '../engine/fake-driver';
import { CSV_OPTIONS, delimiterOptions } from '../../../src/core/datasets/importer';
import type { DatasetFormat } from '../../../src/core/datasets/types';
import { detectPasted, pastedDelimiter, pastedFile } from '../../../src/core/datasets/pasted';

const PROFILE: ReleaseProfile = { ...DEFAULT_PROFILE, imports: { ...DEFAULT_PROFILE.imports, maxFileBytes: 1_000, maxCombinedBytes: 1_500 } };
let session: EngineSession;
let driver: FakeDriver;

/** Catalog answers: an in-memory list of created tables, keyed by oid. */
function engine(inst: FakeInstance, opts: { failCreate?: boolean; stallCreate?: boolean; beginFails?: boolean; userTransaction?: boolean; aborted?: boolean } = {}) {
  const tables: { name: string; oid: string }[] = [];
  let pending: string | null = null;
  let txid = 0;
  inst.handler = (sql) => {
    if (sql === 'SELECT txid_current()::VARCHAR') {
      if (opts.aborted) return new Error('TransactionContext Error: Current transaction is aborted (please ROLLBACK)');
      return [[String(opts.userTransaction ? 7 : (txid += 2))]];
    }
    if (sql.includes('duckdb_keywords()')) return [['select'], ['order']];
    if (sql.startsWith('SELECT lower(name)')) return tables.map((t) => [t.name.toLowerCase()]);
    if (sql === 'BEGIN TRANSACTION') return opts.beginFails ? new Error('TransactionContext Error: cannot start a transaction within a transaction') : [];
    if (sql.startsWith('CREATE TABLE')) {
      if (opts.stallCreate) return 'stall';
      if (opts.failCreate) return new Error('Invalid Input Error: Error when sniffing file');
      pending = /^CREATE TABLE "((?:[^"]|"")+)"/.exec(sql)?.[1]?.replaceAll('""', '"') ?? null;
      return [];
    }
    if (sql === 'COMMIT') {
      // The catalog id is assigned at CREATE and kept by COMMIT (as in DuckDB).
      if (pending) tables.push({ name: pending, oid: String(100 + tables.length) });
      pending = null;
      return [];
    }
    if (sql === 'ROLLBACK') { pending = null; return []; }
    if (sql.includes('UNION ALL SELECT view_oid::VARCHAR FROM duckdb_views()')) {
      const name = /table_name = '((?:[^']|'')+)'/.exec(sql)?.[1]?.replaceAll("''", "'");
      const t = tables.find((x) => x.name === name);
      return t ? [[t.oid]] : [];
    }
    if (sql.includes('FROM duckdb_tables() WHERE table_name =')) {
      const name = /table_name = '((?:[^']|'')+)'/.exec(sql)?.[1]?.replaceAll("''", "'");
      const t = tables.find((x) => x.name === name);
      // Inside the import's own transaction its new table is visible to it, with its final id.
      if (!t && pending === name) return [['memory', 'main', String(100 + tables.length)]];
      return t ? [['memory', 'main', t.oid]] : [];
    }
    if (sql.startsWith('SELECT count(*)')) return [['3']];
    if (sql.startsWith('SELECT current_database()')) return [['memory', 'main']];
    if (sql.startsWith("SELECT 'table'")) return tables.map((t) => ['table', 'memory', 'main', t.name, t.oid, 'false', 'false']);
    if (sql.includes('duckdb_columns()')) return [];
    return undefined;
  };
  return tables;
}

async function setup(opts: Parameters<typeof engine>[1] = {}, profile: ReleaseProfile = PROFILE) {
  driver = new FakeDriver();
  session = new EngineSession({ driver, bootMs: 5_000, recoveryMs: 5_000, memoryLimit: '1GB' });
  await session.start();
  const tables = engine(driver.current, opts);
  return { ...createDatasets(session, profile), tables };
}

// Every import format enabled. The release profile's `formats` type still lists only csv and
// parquet (src/core/profile/profile.ts is outside this change), hence the cast.
const ALL_FORMATS: readonly DatasetFormat[] = ['csv', 'tsv', 'json', 'ndjson', 'parquet'];
const ALL_PROFILE: ReleaseProfile = { ...PROFILE, imports: { ...PROFILE.imports, formats: ALL_FORMATS as unknown as ReleaseProfile['imports']['formats'] } };

const csv = (name: string, body = 'a\n1\n') => new File([body], name);
afterEach(() => session?.dispose());


const creates = () => driver.current.calls.filter((c) => c.startsWith('CREATE TABLE')).map((c) => c.replace(/\/qv-local\/[0-9a-f-]+/g, '/qv-local/<id>'));

describe('importer: pasted semicolon and pipe text (stand-in engine)', () => {
  for (const [text, delim] of [
    ['name;price\nx;1,5\ny;2', ';'],
    ['a|b\n1|2', '|'],
  ] as const) {
    it(`${JSON.stringify(delim)}: read_csv with only the separator changed; recorded with it`, async () => {
      const { importer } = await setup({}, ALL_PROFILE);
      const d = detectPasted(text);
      if (!d.ok) throw new Error(d.reason);
      expect(pastedDelimiter(d)).toBe(delim);
      const r = await importer.import([{ file: pastedFile(d, 'pasted_data'), delimiter: delim }]).handles[0]!.result;
      expect(r.terminal.status).toBe('ok');
      expect(r.value).toMatchObject({ relation: 'pasted_data', source: { fileName: 'pasted_data.csv', format: 'csv', delimiter: delim } });
      expect(creates()).toEqual([`CREATE TABLE "pasted_data" AS SELECT * FROM read_csv('/qv-local/<id>.csv', ${delimiterOptions(delim)})`]);
    });
  }

  it('without a separator a CSV file is read exactly as before', async () => {
    const { importer } = await setup({}, ALL_PROFILE);
    const r = await importer.import([{ file: csv('plain.csv', 'a,b\n1,2\n') }]).handles[0]!.result;
    expect(r.terminal.status).toBe('ok');
    expect(r.value?.source).toEqual({ fileName: 'plain.csv', bytes: 8, format: 'csv' });
    expect(creates()).toEqual([`CREATE TABLE "plain" AS SELECT * FROM read_csv('/qv-local/<id>.csv', ${CSV_OPTIONS})`]);
  });

  it('a separator on a non-CSV file, or any other separator, is refused before the engine', async () => {
    const { importer } = await setup({}, ALL_PROFILE);
    const before = driver.current.calls.length;
    const { handles } = importer.import([
      { file: csv('a.tsv', 'a\tb\n1\t2\n'), delimiter: ';' },
      { file: csv('b.json', '[{"a":1}]'), delimiter: '|' },
      { file: csv('c.csv', "a'b\n"), delimiter: "'" as never },
    ]);
    for (const h of handles) expect((await h.result).terminal).toEqual({ status: 'refused', reason: 'A semicolon or pipe separator applies only to CSV text.' });
    expect(driver.current.calls.length).toBe(before);
  });

  it('a re-import of the same File after an engine restart keeps the separator', async () => {
    const { importer, registry } = await setup({}, ALL_PROFILE);
    const file = new File(['a;b\n1;2'], 'semi.csv');
    expect((await importer.import([{ file, delimiter: ';' }]).handles[0]!.result).terminal.status).toBe('ok');
    await session.restart('test');
    engine(driver.current);
    expect((await registry.reimport('semi').result).terminal.status).toBe('ok');
    expect(creates()).toEqual([`CREATE TABLE "semi" AS SELECT * FROM read_csv('/qv-local/<id>.csv', ${delimiterOptions(';')})`]);
  });

  it('run() keeps its existing signature and takes the separator as a trailing optional argument', async () => {
    const { importer } = await setup({}, ALL_PROFILE);
    const r = await importer.run(new File(['a|b\n1|2'], 'pipes.csv'), 'csv', 'pipes', undefined, 'imported', undefined, '|').result;
    expect(r.terminal.status).toBe('ok');
    expect(creates()).toEqual([`CREATE TABLE "pipes" AS SELECT * FROM read_csv('/qv-local/<id>.csv', ${delimiterOptions('|')})`]);
  });
});
