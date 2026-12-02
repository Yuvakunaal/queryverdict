// Chart model: defaults, loaded-rows scope, NULL/precision notes, the category cap and exact sums.
import { describe, expect, it } from 'vitest';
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
import {
  MAX_CATEGORIES,
  MAX_SERIES,
  buildChart,
  categoryLabel,
  chartNotes,
  chartScope,
  defaultX,
  defaultYs,
  looksLikeId,
  exactDecimalSum,
  niceTicks,
  numericColumns,
  parseValue,
} from '../../../src/features/results/chartModel';

const COLS = [
  { name: 'amount', type: 'DECIMAL(18,2)' },
  { name: 'region', type: 'VARCHAR' },
  { name: 'qty', type: 'BIGINT' },
];
const rows = [
  [t('10.50'), t('north'), t('3')],
  [t('2.25'), t('south'), NULL],
  [NULL, t('north'), t('9007199254740993')],
];

describe('defaults and columns', () => {
  it('defaults X to the first text column and Y to the first numeric column', () => {
    const r = result(COLS, rows);
    expect(numericColumns(r)).toEqual([0, 2]);
    expect(defaultX(r)).toBe(1);
    expect(defaultYs(r, 1)).toEqual([0]);
  });

  it('prefers a date column and falls back to the first column when all are numeric', () => {
    expect(defaultX(result([{ name: 'n', type: 'INTEGER' }, { name: 'd', type: 'DATE' }], []))).toBe(1);
    expect(defaultX(result([{ name: 'a', type: 'INTEGER' }, { name: 'b', type: 'DOUBLE' }], []))).toBe(0);
    expect(defaultYs(result([{ name: 'a', type: 'INTEGER' }, { name: 'b', type: 'DOUBLE' }], []), 0)).toEqual([1]);
  });

  it('never defaults Y to an identifier column', () => {
    const ids = result([{ name: 'order_id', type: 'BIGINT' }, { name: 'customerId', type: 'INTEGER' }, { name: 'region', type: 'VARCHAR' }], []);
    expect(defaultYs(ids, 2)).toEqual([]);
    const mixed = result([{ name: 'id', type: 'BIGINT' }, { name: 'region', type: 'VARCHAR' }, { name: 'revenue', type: 'DOUBLE' }], []);
    expect(defaultYs(mixed, 1)).toEqual([2]);
    expect(looksLikeId('paid')).toBe(false);
    expect(looksLikeId('valid')).toBe(false);
    expect(looksLikeId('zip_code')).toBe(true);
  });

  it('has no Y default without a numeric column', () => {
    expect(defaultYs(result([{ name: 's', type: 'VARCHAR' }], []), 0)).toEqual([]);
  });
});

describe('scope', () => {
  it('always states the loaded rows, and that the full result has more when truncated', () => {
    expect(chartScope(buildChart(result(COLS, rows), 'bar', { x: 1, ys: [0], sum: false }))).toBe('Chart of the 3 loaded rows.');
    expect(chartScope(buildChart(result(COLS, rows, { rows: true }), 'bar', { x: 1, ys: [0], sum: false }))).toBe(
      'Chart of the 3 loaded rows; the full result has more rows, which are not charted.',
    );
    expect(buildChart(result(COLS, rows, { bytes: true }), 'bar', { x: 1, ys: [0], sum: false }).moreRows).toBe(true);
    expect(buildChart(result(COLS, rows, { display: true }), 'bar', { x: 1, ys: [0], sum: false }).moreRows).toBe(true);
  });
});

describe('values', () => {
  it('skips NULL Y values and counts them in a note', () => {
    const m = buildChart(result(COLS, rows), 'bar', { x: 1, ys: [0], sum: false });
    expect(m.categories.map((c) => c.points[0]?.value)).toEqual([10.5, 2.25, null]);
    expect(m.counts[0]?.nulls).toBe(1);
    expect(chartNotes(m)).toContain('1 NULL value is skipped.');
  });

  it('keeps exact text and notes values beyond 2^53', () => {
    const m = buildChart(result(COLS, rows), 'bar', { x: 1, ys: [2], sum: false });
    expect(m.categories[2]?.points[0]).toEqual({ value: 9007199254740992, exact: '9007199254740993', approximate: true });
    expect(m.counts[0]?.imprecise).toBe(1);
    expect(chartNotes(m).join(' ')).toMatch(/1 value is beyond ±2\^53, so its bar or point is drawn approximately; the table shows the exact text\./);
  });

  it('skips non-finite, non-numeric and cut values, each with its own note', () => {
    const r = result([{ name: 'x', type: 'VARCHAR' }, { name: 'v', type: 'DOUBLE' }], [
      [t('a'), t('inf')],
      [t('b'), t('nan')],
      [t('c'), t('n/a')],
      [t('d'), t('12', true)],
      [t('e'), unsupported('DOUBLE')],
      [t('f'), t('-1.5e3')],
    ]);
    const m = buildChart(r, 'line', { x: 0, ys: [1], sum: false });
    expect(m.counts[0]).toEqual({ nulls: 0, notNumeric: 1, nonFinite: 2, imprecise: 0, unavailable: 2 });
    expect(m.categories[5]?.points[0]?.value).toBe(-1500);
    const notes = chartNotes(m).join(' ');
    expect(notes).toMatch(/2 values are not finite/);
    expect(notes).toMatch(/1 value is not a plain number/);
    expect(notes).toMatch(/2 values are not available exactly/);
  });

  it('parses only plain or exponent numbers', () => {
    expect(parseValue(t(' 42 '))).toMatchObject({ kind: 'number', value: 42 });
    expect(parseValue(t('.5'))).toMatchObject({ kind: 'number', value: 0.5 });
    expect(parseValue(t('1e309')).kind).toBe('non-finite');
    expect(parseValue(t('0x10')).kind).toBe('not-numeric');
    expect(parseValue(t('')).kind).toBe('not-numeric');
    expect(parseValue(t('-')).kind).toBe('not-numeric');
  });

  it('labels NULL, empty and cut X values', () => {
    expect(categoryLabel(NULL)).toBe('NULL');
    expect(categoryLabel(t(''))).toBe('(empty string)');
    expect(categoryLabel(t('abc', true))).toBe('abc…');
    expect(categoryLabel(unsupported('BLOB'))).toBe('(BLOB not shown)');
  });
});

describe('category and series caps', () => {
  it('draws at most 50 categories and says so', () => {
    const many = Array.from({ length: 120 }, (_, i) => [t(String(i)), t(`r${i}`), t('1')]);
    const m = buildChart(result(COLS, many), 'bar', { x: 1, ys: [0], sum: false });
    expect(m.categories).toHaveLength(MAX_CATEGORIES);
    expect(m.totalCategories).toBe(120);
    expect(chartNotes(m)).toContain('Only the first 50 of the 120 rows are drawn (limit 50).');
  });

  it(`draws at most ${MAX_SERIES} Y columns and ignores non-numeric ones`, () => {
    const cols = [{ name: 'x', type: 'VARCHAR' }, ...Array.from({ length: 6 }, (_, i) => ({ name: `v${i}`, type: 'INTEGER' }))];
    const r = result(cols, [[t('a'), ...Array.from({ length: 6 }, () => t('1'))]]);
    const m = buildChart(r, 'bar', { x: 0, ys: [0, 1, 2, 3, 4, 5, 6], sum: false });
    expect(m.series.map((s) => s.name)).toEqual(['v0', 'v1', 'v2', 'v3']);
    expect(m.droppedSeries).toBe(2);
  });
});

describe('sum by X over loaded rows', () => {
  it('groups by X value with exact decimal sums and labels the aggregation', () => {
    const m = buildChart(result(COLS, rows), 'bar', { x: 1, ys: [0, 2], sum: true });
    expect(m.categories.map((c) => [c.label, c.rows, c.points.map((p) => p.exact)])).toEqual([
      ['north', 2, ['10.50', '9007199254740996']],
      ['south', 1, ['2.25', null]],
    ]);
    expect(m.categories[0]?.points[1]?.approximate).toBe(true);
    const notes = chartNotes(m);
    expect(notes[0]).toBe('Sum of each Y column by region over the loaded rows only (not the full result).');
  });

  it('keeps NULL X separate from the text "NULL"', () => {
    const r = result([{ name: 'k', type: 'VARCHAR' }, { name: 'v', type: 'INTEGER' }], [[NULL, t('1')], [t('NULL'), t('2')], [NULL, t('3')]]);
    const m = buildChart(r, 'bar', { x: 0, ys: [1], sum: true });
    expect(m.categories.map((c) => c.points[0]?.exact)).toEqual(['4', '2']);
  });

  it('marks sums with exponent-notation values as approximate', () => {
    const r = result([{ name: 'k', type: 'VARCHAR' }, { name: 'v', type: 'DOUBLE' }], [[t('a'), t('1e2')], [t('a'), t('1')]]);
    const m = buildChart(r, 'bar', { x: 0, ys: [1], sum: true });
    expect(m.categories[0]?.points[0]).toEqual({ value: 101, exact: null, approximate: true });
    expect(m.approximateSums).toBe(true);
  });

  it('exactDecimalSum adds at the largest scale without floating point', () => {
    expect(exactDecimalSum(['0.1', '0.2'])).toBe('0.3');
    expect(exactDecimalSum(['9007199254740993', '1'])).toBe('9007199254740994');
    expect(exactDecimalSum(['-1.50', '0.25'])).toBe('-1.25');
    expect(exactDecimalSum(['-0.5', '0.5'])).toBe('0.0');
  });
});

describe('axis', () => {
  it('bars include zero; lines use the data range', () => {
    const r = result([{ name: 'x', type: 'VARCHAR' }, { name: 'v', type: 'INTEGER' }], [[t('a'), t('100')], [t('b'), t('120')]]);
    expect(buildChart(r, 'bar', { x: 0, ys: [1], sum: false }).domain[0]).toBe(0);
    expect(buildChart(r, 'line', { x: 0, ys: [1], sum: false }).domain[0]).toBeGreaterThan(0);
  });

  it('niceTicks covers the range with round steps', () => {
    expect(niceTicks(0, 10)).toEqual([0, 2, 4, 6, 8, 10]);
    const tk = niceTicks(-3, 7);
    expect(tk[0]).toBeLessThanOrEqual(-3);
    expect(tk[tk.length - 1]).toBeGreaterThanOrEqual(7);
    expect(niceTicks(0, 0)).toEqual([0, 1]);
  });
});
