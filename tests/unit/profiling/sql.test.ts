// Column profiler SQL: quoting, exact VARCHAR casts, engine-side cuts, caps and type handling.
// (The statements were also run against DuckDB-WASM 1.5.4 in Node during development; these tests
// pin their exact text.)
import { describe, expect, it } from 'vitest';
import {
  classifyType, columnsSql, columnStatsSql, COLUMN_STATS_WIDTH, histogramSql, identitySql, momentsSql, summarySql, TOP_VALUES, topValuesSql, VALUE_CHARS,
} from '../../../src/core/profiling/sql';

const t = { relation: 'my "t"', identity: { database: 'mem"db', schema: "o'brien", oid: '42' } };
const REF = `"mem""db"."o'brien"."my ""t"""`;

describe('classifyType', () => {
  it.each([
    ['BIGINT', 'integer'], ['HUGEINT', 'integer'], ['UBIGINT', 'integer'], ['DOUBLE', 'decimal'], ['DECIMAL(10,2)', 'decimal'], ['FLOAT', 'decimal'],
    ['VARCHAR', 'text'], ['BOOLEAN', 'boolean'], ['DATE', 'temporal'], ['TIMESTAMP WITH TIME ZONE', 'temporal'], ['INTERVAL', 'temporal'],
    ['INTEGER[]', 'other'], ['STRUCT(a INTEGER)', 'other'], ['BLOB', 'other'], ['UUID', 'other'], ["ENUM('a', 'b')", 'other'],
  ])('%s → %s', (type, cls) => expect(classifyType(type)).toBe(cls));
});

describe('profile SQL', () => {
  it('re-reads identity with escaped string literals, and columns by a numeric oid only', () => {
    expect(identitySql(t)).toBe(`SELECT CAST(table_oid AS VARCHAR) FROM duckdb_tables() WHERE database_name = 'mem"db' AND schema_name = 'o''brien' AND table_name = 'my "t"'`);
    expect(columnsSql('42')).toContain('WHERE table_oid = 42 ORDER BY column_index');
    expect(() => columnsSql('42; DROP TABLE x')).toThrow(/Invalid table oid/);
  });

  it('summary counts rows and distinct full rows, as VARCHAR, on the quoted table', () => {
    expect(summarySql(t, 3)).toBe(`SELECT CAST(count(*) AS VARCHAR), CAST((SELECT count(*) FROM (SELECT DISTINCT * FROM ${REF})) AS VARCHAR) FROM ${REF}`);
    expect(summarySql(t, 0)).not.toContain('DISTINCT');
  });

  it('column statistics: every value cast to VARCHAR, min/max cut by the engine, quoted column', () => {
    const sql = columnStatsSql(t, 'na"me', 'VARCHAR');
    expect(sql.startsWith('SELECT CAST(count(*) AS VARCHAR) AS c0, CAST(count("na""me") AS VARCHAR) AS c1')).toBe(true);
    expect(sql).toContain(`CAST(count(DISTINCT "na""me") AS VARCHAR) AS c3`);
    expect(sql).toContain(`CAST(count("na""me") - count(DISTINCT "na""me") AS VARCHAR) AS c4`);
    expect(sql).toContain(`left(CAST(min("na""me") AS VARCHAR), ${VALUE_CHARS + 1}) AS c5`);
    expect(sql).toContain(`CAST(max(length("na""me")) AS VARCHAR) AS c8`);
    expect(sql.endsWith(`FROM ${REF}`)).toBe(true);
    expect(sql.match(/ AS c\d+/g)).toHaveLength(COLUMN_STATS_WIDTH);
  });

  it('no range or lengths for types that cannot be ordered meaningfully; no lengths for numbers', () => {
    const other = columnStatsSql(t, 'l', 'INTEGER[]');
    expect(other).not.toContain('min(');
    expect(other).toContain('CAST(NULL AS VARCHAR) AS c5');
    expect(columnStatsSql(t, 'n', 'BIGINT')).not.toContain('length(');
  });

  it('moments: HUGEINT averaged as DOUBLE (overflow), floats restricted to finite values', () => {
    expect(momentsSql(t, 'h', 'HUGEINT')).toContain('avg(CAST("h" AS DOUBLE))');
    expect(momentsSql(t, 'b', 'BIGINT')).toContain('CAST(avg("b") AS VARCHAR)');
    expect(momentsSql(t, 'f', 'DOUBLE')).toContain('CAST(stddev_samp("f") FILTER (WHERE isfinite("f")) AS VARCHAR)');
  });

  it('top values: grouped on the raw value, counted exactly, cut, NULL last, LIMITed', () => {
    const sql = topValuesSql(t, 'c', 'VARCHAR');
    expect(sql).toBe(`SELECT left(CAST(v AS VARCHAR), ${VALUE_CHARS + 1}), CAST(n AS VARCHAR) FROM (SELECT "c" AS v, count(*) AS n FROM ${REF} GROUP BY "c") ORDER BY n DESC, v ASC NULLS LAST LIMIT ${TOP_VALUES}`);
    expect(topValuesSql(t, 'l', 'INTEGER[]')).toContain('ORDER BY n DESC, CAST(v AS VARCHAR) ASC NULLS LAST');
  });

  it('histogram: 12 bins over finite values, counts as VARCHAR', () => {
    const sql = histogramSql(t, 'x');
    expect(sql).toContain('FROM range(12) AS g(bin)');
    expect(sql).toContain('least(floor((v.x / 2 - s.lo / 2) / (s.hi / 2 - s.lo / 2) * 12), 11)');
    expect(sql).toContain('CAST(count(k.bin) AS VARCHAR)');
    expect(sql).toContain(`FROM ${REF} WHERE "x" IS NOT NULL`);
  });
});
