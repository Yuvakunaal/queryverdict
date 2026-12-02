import { describe, expect, it } from 'vitest';
import { acceptedExtensions, admit, detectFormat, FORMAT_EXTENSIONS, isReadable, orList, type ImportLimits } from '../../../src/core/datasets/admission';
import type { DatasetFormat } from '../../../src/core/datasets/types';
import { invalidRequestedName, normaliseName, quoteIdent, resolveName } from '../../../src/core/datasets/naming';
import { DEFAULT_PROFILE } from '../../../src/core/profile/profile';

const LIMITS = { ...DEFAULT_PROFILE.imports, maxFileBytes: 100, maxCombinedBytes: 150 };
const ALL_FORMATS: readonly DatasetFormat[] = ['csv', 'tsv', 'json', 'ndjson', 'parquet'];
const ALL: ImportLimits = { ...LIMITS, formats: ALL_FORMATS };

describe('admission (actual byte sizes, before any engine work)', () => {
  it('detects every import format from its extension, case-insensitively', () => {
    expect(['a.CSV', 'b.parquet', 'c.tsv', 'C.TSV', 'd.json', 'e.ndjson', 'f.jsonl', 'G.JSONL', 'h.NDJSON'].map(detectFormat)).toEqual(['csv', 'parquet', 'tsv', 'tsv', 'json', 'ndjson', 'ndjson', 'ndjson', 'ndjson']);
  });

  it('detects nothing for other or ambiguous extensions (.tab, compressed, bare names, suffix look-alikes)', () => {
    for (const n of ['csv', 'json', 'a.tab', 'a.txt', 'a.json.gz', 'a.csv.zip', 'a.xlsx', 'a.jsonld', 'a.geojson', 'a.parq', 'a.', 'tsv']) expect(detectFormat(n), n).toBeNull();
  });

  it('accepted extensions follow the configured formats in order (the picker accept list)', () => {
    expect(acceptedExtensions(ALL_FORMATS)).toEqual(['.csv', '.tsv', '.json', '.ndjson', '.jsonl', '.parquet']);
    expect(acceptedExtensions(['csv', 'parquet'])).toEqual(['.csv', '.parquet']);
    expect(Object.keys(FORMAT_EXTENSIONS).sort()).toEqual([...ALL_FORMATS].sort());
    expect([orList([]), orList(['a']), orList(['a', 'b']), orList(['a', 'b', 'c'])]).toEqual(['', 'a', 'a or b', 'a, b or c']);
  });

  it('admits TSV, JSON, NDJSON and JSONL files under the same size limits when the profile enables them', () => {
    const r = admit([
      { name: 'a.tsv', size: 10 }, { name: 'b.json', size: 10 }, { name: 'c.ndjson', size: 10 }, { name: 'd.jsonl', size: 10 },
      { name: 'e.json', size: 0 }, { name: 'f.ndjson', size: 101 }, { name: 'g.jsonl', size: 100 },
    ], ALL, 0);
    expect(r).toEqual([
      { ok: true, format: 'tsv' }, { ok: true, format: 'json' }, { ok: true, format: 'ndjson' }, { ok: true, format: 'ndjson' },
      { ok: false, reason: 'The file is empty.' },
      { ok: false, reason: expect.stringContaining('per file') },
      { ok: true, format: 'ndjson' }, // 40 B admitted before it: 140 B is within the 150 B combined cap
    ]);
    expect(admit([{ name: 'x.json', size: 100 }, { name: 'y.tsv', size: 60 }], ALL, 0)[1]).toMatchObject({ ok: false, reason: expect.stringContaining('combined limit') });
  });

  it('refuses unknown extensions with a reason that lists every accepted extension', () => {
    const [r] = admit([{ name: 'data.tab', size: 10 }], ALL, 0);
    expect(r).toEqual({ ok: false, reason: 'Unsupported file type. Choose a .csv, .tsv, .json, .ndjson, .jsonl or .parquet file.' });
  });

  it('a format the profile does not enable is refused even though it is recognised', () => {
    const csvOnly: ImportLimits = { ...LIMITS, formats: ['csv'] };
    expect(admit([{ name: 'a.json', size: 10 }, { name: 'b.csv', size: 10 }], csvOnly, 0)).toEqual([
      { ok: false, reason: 'Unsupported file type. Choose a .csv file.' }, { ok: true, format: 'csv' },
    ]);
  });

  it('refuses unsupported, empty, oversized and combined-oversized files with reasons', () => {
    const r = admit([
      { name: 'a.txt', size: 10 }, { name: 'b.csv', size: 0 }, { name: 'c.csv', size: 101 },
      { name: 'd.csv', size: 100 }, { name: 'e.parquet', size: 60 }, { name: 'f.csv', size: 50 },
    ], LIMITS, 0);
    expect(r.map((x) => x.ok)).toEqual([false, false, false, true, false, true]);
    expect(r[0]).toMatchObject({ reason: expect.stringContaining('Unsupported file type') });
    expect(r[1]).toMatchObject({ reason: 'The file is empty.' });
    expect(r[2]).toMatchObject({ reason: expect.stringContaining('per file') });
    expect(r[4]).toMatchObject({ reason: expect.stringContaining('combined limit') });
  });

  it('counts datasets already imported in the session toward the combined cap', () => {
    expect(admit([{ name: 'a.csv', size: 60 }], LIMITS, 100)[0]?.ok).toBe(false);
    expect(admit([{ name: 'a.csv', size: 50 }], LIMITS, 100)[0]?.ok).toBe(true);
  });

  it('detects an unreadable file', async () => {
    expect(await isReadable(new Blob(['x']))).toBe(true);
    const broken = { slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) }) } as unknown as Blob;
    expect(await isReadable(broken)).toBe(false);
  });
});

describe('naming', () => {
  const reserved = new Set(['select', 'from', 'order']);

  it('normalises file names deterministically', () => {
    expect(normaliseName('Orders 2024 (Final).CSV')).toBe('orders_2024_final');
    expect(normaliseName('2024-sales.parquet')).toBe('t_2024_sales');
    expect(normaliseName('---.csv')).toBe('dataset');
    expect(normaliseName('café.csv')).toBe('cafe');
    expect(normaliseName('order.csv', reserved)).toBe('order_data');
    expect(normaliseName(`${'x'.repeat(80)}.csv`)).toHaveLength(63);
  });

  it('resolves collisions with suffixes and never reuses a taken name', () => {
    expect(resolveName('orders', new Set())).toBe('orders');
    expect(resolveName('orders', new Set(['orders', 'orders_2']))).toBe('orders_3');
    expect(resolveName('x'.repeat(63), new Set(['x'.repeat(63)]))).toBe(`${'x'.repeat(61)}_2`);
  });

  it('validates requested names without silently changing them', () => {
    expect(invalidRequestedName('orders', reserved)).toBeNull();
    expect(invalidRequestedName('Orders', reserved, new Set(['orders']))).toMatch(/already exists/);
    expect(invalidRequestedName('select', reserved)).toMatch(/reserved/);
    expect(invalidRequestedName('my table', reserved)).toMatch(/letters, digits/);
    expect(invalidRequestedName('1abc', reserved)).toMatch(/letters, digits/);
    expect(invalidRequestedName('x'.repeat(64), reserved)).toMatch(/at most 63/);
  });

  it('quotes identifiers so file names never reach SQL unquoted', () => {
    expect(quoteIdent('a"b')).toBe('"a""b"');
    expect(quoteIdent('x; DROP TABLE y')).toBe('"x; DROP TABLE y"');
  });
});
