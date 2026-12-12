import { describe, expect, it } from 'vitest';
import type { BoundedResult, CellText } from '../../src/core/results/types';
import { resultToMarkdownTable } from '../../src/features/export/resultExport';
import { columnStats, compareNumeric, sortedOrder } from '../../src/features/results/columnView';

const t = (text: string): CellText => ({ kind: 'text', text, truncated: false });
const NULL: CellText = { kind: 'null' };
const result = (type: string, cells: CellText[]) => ({ columns: [{ name: 'v', type }], rows: cells.map((c) => [c]) }) as unknown as BoundedResult;

describe('grid sorting and statistics', () => {
  it('orders numbers exactly, beyond 2^53 and across decimal places', () => {
    expect(compareNumeric('9007199254740993', '9007199254740992')).toBe(1);
    expect(compareNumeric('1.10', '1.9')).toBe(-1);
    expect(compareNumeric('-2', '1')).toBe(-1);
    const r = result('BIGINT', [t('10'), NULL, t('9'), t('100')]);
    expect(sortedOrder(r, { column: 0, descending: false })).toEqual([2, 0, 3, 1]);
    expect(sortedOrder(r, { column: 0, descending: true })).toEqual([3, 0, 2, 1]);
    expect(sortedOrder(r, null)).toBeNull();
  });
  it('orders text by code points, not as numbers', () => {
    expect(sortedOrder(result('VARCHAR', [t('b'), t('10'), t('9')]), { column: 0, descending: false })).toEqual([1, 2, 0]);
  });
  it('sums decimals exactly and marks floating point approximate', () => {
    const d = columnStats(result('DECIMAL(10,2)', [t('0.10'), t('0.20'), NULL, t('0.20')]), 0);
    expect(d).toMatchObject({ values: 3, nulls: 1, distinct: 2, min: '0.10', max: '0.20', sum: '0.50', approximate: false });
    expect(columnStats(result('DOUBLE', [t('1.5'), t('2.5')]), 0)).toMatchObject({ sum: '4', approximate: true });
    expect(columnStats(result('VARCHAR', [t('x'), { kind: 'text', text: 'y', truncated: true }]), 0)).toMatchObject({ sum: null, incomplete: true, values: 1 });
  });
});

describe('non-finite DOUBLE values', () => {
  // DuckDB's own order (checked on the engine in tests/unit/insight/nonfinite.test.ts).
  const cells = [t('nan'), t('5.0'), t('inf'), NULL, t('-inf')];
  it('sorts as DuckDB does, NULL last', () => {
    const r = result('DOUBLE', cells);
    expect(sortedOrder(r, { column: 0, descending: false })).toEqual([4, 1, 2, 0, 3]);
    expect(sortedOrder(r, { column: 0, descending: true })).toEqual([0, 2, 1, 4, 3]);
  });
  it('takes min and max in that order, sums only finite values and says how many were left out', () => {
    expect(columnStats(result('DOUBLE', cells), 0)).toMatchObject({ values: 4, nulls: 1, min: '-inf', max: 'nan', sum: '5', average: '5', nonFinite: 3, overflow: false });
  });
  it('gives no sum or average when nothing is finite', () => {
    expect(columnStats(result('DOUBLE', [t('inf'), t('-inf'), t('nan')]), 0)).toMatchObject({ sum: null, average: null, nonFinite: 3, min: '-inf', max: 'nan' });
  });
  it('gives no total when adding finite values overflows, and keeps the average finite', () => {
    const s = columnStats(result('DOUBLE', [t('1e+308'), t('1e+308')]), 0);
    expect(s).toMatchObject({ sum: null, overflow: true, nonFinite: 0, average: '1e+308' });
    const top = columnStats(result('DOUBLE', [t('1.7976931348623157e+308')]), 0);
    expect(Number.isFinite(Number(top.sum))).toBe(true);
  });
  it('keeps integer and decimal sums exact', () => {
    expect(columnStats(result('HUGEINT', [t('9007199254740993'), t('9007199254740993')]), 0)).toMatchObject({ sum: '18014398509481986', approximate: false, nonFinite: 0 });
    expect(columnStats(result('DECIMAL(38,2)', [t('12345678901234567890.01'), t('0.02')]), 0).sum).toBe('12345678901234567890.03');
  });
});

describe('Markdown copy', () => {
  it('escapes pipes and line breaks, keeps NULL distinct from empty, and caps rows with a note', () => {
    const r = { columns: [{ name: 'a|b', type: 'VARCHAR' }], rows: [[t('x|y\nz')], [NULL], [t('')]], truncation: { rows: false, columns: null, cells: 0, display: false, bytes: false }, limits: { rows: 1000, columns: 200, cellChars: 500, displayChars: 1, bytes: 1 } } as unknown as BoundedResult;
    expect(resultToMarkdownTable(r)).toBe('| a\\|b |\n| --- |\n| x\\|y<br>z |\n| *NULL* |\n|  |\n');
    const many = { ...r, rows: Array.from({ length: 205 }, () => [t('1')]) } as unknown as BoundedResult;
    expect(resultToMarkdownTable(many)).toContain('*200 of 205 loaded rows.*');
  });
});
