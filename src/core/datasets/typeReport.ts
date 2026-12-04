// "Why is this column this type?" (P-140): for each column of an imported table, exact counts that
// explain the type DuckDB gave it and what might surprise (leading zeros, decimals kept as exact
// text, decimal commas, integers beyond 64 bits, spaces, empty strings). No confidence score is
// invented: only counts over every row.
import type { EngineSession } from '../engine/session';
import type { Lease, OperationHandle, QueryShape, Rows } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import type { TableLocation } from '../profiling/sql';
import { columnsSql, identitySql, tableRef } from '../profiling/sql';
import { checksBounds } from '../insight/service';
import { RefusedError } from '../util/errors';
import { quoteIdent } from './naming';

export const MAX_REPORT_COLUMNS = 100;

export interface ColumnReport {
  readonly name: string;
  readonly type: string;
  readonly rows: string;
  readonly nulls: string;
  /** What explains the type, in words. */
  readonly explanation: string;
  /** Things worth checking, in words. */
  readonly cautions: readonly string[];
}

export interface TypeReport {
  readonly relation: string;
  readonly columns: readonly ColumnReport[];
  readonly skipped: number;
}

const n = (v: string) => v.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const values = (v: string, one = 'value', many = 'values') => `${n(v)} ${v === '1' ? one : many}`;

export function textReportSql(t: TableLocation, column: string): string {
  const c = quoteIdent(column);
  const v = `trim(CAST(${c} AS VARCHAR))`;
  const match = (re: string) => `regexp_full_match(${v}, '${re}')`;
  const count = (p: string) => `CAST(count(*) FILTER (WHERE ${p}) AS VARCHAR)`;
  const parts = [
    'CAST(count(*) AS VARCHAR)',
    `CAST(count(*) - count(${c}) AS VARCHAR)`,
    count(`CAST(${c} AS VARCHAR) = ''`),
    count(`CAST(${c} AS VARCHAR) <> ${v}`),
    count(match('[+-]?[0-9]+')),
    count(match('0[0-9]+')),
    count(`${match('[+-]?[0-9]+')} AND TRY_CAST(${v} AS BIGINT) IS NULL`),
    count(match('[+-]?([0-9]+\\.[0-9]*|\\.[0-9]+)')),
    count(match('[+-]?([0-9]{1,3}(\\.[0-9]{3})+|[0-9]+),[0-9]+')),
    count(match('[+-]?[0-9]{1,3}(,[0-9]{3})+(\\.[0-9]+)?')),
    count(match('[0-9]{1,2}[/.][0-9]{1,2}[/.][0-9]{2,4}')),
    `(SELECT string_agg(x, ', ') FROM (SELECT DISTINCT '"' || left(${v}, 40) || '"' AS x FROM ${tableRef(t)} WHERE ${c} IS NOT NULL AND ${v} <> '' AND NOT ${match('[+-]?([0-9]+(\\.[0-9]*)?|\\.[0-9]+)')} ORDER BY 1 LIMIT 3))`,
  ];
  return `/*qv:types*/ SELECT ${parts.join(', ')} FROM ${tableRef(t)}`;
}

export function explainText(name: string, type: string, r: readonly (string | null)[]): ColumnReport {
  const [rows = '0', nulls = '0', empty = '0', padded = '0', ints = '0', leading = '0', big = '0', decimals = '0', comma = '0', thousands = '0', dates = '0', examples = null] = r;
  const filled = BigInt(rows ?? '0') - BigInt(nulls ?? '0') - BigInt(empty ?? '0');
  const numeric = BigInt(ints ?? '0') + BigInt(decimals ?? '0');
  const cautions: string[] = [];
  let explanation: string;
  if (filled === 0n) explanation = 'No values: every cell is NULL or empty, so it was kept as text.';
  else if (leading !== '0') explanation = `Kept as text so ${values(leading!, 'leading zero value keeps', 'leading zero values keep')} their zeros.`;
  else if (big !== '0') explanation = `Kept as exact text: ${values(big!, 'whole number is', 'whole numbers are')} beyond the 64-bit range.`;
  else if (decimals !== '0' && numeric === filled) explanation = `Every value is a number with some decimals (${values(decimals!)}). CSV and TSV decimals are kept as exact text rather than rounded to floating point; CAST to DECIMAL when you need arithmetic.`;
  else if (comma !== '0' && BigInt(comma!) + numeric >= filled) explanation = `Numbers written with a decimal comma (${values(comma!)}) are kept as text. Replace the comma, then CAST to DECIMAL.`;
  else if (thousands !== '0' && BigInt(thousands!) + numeric >= filled) explanation = `Numbers with thousands separators (${values(thousands!)}) are kept as text. Remove the separators, then CAST.`;
  else if (dates !== '0' && BigInt(dates!) === filled) explanation = 'Dates in a day/month order the importer does not guess are kept as text. Use strptime with the right format.';
  else if (numeric * 10n >= filled * 8n && numeric < filled) {
    explanation = `Mostly numbers, but ${values((filled - numeric).toString(), 'value is', 'values are')} not${examples ? ` (${examples})` : ''}, so the column stayed text.`;
  } else explanation = 'The values are text.';
  if (padded !== '0') cautions.push(`${values(padded!, 'value has', 'values have')} leading or trailing spaces.`);
  if (empty !== '0') cautions.push(`${values(empty!, 'empty string', 'empty strings')}, which is different from NULL.`);
  return { name, type, rows: rows!, nulls: nulls!, explanation, cautions };
}

export function explainTyped(name: string, type: string, rows: string, nulls: string, format: string): ColumnReport {
  const json = format === 'json' || format === 'ndjson';
  const explanation = /^(DOUBLE|FLOAT)/i.test(type) && json
    ? 'JSON numbers with a fraction or exponent are read as floating point (about 15–17 significant digits).'
    : format === 'parquet'
      ? 'The type stored in the Parquet file.'
      : `Every non-empty value reads as ${type}.`;
  return { name, type, rows, nulls, explanation, cautions: [] };
}

export async function readTypeReport(lease: { query(sql: string, shape: QueryShape): Promise<Rows> }, target: TableLocation, format: string): Promise<TypeReport> {
  const ids = await lease.query(identitySql(target), { columns: 1, maxRows: 2 });
  if (ids.length !== 1 || ids[0]?.[0] !== target.identity.oid) throw new RefusedError(`"${target.relation}" is no longer the table that was selected. Refresh the dataset list.`);
  const cols = (await lease.query(columnsSql(target.identity.oid), { columns: 2, maxRows: 100_000 })).map((r) => ({ name: r[0] ?? '', type: r[1] ?? '' }));
  const out: ColumnReport[] = [];
  for (const c of cols.slice(0, MAX_REPORT_COLUMNS)) {
    if (/^VARCHAR/i.test(c.type) && format !== 'parquet') {
      const r = await lease.query(textReportSql(target, c.name), { columns: 12, maxRows: 1, exactRows: 1 });
      out.push(explainText(c.name, c.type, r[0] ?? []));
    } else {
      const r = await lease.query(`SELECT CAST(count(*) AS VARCHAR), CAST(count(*) - count(${quoteIdent(c.name)}) AS VARCHAR) FROM ${tableRef(target)}`, { columns: 2, maxRows: 1, exactRows: 1 });
      out.push(explainTyped(c.name, c.type, r[0]?.[0] ?? '0', r[0]?.[1] ?? '0', format));
    }
  }
  return { relation: target.relation, columns: out, skipped: Math.max(0, cols.length - MAX_REPORT_COLUMNS) };
}

export function typeReport(session: EngineSession, profile: ReleaseProfile, target: TableLocation, format: string): OperationHandle<TypeReport> {
  return session.submit<TypeReport>('checks', (lease: Lease) => readTypeReport(lease, target, format), checksBounds(profile), `column types of ${target.relation}`);
}
