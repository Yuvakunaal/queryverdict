// TSV export and the header-row option (Settings → Exports, v1.1): TSV mirrors CSV exactly (NULL
// as an empty field, the empty string as "", exact text, CRLF records), quoting fields that hold a
// tab, quote, CR or LF so DuckDB reads them back with delim='\t', quote='"'.
import { describe, expect, it } from 'vitest';
import type { DataEpoch, Generation } from '../../../src/core/engine/types';
import type { BoundedResult, CellText, ResultColumn, Truncation } from '../../../src/core/results/types';
import { resultExportNotes, resultFilename, resultToCsv, resultToTsv, TSV_MIME, tsvField } from '../../../src/features/export/resultExport';

const t = (text: string, truncated = false): CellText => ({ kind: 'text', text, truncated });
const NULL: CellText = { kind: 'null' };
const NONE: Truncation = { rows: false, columns: null, cells: 0, display: false, bytes: false };
function result(columns: readonly ResultColumn[], rows: readonly (readonly CellText[])[], truncation: Partial<Truncation> = {}): BoundedResult {
  return {
    columns,
    rows,
    truncation: { ...NONE, ...truncation },
    limits: { rows: 1000, columns: 200, cellChars: 10000, displayChars: 2_000_000, bytes: 16 * 1024 * 1024, rowsBoundBy: 'query' },
    stamp: { generation: 1 as Generation, epoch: 1 as DataEpoch },
  };
}
const COLS = [
  { name: 'id', type: 'BIGINT' },
  { name: 'note', type: 'VARCHAR' },
];

describe('resultToTsv', () => {
  it('uses tabs and CRLF records, quoting tabs, quotes, CR and LF and doubling inner quotes', () => {
    const r = result(COLS, [[t('1'), t('a\tb')], [t('2'), t('say "hi"')], [t('3'), t('line1\nline2')], [t('4'), t('cr\rhere')], [t('5'), t('a,b plain')]]);
    expect(resultToTsv(r)).toBe('id\tnote\r\n1\t"a\tb"\r\n2\t"say ""hi"""\r\n3\t"line1\nline2"\r\n4\t"cr\rhere"\r\n5\ta,b plain\r\n');
  });
  it('writes NULL as an empty field and the empty string as "" (like CSV)', () => {
    const r = result(COLS, [[NULL, t('')]]);
    expect(resultToTsv(r)).toBe('id\tnote\r\n\t""\r\n');
    expect(resultToCsv(r)).toBe('id,note\r\n,""\r\n');
  });
  it('keeps exact text: big integers, leading zeros, spaces and exponents unchanged', () => {
    const r = result(COLS, [[t('9007199254740993'), t(' 007 ')], [t('-0.10'), t('1e400')]]);
    expect(resultToTsv(r)).toBe('id\tnote\r\n9007199254740993\t 007 \r\n-0.10\t1e400\r\n');
  });
  it('quotes header names that need it', () => {
    expect(resultToTsv(result([{ name: 'a\tb', type: 'INTEGER' }, { name: 'q"', type: 'INTEGER' }], []))).toBe('"a\tb"\t"q"""\r\n');
  });
  it('exports a cut value as the characters loaded, and an unsupported value as an empty field', () => {
    const r = result(COLS, [[t('1'), t('abc', true)], [t('2'), { kind: 'unsupported', type: 'BLOB', reason: 'binary' }]], { cells: 1 });
    expect(resultToTsv(r)).toBe('id\tnote\r\n1\tabc\r\n2\t\r\n');
  });
  it('has its own field rule, MIME type, extension and notes', () => {
    expect(tsvField('')).toBe('""');
    expect(tsvField('a,b')).toBe('a,b');
    expect(tsvField('a\tb')).toBe('"a\tb"');
    expect(TSV_MIME).toBe('text/tab-separated-values;charset=utf-8');
    expect(resultFilename(result(COLS, [[t('1'), t('x')]]), 'tsv')).toBe('queryverdict-result-1-row.tsv');
    expect(resultExportNotes(result(COLS, [[t('1'), t('x')]]), 'tsv')).toContain('In the TSV, NULL is an empty field and the empty string is "" (quoted).');
  });
  it('labels the same truncation causes as CSV (the notes do not depend on the delimiter)', () => {
    const r = result(COLS, [[t('1'), t('x')]], { rows: true, cells: 1 });
    const strip = (notes: string[]) => notes.filter((x) => !x.startsWith('In the '));
    expect(strip(resultExportNotes(r, 'tsv'))).toEqual(strip(resultExportNotes(r, 'csv')));
  });
});

describe('header row option', () => {
  const r = result(COLS, [[t('1'), t('x')], [NULL, t('')]]);
  it('is on by default for CSV and TSV', () => {
    expect(resultToCsv(r)).toBe(resultToCsv(r, { header: true }));
    expect(resultToTsv(r)).toBe(resultToTsv(r, { header: true }));
  });
  it('leaves out only the header row when off', () => {
    expect(resultToCsv(r, { header: false })).toBe('1,x\r\n,""\r\n');
    expect(resultToTsv(r, { header: false })).toBe('1\tx\r\n\t""\r\n');
  });
  it('gives an empty file for no rows and no header', () => {
    expect(resultToCsv(result(COLS, []), { header: false })).toBe('');
    expect(resultToTsv(result(COLS, []), { header: false })).toBe('');
  });
});
