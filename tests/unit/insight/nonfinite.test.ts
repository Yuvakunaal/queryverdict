// The order and statistics the interface relies on for NaN and infinities, measured on the engine.
import { beforeAll, describe, expect, it } from 'vitest';
import { parseColumn } from '../../../src/core/profiling/profile';
import { columnStatsSql, COLUMN_STATS_WIDTH, histogramSql, HISTOGRAM_BINS, momentsSql, MOMENTS_WIDTH } from '../../../src/core/profiling/sql';
import { realDuck, type RealDuck } from './realDuck';

let db: RealDuck;
const table = (relation: string) => ({ relation, identity: { database: 'memory', schema: 'main', oid: '1' } });
const make = (name: string, values: string) => {
  db.exec(`CREATE OR REPLACE TABLE ${name}(x DOUBLE)`);
  db.exec(`INSERT INTO ${name} VALUES ${values}`);
};

beforeAll(async () => {
  db = await realDuck();
});

async function profile(name: string) {
  const t = table(name);
  const stats = await db.query(columnStatsSql(t, 'x', 'DOUBLE'), { columns: COLUMN_STATS_WIDTH, maxRows: 1 });
  const moments = await db.query(momentsSql(t, 'x', 'DOUBLE'), { columns: MOMENTS_WIDTH, maxRows: 1 });
  const histogram = await db.query(histogramSql(t, 'x'), { columns: 5, maxRows: HISTOGRAM_BINS });
  return parseColumn({ name: 'x', type: 'DOUBLE' }, stats, [], { ok: true, rows: moments }, { ok: true, rows: histogram });
}

describe('non-finite DOUBLEs on the engine', () => {
  it('orders -inf, finite, inf, NaN, then NULL', async () => {
    make('mix', "('nan'),(5),('inf'),(NULL),('-inf')");
    expect((await db.query('SELECT CAST(x AS VARCHAR) FROM mix ORDER BY x NULLS LAST', { maxRows: 9 })).map((r) => r[0])).toEqual(['-inf', '5.0', 'inf', 'nan', null]);
    const p = await profile('mix');
    expect([p.min, p.max]).toEqual([{ kind: 'text', text: '-inf', truncated: false }, { kind: 'text', text: 'nan', truncated: false }]);
    expect([p.mean, p.median, p.nonFinite]).toEqual(['5.0', '5.0', '3']);
  });

  it('reports how many were excluded when no value is finite', async () => {
    make('bad', "('nan'),('inf'),('-inf')");
    const p = await profile('bad');
    expect([p.mean, p.median, p.stddev, p.nonFinite, p.histogram]).toEqual([null, null, null, '3', null]);
    expect(p.overflowed).toEqual([]);
  });

  it('does not show an overflowed mean as a statistic', async () => {
    make('big', '(1e308),(1e308)');
    const p = await profile('big');
    expect(p.mean).toBeNull();
    expect(p.overflowed).toContain('mean');
  });

  it('keeps histogram edges finite across the whole DOUBLE range', async () => {
    make('wide', '(1.7e308),(-1.7e308),(0)');
    const rows = await db.query(histogramSql(table('wide'), 'x'), { columns: 5, maxRows: HISTOGRAM_BINS });
    for (const r of rows) expect([Number.isFinite(Number(r[1])), Number.isFinite(Number(r[2]))]).toEqual([true, true]);
    expect(rows.reduce((s, r) => s + Number(r[3]), 0)).toBe(3);
  });
});
