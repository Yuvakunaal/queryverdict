// Data-quality flags of the column profiler (P-140): text that has leading or trailing spaces,
// placeholder values stored as data, spellings that differ only by case or spaces, and columns named
// like the table's identifier whose values repeat. Exact counts from one bounded statement per text
// column; a failure is recorded as "not checked", never as clean.
import { looksLikeId } from '../insight/joinChecks';
import type { Rows } from '../engine/types';
import { tableRef, type TableLocation } from './sql';
import { quoteIdent } from '../datasets/naming';

export const PLACEHOLDERS = ['', 'n/a', 'na', 'none', 'null', 'unknown', 'undefined', 'missing', 'not available', '-', '--', '?', 'tbd', 'nan'] as const;
export const FLAG_COLUMNS = 5;
const EXAMPLE_CHARS = 160;

export interface TextFlags {
  /** Values with leading or trailing spaces (exact text). */
  readonly padded: string;
  /** Values that are a placeholder such as "N/A", "unknown" or an empty string. */
  readonly placeholders: string;
  readonly placeholderExamples: string | null;
  /** Values (ignoring case and spaces) that are spelled more than one way. */
  readonly variantGroups: string;
  readonly variantExamples: string | null;
}

const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
const cutExample = (e: string) => `left(${e}, ${EXAMPLE_CHARS})`;

export function textFlagsSql(t: TableLocation, column: string): string {
  const c = quoteIdent(column);
  const v = `CAST(${c} AS VARCHAR)`;
  const placeholder = `lower(trim(${v})) IN (${PLACEHOLDERS.map(lit).join(', ')})`;
  const quoted = `'"' || ${v} || '"'`;
  const variants = `SELECT string_agg(DISTINCT ${quoted}, ', ' ORDER BY ${quoted}) AS ex, count(*) AS r, lower(trim(${v})) AS k FROM ${tableRef(t)} WHERE ${c} IS NOT NULL GROUP BY lower(trim(${v})) HAVING count(DISTINCT ${v}) > 1`;
  return `/*qv:flags*/ SELECT
CAST(count(*) FILTER (WHERE ${v} <> trim(${v})) AS VARCHAR) AS c0,
CAST(count(*) FILTER (WHERE ${placeholder}) AS VARCHAR) AS c1,
(SELECT ${cutExample("string_agg(q, ', ')")} FROM (SELECT DISTINCT ${quoted} AS q FROM ${tableRef(t)} WHERE ${placeholder} ORDER BY 1 LIMIT 5)) AS c2,
CAST((SELECT count(*) FROM (${variants})) AS VARCHAR) AS c3,
(SELECT ${cutExample("string_agg(ex, '; ')")} FROM (SELECT ex FROM (${variants}) ORDER BY r DESC, k LIMIT 3)) AS c4
FROM ${tableRef(t)}`;
}

export function parseTextFlags(rows: Rows): TextFlags | null {
  const r = rows[0];
  if (rows.length !== 1 || !r || r.length !== FLAG_COLUMNS || !/^\d+$/.test(r[0] ?? '') || !/^\d+$/.test(r[1] ?? '') || !/^\d+$/.test(r[3] ?? '')) return null;
  return { padded: r[0] as string, placeholders: r[1] as string, placeholderExamples: r[2] ?? null, variantGroups: r[3] as string, variantExamples: r[4] ?? null };
}

export interface Flag {
  readonly column: string;
  readonly code: 'padded' | 'placeholder' | 'variants' | 'repeating-key';
  readonly text: string;
}

const count = (v: string, one: string, many: string) => `${v.replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ${v === '1' ? one : many}`;

export interface FlagColumn {
  readonly name: string;
  readonly nonNull: string;
  readonly distinct: string;
  readonly flags?: TextFlags | null;
}

/** Plain-language flags of the profiled columns, in column order. */
export function columnFlags(table: string, columns: readonly FlagColumn[]): Flag[] {
  const out: Flag[] = [];
  for (const c of columns) {
    const nonNull = BigInt(c.nonNull);
    const distinct = BigInt(c.distinct);
    if (looksLikeId(c.name, table) && nonNull > 1n && distinct < nonNull && distinct * 2n > nonNull) {
      out.push({ column: c.name, code: 'repeating-key', text: `${c.name} is named like the identifier of ${table}, but ${count((nonNull - distinct).toString(), 'value repeats', 'values repeat')}. Joining on it copies rows.` });
    }
    const f = c.flags;
    if (!f) continue;
    if (f.padded !== '0') out.push({ column: c.name, code: 'padded', text: `${c.name}: ${count(f.padded, 'value has', 'values have')} leading or trailing spaces, so equal-looking values do not match.` });
    if (f.placeholders !== '0') out.push({ column: c.name, code: 'placeholder', text: `${c.name}: ${count(f.placeholders, 'value is a placeholder', 'values are placeholders')} stored as data${f.placeholderExamples ? ` (${f.placeholderExamples})` : ''}.` });
    if (f.variantGroups !== '0') out.push({ column: c.name, code: 'variants', text: `${c.name}: ${count(f.variantGroups, 'value is', 'values are')} spelled more than one way${f.variantExamples ? ` (${f.variantExamples})` : ''}.` });
  }
  return out;
}
