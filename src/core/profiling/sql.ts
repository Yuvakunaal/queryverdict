// SQL for the column profiler (workspace studio). Every statement is a bounded aggregate over one
// table: identifiers are quoted with quoteIdent, every returned value is cast to VARCHAR by the
// engine (exact text, never a JavaScript number), and text values are cut by left() inside the
// engine so a single huge value is never transferred. Each builder returns a statement with a
// fixed, documented column order that src/core/profiling/profile.ts parses.
import { quoteIdent } from '../datasets/naming';

/** Columns profiled per run; later columns are listed as not profiled. */
export const MAX_PROFILED_COLUMNS = 200;
/** Most common values read per column. */
export const TOP_VALUES = 8;
/** Characters kept of a minimum, maximum or common value (one more is read to detect a cut). */
export const VALUE_CHARS = 200;
/** Equal-width histogram bins for numeric columns. */
export const HISTOGRAM_BINS = 12;

/** How a DuckDB type is profiled (and which icon the UI shows). */
export type TypeClass = 'integer' | 'decimal' | 'text' | 'temporal' | 'boolean' | 'other';

const INTEGER = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT)$/;
const DECIMAL = /^(FLOAT|REAL|DOUBLE|DECIMAL|NUMERIC)(\s*\(\s*\d+\s*(,\s*\d+\s*)?\))?$/;
const TEMPORAL = /^(DATE|TIME|TIMETZ|TIME WITH TIME ZONE|TIMESTAMP|TIMESTAMPTZ|TIMESTAMP WITH TIME ZONE|TIMESTAMP_S|TIMESTAMP_MS|TIMESTAMP_NS|INTERVAL)$/;

/** Classifies a catalog type name; anything not recognised is 'other' (counted, never ranged). */
export function classifyType(type: string): TypeClass {
  const t = type.trim().toUpperCase();
  if (INTEGER.test(t)) return 'integer';
  if (DECIMAL.test(t)) return 'decimal';
  if (t === 'BOOLEAN' || t === 'BOOL') return 'boolean';
  if (t === 'VARCHAR' || t === 'TEXT' || t === 'STRING' || /^VARCHAR\s*\(\s*\d+\s*\)$/.test(t)) return 'text';
  if (TEMPORAL.test(t)) return 'temporal';
  return 'other';
}

export const isNumericClass = (c: TypeClass) => c === 'integer' || c === 'decimal';

export interface TableLocation {
  readonly relation: string;
  readonly identity: { readonly database: string; readonly schema: string; readonly oid: string };
}

const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** The fully qualified, quoted table reference. */
export const tableRef = (t: TableLocation) => `${quoteIdent(t.identity.database)}.${quoteIdent(t.identity.schema)}.${quoteIdent(t.relation)}`;

/** Reads the table's current oid (expect exactly one row). */
export const identitySql = (t: TableLocation) =>
  `SELECT CAST(table_oid AS VARCHAR) FROM duckdb_tables() WHERE database_name = ${lit(t.identity.database)} AND schema_name = ${lit(t.identity.schema)} AND table_name = ${lit(t.relation)}`;

/** Reads the table's columns in order: name, type. */
export const columnsSql = (oid: string) => {
  if (!/^\d+$/.test(oid)) throw new Error(`Invalid table oid: ${oid}`);
  return `SELECT CAST(column_name AS VARCHAR), CAST(data_type AS VARCHAR) FROM duckdb_columns() WHERE table_oid = ${oid} ORDER BY column_index`;
};

/** Dataset summary: [rows, distinct rows]. Distinct rows compare every column of the table. */
export const summarySql = (t: TableLocation, columnCount: number) =>
  columnCount > 0
    ? `SELECT CAST(count(*) AS VARCHAR), CAST((SELECT count(*) FROM (SELECT DISTINCT * FROM ${tableRef(t)})) AS VARCHAR) FROM ${tableRef(t)}`
    : `SELECT CAST(count(*) AS VARCHAR), CAST(count(*) AS VARCHAR) FROM ${tableRef(t)}`;

const cut = (expr: string) => `left(CAST(${expr} AS VARCHAR), ${VALUE_CHARS + 1})`;
const NULL_TEXT = 'CAST(NULL AS VARCHAR)';

const select = (parts: readonly string[]) => parts.map((p, i) => `${p} AS c${i}`).join(', ');

/**
 * Per-column statistics, COLUMN_STATS_WIDTH columns in this order:
 * rows, non-null, nulls, distinct (non-null), duplicate values (non-null − distinct), min, max,
 * min length, max length. Values that do not apply to the type are NULL. min and max are cut to
 * VALUE_CHARS + 1 characters. Every value here is exact.
 */
export function columnStatsSql(t: TableLocation, column: string, type: string): string {
  const c = quoteIdent(column);
  const cls = classifyType(type);
  const ranged = cls !== 'other';
  return `SELECT ${select([
    'CAST(count(*) AS VARCHAR)',
    `CAST(count(${c}) AS VARCHAR)`,
    `CAST(count(*) - count(${c}) AS VARCHAR)`,
    `CAST(count(DISTINCT ${c}) AS VARCHAR)`,
    `CAST(count(${c}) - count(DISTINCT ${c}) AS VARCHAR)`,
    ranged ? cut(`min(${c})`) : NULL_TEXT,
    ranged ? cut(`max(${c})`) : NULL_TEXT,
    cls === 'text' ? `CAST(min(length(${c})) AS VARCHAR)` : NULL_TEXT,
    cls === 'text' ? `CAST(max(length(${c})) AS VARCHAR)` : NULL_TEXT,
  ])} FROM ${tableRef(t)}`;
}
export const COLUMN_STATS_WIDTH = 9;

/** FLOAT, REAL and DOUBLE can hold NaN and ±Infinity. */
export const isFloatType = (type: string) => /^(FLOAT|REAL|DOUBLE)$/i.test(type.trim());

/**
 * Numeric moments as DuckDB computes them, 3 columns: mean (avg), median, sample standard
 * deviation (stddev_samp). Kept separate from the exact statistics because they can fail (a
 * numeric overflow) without invalidating the rest of the profile. HUGEINT/UHUGEINT are averaged as
 * DOUBLE (their 128-bit accumulator can overflow); float columns use their finite values only.
 */
export function momentsSql(t: TableLocation, column: string, type: string): string {
  const c = quoteIdent(column);
  const input = /^U?HUGEINT$/i.test(type.trim()) ? `CAST(${c} AS DOUBLE)` : c;
  const only = isFloatType(type) ? ` FILTER (WHERE isfinite(${c}))` : '';
  return `SELECT ${select([`CAST(avg(${input})${only} AS VARCHAR)`, `CAST(median(${c})${only} AS VARCHAR)`, `CAST(stddev_samp(${input})${only} AS VARCHAR)`])} FROM ${tableRef(t)}`;
}
export const MOMENTS_WIDTH = 3;

/**
 * The TOP_VALUES most frequent values (NULL counts as one value): [value cut to VALUE_CHARS + 1,
 * count]. Ties are broken by value ascending (by its text for unorderable types), NULL last.
 */
export function topValuesSql(t: TableLocation, column: string, type: string): string {
  const c = quoteIdent(column);
  const tie = classifyType(type) === 'other' ? 'CAST(v AS VARCHAR)' : 'v';
  return `SELECT ${cut('v')}, CAST(n AS VARCHAR) FROM (SELECT ${c} AS v, count(*) AS n FROM ${tableRef(t)} GROUP BY ${c}) ORDER BY n DESC, ${tie} ASC NULLS LAST LIMIT ${TOP_VALUES}`;
}

/**
 * Equal-width histogram over the finite non-null values (as DOUBLE), HISTOGRAM_BINS rows in bin
 * order: [bin, lower edge, upper edge, count, non-finite values excluded]. Bin i covers
 * [lo + i·w, lo + (i+1)·w); the last bin includes the maximum. When every value is equal, all
 * values are in bin 0. Differences are taken on halved values so a range wider than the DOUBLE
 * maximum (for example -1e308 … 1e308) does not overflow. Edges are DOUBLE (approximate for
 * integers beyond 2^53); counts are exact.
 */
export function histogramSql(t: TableLocation, column: string): string {
  const c = quoteIdent(column);
  const n = HISTOGRAM_BINS;
  // For a range near the DOUBLE maximum the scaled width overflows; the edge is then weighted
  // between the two ends instead, which stays finite.
  const edge = (bin: string) => {
    const scaled = `s.lo + (s.hi / 2 - s.lo / 2) * (2 * ${bin}) / ${n}`;
    return `CASE WHEN isfinite(${scaled}) OR s.lo IS NULL THEN ${scaled} ELSE s.lo * (1 - ${bin} / ${n}.0) + s.hi * (${bin} / ${n}.0) END`;
  };
  return [
    `WITH v AS (SELECT CAST(${c} AS DOUBLE) AS x FROM ${tableRef(t)} WHERE ${c} IS NOT NULL),`,
    ` s AS (SELECT min(x) FILTER (WHERE isfinite(x)) AS lo, max(x) FILTER (WHERE isfinite(x)) AS hi, count(*) FILTER (WHERE NOT isfinite(x)) AS bad FROM v),`,
    ` k AS (SELECT CASE WHEN s.hi = s.lo THEN 0 ELSE CAST(least(floor((v.x / 2 - s.lo / 2) / (s.hi / 2 - s.lo / 2) * ${n}), ${n - 1}) AS INTEGER) END AS bin FROM v CROSS JOIN s WHERE isfinite(v.x))`,
    ` SELECT CAST(g.bin AS VARCHAR), CAST(${edge('g.bin')} AS VARCHAR), CAST(${edge('(g.bin + 1)')} AS VARCHAR), CAST(count(k.bin) AS VARCHAR), CAST(s.bad AS VARCHAR)`,
    ` FROM range(${n}) AS g(bin) CROSS JOIN s LEFT JOIN k ON k.bin = g.bin GROUP BY g.bin, s.lo, s.hi, s.bad ORDER BY g.bin`,
  ].join('');
}
