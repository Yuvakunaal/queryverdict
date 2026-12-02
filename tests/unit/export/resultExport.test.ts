// Result export (CSV, JSON) and download: exactness, quoting and truncation labelling.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DataEpoch, Generation } from '../../../src/core/engine/types';
import type { BoundedResult, CellText, ResultColumn, Truncation } from '../../../src/core/results/types';

const t = (text: string, truncated = false): CellText => ({ kind: 'text', text, truncated });
const NULL: CellText = { kind: 'null' };
const unsupported = (type: string, reason = 'not representable as text here'): CellText => ({ kind: 'unsupported', type, reason });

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
import { downloadText } from '../../../src/features/export/download';
import { columnKeys, csvField, resultExportNotes, resultExportScope, resultFilename, resultToCsv, resultToJson } from '../../../src/features/export/resultExport';

const COLS = [
  { name: 'id', type: 'BIGINT' },
  { name: 'note', type: 'VARCHAR' },
];

describe('resultToCsv', () => {
  it('quotes commas, quotes, CR and LF per RFC 4180 and uses CRLF records', () => {
    const r = result(COLS, [
      [t('1'), t('a,b')],
      [t('2'), t('say "hi"')],
      [t('3'), t('line1\nline2')],
      [t('4'), t('cr\rhere')],
      [t('5'), t('plain')],
    ]);
    expect(resultToCsv(r)).toBe('id,note\r\n1,"a,b"\r\n2,"say ""hi"""\r\n3,"line1\nline2"\r\n4,"cr\rhere"\r\n5,plain\r\n');
  });

  it('writes NULL as an empty field and the empty string as ""', () => {
    const r = result(COLS, [[NULL, t('')]]);
    expect(resultToCsv(r)).toBe('id,note\r\n,""\r\n');
  });

  it('keeps exact text (no number conversion, leading zeros, spaces, huge integers)', () => {
    const r = result(COLS, [[t('9007199254740993'), t(' 007 ')], [t('-0.10'), t('1e400')]]);
    expect(resultToCsv(r)).toBe('id,note\r\n9007199254740993, 007 \r\n-0.10,1e400\r\n');
  });

  it('quotes header names that need it', () => {
    const r = result([{ name: 'a,b', type: 'INTEGER' }, { name: 'q"', type: 'INTEGER' }], []);
    expect(resultToCsv(r)).toBe('"a,b","q"""\r\n');
  });

  it('writes an unavailable value as an empty field and says so in the notes', () => {
    const r = result(COLS, [[t('1'), unsupported('BLOB')]]);
    expect(resultToCsv(r)).toBe('id,note\r\n1,\r\n');
    expect(resultExportNotes(r, 'csv').join(' ')).toMatch(/1 value is not available as exact text and is written as an empty field/);
  });

  it('csvField leaves plain text unquoted', () => {
    expect(csvField('abc')).toBe('abc');
    expect(csvField('')).toBe('""');
  });
});

describe('resultToJson', () => {
  it('keeps values beyond 2^53 and decimals as exact strings, and NULL as null', () => {
    const r = result(COLS, [[t('9007199254740993'), NULL], [t('123456789012345678901234567890.000001'), t('')]]);
    const doc = JSON.parse(resultToJson(r));
    expect(doc.rows).toEqual([
      { id: '9007199254740993', note: null },
      { id: '123456789012345678901234567890.000001', note: '' },
    ]);
    expect(typeof doc.rows[0].id).toBe('string');
  });

  it('keeps column order, including integer-like names, and disambiguates repeated names', () => {
    const r = result([{ name: 'b', type: 'INTEGER' }, { name: '1', type: 'INTEGER' }, { name: 'b', type: 'INTEGER' }], [[t('x'), t('y'), t('z')]]);
    expect(columnKeys(r)).toEqual(['b', '1', 'b (2)']);
    const text = resultToJson(r);
    expect(text).toContain('{"b": "x", "1": "y", "b (2)": "z"}');
    expect(JSON.parse(text).columns).toEqual([
      { name: 'b', type: 'INTEGER', key: 'b' },
      { name: '1', type: 'INTEGER', key: '1' },
      { name: 'b', type: 'INTEGER', key: 'b (2)' },
    ]);
  });

  it('labels the scope: rows exported, truncated flag and each cause in words', () => {
    const r = result(COLS, [[t('1'), t('abc', true)]], { rows: true, cells: 1, columns: { shown: 2, total: 5 }, bytes: true });
    const doc = JSON.parse(resultToJson(r, { ordered: true }));
    expect(doc.header.scope.rowsExported).toBe(1);
    expect(doc.header.scope.truncated).toBe(true);
    expect(doc.header.scope.truncationCauses).toEqual([
      'The result has more rows than the 1 row exported (row limit 1,000).',
      'Only 2 of 5 columns are exported (column limit 200).',
      '1 value was cut at 10,000 characters; only those characters are exported.',
      'Further rows were withheld because the result data reached the transfer limit of 16,777,216 bytes, so they are not exported.',
    ]);
    expect(doc.header.scope.cutCells).toEqual([{ row: 1, column: 'note' }]);
    expect(doc.header.scope.order).toMatch(/^ORDER BY/);
  });

  it('reports an untruncated result as not truncated, with no causes', () => {
    const r = result(COLS, [[t('1'), t('a')]]);
    const s = resultExportScope(r);
    expect(s.truncated).toBe(false);
    expect(s.causes).toEqual([]);
    expect(JSON.parse(resultToJson(r)).header.scope.order).toMatch(/not guaranteed/);
  });

  it('marks an unavailable value separately from NULL', () => {
    const r = result(COLS, [[t('1'), unsupported('BLOB', 'binary')]]);
    const doc = JSON.parse(resultToJson(r));
    expect(doc.rows[0].note).toEqual({ notExported: 'BLOB', reason: 'binary' });
    expect(doc.header.scope.unavailableCells).toEqual([{ row: 1, column: 'note', type: 'BLOB', reason: 'binary' }]);
  });

  it('writes an empty rows array for a result with no rows', () => {
    expect(JSON.parse(resultToJson(result(COLS, []))).rows).toEqual([]);
  });
});

describe('notes and filenames', () => {
  it('always says only loaded rows are exported, and lists display-order and row truncation', () => {
    const notes = resultExportNotes(result(COLS, [[t('1'), t('a')]], { display: true }), 'json');
    expect(notes[0]).toBe('Exports the 1 row loaded in the workspace, not a re-run of the query.');
    expect(notes.join(' ')).toMatch(/displayed text within 2,000,000 characters/);
    expect(notes.join(' ')).toMatch(/display order, which is not guaranteed/);
  });

  it('names files by loaded row count', () => {
    expect(resultFilename(result(COLS, [[t('1'), t('a')], [t('2'), t('b')]]), 'csv')).toBe('queryverdict-result-2-rows.csv');
    expect(resultFilename(result(COLS, [[t('1'), t('a')]]), 'json')).toBe('queryverdict-result-1-row.json');
  });
});

describe('downloadText', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('clicks a temporary download link and revokes the object URL', () => {
    vi.useFakeTimers();
    const clicks: { href: string; download: string }[] = [];
    let removed = false;
    const anchor = {
      href: '',
      download: '',
      rel: '',
      style: { display: '' },
      click() {
        clicks.push({ href: this.href, download: this.download });
      },
      remove() {
        removed = true;
      },
    };
    const appended: unknown[] = [];
    vi.stubGlobal('document', { createElement: () => anchor, body: { appendChild: (n: unknown) => appended.push(n) } });
    const create = vi.fn(() => 'blob:test');
    const revoke = vi.fn();
    vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke });

    downloadText('a.csv', 'x,y\r\n', 'text/csv;charset=utf-8');

    expect(create).toHaveBeenCalledTimes(1);
    const blob = (create.mock.calls[0] as unknown as [Blob])[0];
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(clicks).toEqual([{ href: 'blob:test', download: 'a.csv' }]);
    expect(appended).toEqual([anchor]);
    expect(removed).toBe(true);
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:test');
  });
});
