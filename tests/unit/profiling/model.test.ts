// Parsing engine rows into the profile model (exact text, NULL handling, values beyond 2^53),
// percentages, outdated detection and the JSON / Markdown exports.
import { describe, expect, it } from 'vitest';
import type { DataEpoch, Generation } from '../../../src/core/engine/types';
import { isOutdated, parseColumn, parseHistogram, parseSummary, sumExact, type DatasetProfile } from '../../../src/core/profiling/profile';
import {
  barPercent, entryFor, percentText, profileCurrency, profileToJson, profileToMarkdown, profilableEntries, rangeText, topValueHeights, topValuesSummary,
} from '../../../src/features/profiler/model';
import type { DatasetEntry } from '../../../src/core/datasets/types';

const g = (n: number) => n as Generation;
const ep = (n: number) => n as DataEpoch;
const BIG = '170141183460469231731687303715884105727';
const BEYOND = '9007199254740993'; // 2^53 + 1

const statsRow = (o: Partial<Record<'rows' | 'nonNull' | 'nulls' | 'distinct' | 'dup' | 'min' | 'max' | 'minLen' | 'maxLen', string | null>> = {}) => [[
  o.rows ?? '5', o.nonNull ?? '4', o.nulls ?? '1', o.distinct ?? '3', o.dup ?? '1', o.min === undefined ? '1' : o.min, o.max === undefined ? '9' : o.max, o.minLen ?? null, o.maxLen ?? null,
]];

const hist = (lo: string, hi: string, counts: string[]) => counts.map((c, i) => [String(i), lo, hi, c, '0']);

describe('parsing', () => {
  it('summary: duplicate rows = rows − distinct rows, exact beyond 2^53', () => {
    expect(parseSummary([[BIG, '3']])).toEqual({ rows: BIG, distinctRows: '3', duplicateRows: '170141183460469231731687303715884105724' });
    expect(() => parseSummary([])).toThrow();
    expect(() => parseSummary([['1.5', '1']])).toThrow(/Unexpected engine value/);
  });

  it('a numeric column keeps exact text for counts and range, including values beyond 2^53', () => {
    const c = parseColumn(
      { name: 'big', type: 'HUGEINT' },
      statsRow({ rows: BIG, nonNull: BIG, nulls: '0', distinct: BEYOND, dup: '1', min: '-5', max: BIG }),
      [[BEYOND, '2'], [null, '1']],
      { ok: true, rows: [['4.25e+37', '9007199254740992.0', '8.5e+37']] },
      { ok: true, rows: hist('-5.0', '1.0', ['3', '0', '0', '0', '0', '0', '0', '0', '0', '0', '0', '1']) },
    );
    expect(c).toMatchObject({ typeClass: 'integer', rows: BIG, distinct: BEYOND, min: { kind: 'text', text: '-5' }, max: { kind: 'text', text: BIG }, mean: '4.25e+37', median: '9007199254740992.0' });
    expect(c.topValues).toEqual([{ value: { kind: 'text', text: BEYOND, truncated: false }, count: '2' }, { value: { kind: 'null' }, count: '1' }]);
    expect(c.histogram?.bins).toHaveLength(12);
    expect(c.momentsError).toBeNull();
  });

  it('an all-NULL column: NULL range, no moments, no histogram', () => {
    const c = parseColumn({ name: 'n', type: 'INTEGER' }, statsRow({ nonNull: '0', nulls: '5', distinct: '0', dup: '0', min: null, max: null }), [[null, '5']]);
    expect(c.min).toEqual({ kind: 'null' });
    expect(rangeText(c)).toBe('No values (all NULL)');
    expect(c.histogram).toBeNull();
    expect(c.topValuesCapped).toBe(false);
  });

  it('text: cut values are marked, lengths kept; top values capped when more groups exist', () => {
    const long = 'x'.repeat(201);
    const c = parseColumn({ name: 's', type: 'VARCHAR' }, statsRow({ distinct: '20', min: '', max: long, minLen: '0', maxLen: '5000' }), [['a', '3']]);
    expect(c.min).toEqual({ kind: 'text', text: '', truncated: false });
    expect(c.max).toEqual({ kind: 'text', text: 'x'.repeat(200), truncated: true });
    expect([c.minLength, c.maxLength, c.mean]).toEqual(['0', '5000', null]);
    expect(rangeText(c)).toBe(`(empty string) … ${'x'.repeat(200)}…`);
    expect(c.topValuesCapped).toBe(true);
  });

  it('other types have no range; a failed moments query is recorded, not fatal', () => {
    const o = parseColumn({ name: 'l', type: 'INTEGER[]' }, statsRow({ min: null, max: null }), []);
    expect([o.min, o.max, rangeText(o)]).toEqual([null, null, 'Not computed for this type']);
    const f = parseColumn({ name: 'f', type: 'DOUBLE' }, statsRow(), [], { ok: false, error: 'Out of Range Error' }, null);
    expect(f).toMatchObject({ finiteOnly: true, momentsError: 'Out of Range Error', mean: null, histogram: null });
  });

  it('rejects malformed statistics', () => {
    expect(() => parseColumn({ name: 'x', type: 'INTEGER' }, [['1']], [])).toThrow(/unexpected shape/);
  });

  it('histogram: null without finite values, one bin when all values are equal, non-finite count kept', () => {
    expect(parseHistogram(Array.from({ length: 12 }, (_, i) => [String(i), null, null, '0', '0']))).toBeNull();
    const same = parseHistogram(hist('5.0', '5.0', ['5', ...Array<string>(11).fill('0')]));
    expect(same?.bins).toEqual([{ lo: '5.0', hi: '5.0', count: '5' }]);
    const bad = parseHistogram(Array.from({ length: 12 }, (_, i) => [String(i), '-2.0', '1.5', i === 0 ? '1' : '0', '3']));
    expect(bad?.nonFinite).toBe('3');
    expect(() => parseHistogram([])).toThrow();
  });

  it('sums NULL cells exactly', () => {
    expect(sumExact([BIG, '1', '0'])).toBe('170141183460469231731687303715884105728');
  });
});

describe('percentages and bars', () => {
  it('exact to two decimals with BigInt; rounding never hides a share or claims completeness', () => {
    expect(percentText('1', '3')).toBe('33.33%');
    expect(percentText('2', '3')).toBe('66.67%');
    expect(percentText('0', '5')).toBe('0.00%');
    expect(percentText('5', '5')).toBe('100.00%');
    expect(percentText('1', BIG)).toBe('<0.01%');
    expect(percentText((BigInt(BIG) - 1n).toString(), BIG)).toBe('>99.99%');
    expect(percentText('0', '0')).toBe('—');
    expect(barPercent('1', '4')).toBe(25);
  });

  it('sparkline heights relative to the most frequent value, with a text alternative', () => {
    expect(topValueHeights([{ value: { kind: 'null' }, count: '4' }, { value: { kind: 'text', text: 'a', truncated: false }, count: '1' }])).toEqual([100, 25]);
    const c = parseColumn({ name: 's', type: 'VARCHAR' }, statsRow({ distinct: '9' }), [['a', '1000'], [null, '2']]);
    expect(topValuesSummary(c)).toBe('Most common: a (1,000), NULL (2), and other values.');
  });
});

const profile = (o: Partial<DatasetProfile> = {}): DatasetProfile => ({
  relation: 'orders|x',
  identity: { database: 'memory', schema: 'main', oid: '42' },
  stamp: { generation: g(1), epoch: ep(3) },
  profiledAt: '2026-11-28T10:00:00.000Z',
  rows: BIG,
  distinctRows: BIG,
  duplicateRows: '0',
  missingValues: '1',
  columnCount: 1,
  columns: [parseColumn({ name: 'na|me', type: 'BIGINT' }, statsRow({ rows: BIG, max: BEYOND }), [[BEYOND, '2']])],
  skippedColumns: [],
  scope: 'full-table-exact',
  limits: { maxColumns: 200, topValues: 8, valueChars: 200, histogramBins: 12 },
  ...o,
});

describe('outdated detection', () => {
  it('a profile is outdated when the generation or epoch moved, or no engine runs', () => {
    const s = { generation: g(1), epoch: ep(3) };
    expect(isOutdated(s, { generation: g(1), epoch: ep(3) })).toBe(false);
    expect(isOutdated(s, { generation: g(1), epoch: ep(4) })).toBe(true);
    expect(isOutdated(s, { generation: g(2), epoch: ep(3) })).toBe(true);
    expect(isOutdated(s, { generation: null, epoch: ep(3) })).toBe(true);
  });

  it('view currency: data changed, or the table replaced (different oid) or gone', () => {
    const p = profile();
    const entry = { identity: { database: 'memory', schema: 'main', oid: '42' } };
    expect(profileCurrency(p, { generation: g(1), epoch: ep(3) }, entry)).toEqual({ outdated: false, message: null });
    expect(profileCurrency(p, { generation: g(1), epoch: ep(4) }, entry).message).toMatch(/^Outdated: data changed since profiling/);
    expect(profileCurrency(p, { generation: g(1), epoch: ep(3) }, { identity: { ...entry.identity, oid: '43' } }).message).toMatch(/replaced or removed/);
    expect(profileCurrency(p, { generation: g(1), epoch: ep(3) }, null).outdated).toBe(true);
  });

  it('only ready tables with an identity can be profiled', () => {
    const base = { kind: 'table', origin: 'imported', verdictEligible: true, identity: { database: 'memory', schema: 'main', oid: '1' } } as const;
    const entries: DatasetEntry[] = [
      { ...base, relation: 'a', state: 'ready' },
      { ...base, relation: 'b', state: 'needs-reimport' },
      { ...base, relation: 'v', state: 'ready', kind: 'view' },
      { relation: 'c', kind: 'table', origin: 'sql', state: 'ready', verdictEligible: false },
    ];
    expect(profilableEntries(entries).map((e) => e.relation)).toEqual(['a']);
    expect(entryFor(entries, 'b')).toBeNull();
    expect(entryFor(entries, null)).toBeNull();
  });
});

describe('exports', () => {
  it('JSON keeps every count as an exact string (never a lossy number)', () => {
    const json = profileToJson(profile());
    const parsed = JSON.parse(json) as { summary: { rows: unknown }; scope: string; columns: { max: unknown; topValues: { count: unknown }[] }[] };
    expect(parsed.summary.rows).toBe(BIG);
    expect(parsed.scope).toBe('Full table, exact');
    expect(parsed.columns[0]?.max).toEqual({ text: BEYOND, truncated: false });
    expect(parsed.columns[0]?.topValues[0]?.count).toBe('2');
    expect(json).not.toMatch(/:\s*1\.7\d*e\+38/);
  });

  it('Markdown: grouped exact counts, escaped pipes, notes on capped columns', () => {
    const md = profileToMarkdown(profile({ columnCount: 3, skippedColumns: [{ name: 'x', type: 'INTEGER' }, { name: 'y', type: 'INTEGER' }] }));
    expect(md).toContain('# Profile: orders\\|x');
    expect(md).toContain('- Rows: 170,141,183,460,469,231,731,687,303,715,884,105,727');
    expect(md).toContain('| na\\|me | BIGINT |');
    expect(md).toContain('9007199254740993');
    expect(md).toContain('1 of 3 columns were profiled');
    expect(md).toContain('Not profiled: x, y');
  });
});
