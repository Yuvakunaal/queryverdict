// Result export (CSV, TSV and JSON) of the rows already loaded in the workspace. Pure: the caller hands
// the text to downloadText() from a user action. Values are the exact text the engine produced
// (never JavaScript numbers), SQL NULL stays distinct from the empty string, and the export says
// what it covers: only the loaded rows and columns, with every truncation cause in words.
import type { BoundedResult, CellText } from '../../core/results/types';

export const CSV_MIME = 'text/csv;charset=utf-8';
export const TSV_MIME = 'text/tab-separated-values;charset=utf-8';
export const JSON_MIME = 'application/json;charset=utf-8';

export interface ResultExportMeta {
  /** The query had a top-level ORDER BY (the rows are the first ones in that order). */
  readonly ordered?: boolean;
}

/** Options for the delimited exports (CSV and TSV). */
export interface DelimitedOptions {
  /** Write the header row of column names first (default true; Settings → Exports). */
  readonly header?: boolean;
}

export interface ResultExportScope {
  readonly rowsExported: number;
  readonly columnsExported: number;
  /** Anything was withheld or cut: rows, columns, display budget, byte budget or cell text. */
  readonly truncated: boolean;
  /** Every truncation cause, separately, in words. Empty when nothing was withheld. */
  readonly causes: readonly string[];
  /** Values whose text was cut at the cell limit (1-based row, column name). */
  readonly cutCells: readonly { readonly row: number; readonly column: string }[];
  /** Values whose exact text is not available in this result (exported as nothing). */
  readonly unavailableCells: readonly { readonly row: number; readonly column: string; readonly type: string; readonly reason: string }[];
}

const n = (v: number) => v.toLocaleString('en-US');
const plural = (v: number, one: string, many: string) => `${n(v)} ${v === 1 ? one : many}`;

/** Every truncation cause in plain words (the same causes the Results view lists). */
export function truncationCauses(r: BoundedResult): string[] {
  const t = r.truncation;
  const l = r.limits;
  const out: string[] = [];
  if (t.rows) out.push(`The result has more rows than the ${plural(r.rows.length, 'row', 'rows')} exported (row limit ${n(l.rows)}).`);
  if (t.columns) out.push(`Only ${n(t.columns.shown)} of ${n(t.columns.total)} columns are exported (column limit ${n(l.columns)}).`);
  if (t.cells) out.push(`${plural(t.cells, 'value was', 'values were')} cut at ${n(l.cellChars)} characters; only those characters are exported.`);
  if (t.display) out.push(`Further rows were withheld to keep the displayed text within ${n(l.displayChars)} characters, so they are not exported.`);
  if (t.bytes) out.push(`Further rows were withheld because the result data reached the transfer limit of ${n(l.bytes)} bytes, so they are not exported.`);
  return out;
}

/** What an export of this result covers. */
export function resultExportScope(r: BoundedResult): ResultExportScope {
  const t = r.truncation;
  const cutCells: { row: number; column: string }[] = [];
  const unavailableCells: { row: number; column: string; type: string; reason: string }[] = [];
  r.rows.forEach((row, ri) =>
    row.forEach((c, ci) => {
      const column = r.columns[ci]?.name ?? '';
      if (c.kind === 'text' && c.truncated) cutCells.push({ row: ri + 1, column });
      else if (c.kind === 'unsupported') unavailableCells.push({ row: ri + 1, column, type: c.type, reason: c.reason });
    }),
  );
  const causes = truncationCauses(r);
  return {
    rowsExported: r.rows.length,
    columnsExported: r.columns.length,
    truncated: t.rows || t.columns !== null || t.cells > 0 || t.display || t.bytes,
    causes,
    cutCells,
    unavailableCells,
  };
}

/** Notes to show next to the export action (plain words; each caveat separately). */
export function resultExportNotes(r: BoundedResult, format: 'csv' | 'tsv' | 'json', meta: ResultExportMeta = {}): string[] {
  const s = resultExportScope(r);
  const notes = [`Exports the ${plural(s.rowsExported, 'row', 'rows')} loaded in the workspace, not a re-run of the query.`, ...s.causes];
  if (r.rows.length && !meta.ordered) notes.push('Without ORDER BY the row order is the display order, which is not guaranteed.');
  if (s.unavailableCells.length) {
    notes.push(
      format !== 'json'
        ? `${plural(s.unavailableCells.length, 'value is', 'values are')} not available as exact text and ${s.unavailableCells.length === 1 ? 'is' : 'are'} written as an empty field, which looks like NULL in ${format.toUpperCase()}. JSON export marks ${s.unavailableCells.length === 1 ? 'it' : 'them'} separately.`
        : `${plural(s.unavailableCells.length, 'value is', 'values are')} not available as exact text and ${s.unavailableCells.length === 1 ? 'is' : 'are'} marked as not exported.`,
    );
  }
  if (format !== 'json') notes.push(`In the ${format.toUpperCase()}, NULL is an empty field and the empty string is "" (quoted).`);
  return notes;
}

/** `queryverdict-result-<n>-rows.<ext>`. */
export function resultFilename(r: BoundedResult, ext: 'csv' | 'tsv' | 'json'): string {
  return `queryverdict-result-${r.rows.length}-${r.rows.length === 1 ? 'row' : 'rows'}.${ext}`;
}

/** One RFC 4180 field: quoted when it holds a comma, quote, CR or LF, or is the empty string. */
export function csvField(text: string): string {
  return text === '' || /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * RFC 4180 CSV: a header row of column names (unless `header` is false), CRLF line endings,
 * exact text values, NULL as an empty field and the empty string as "". Values not available as
 * exact text are empty fields (see resultExportNotes). No byte-order mark is added (the text is
 * exactly the values).
 */
export function resultToCsv(r: BoundedResult, options: DelimitedOptions = {}): string {
  return delimited(r, ',', csvField, options);
}

/**
 * One TSV field, quoted the same way as CSV but for tabs: quoted when it holds a tab, quote, CR or
 * LF, or is the empty string, with inner quotes doubled. DuckDB reads it back with
 * `delim='\t', quote='"'` (the options the app's own TSV import uses).
 */
export function tsvField(text: string): string {
  return text === '' || /["\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * TSV: the CSV rules with a tab delimiter. A header row of column names (unless `header` is
 * false), CRLF line endings, exact text values, NULL as an empty field and the empty string as "".
 */
export function resultToTsv(r: BoundedResult, options: DelimitedOptions = {}): string {
  return delimited(r, '\t', tsvField, options);
}

function delimited(r: BoundedResult, sep: string, field: (text: string) => string, { header = true }: DelimitedOptions): string {
  const cell = (c: CellText | undefined) => (!c || c.kind === 'null' || c.kind === 'unsupported' ? '' : field(c.text));
  const lines = header ? [r.columns.map((c) => field(c.name)).join(sep)] : [];
  for (const row of r.rows) lines.push(r.columns.map((_, ci) => cell(row[ci])).join(sep));
  return lines.length ? `${lines.join('\r\n')}\r\n` : '';
}

export const MARKDOWN_ROWS = 200;

/**
 * A GitHub-flavoured Markdown table of the loaded rows (at most MARKDOWN_ROWS, said so below the
 * table). NULL is written as *NULL*; pipes, backslashes and line breaks are escaped.
 */
export function resultToMarkdownTable(r: BoundedResult): string {
  const escape = (t: string) => t.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r?\n|\r/g, '<br>').replace(/\t/g, ' ');
  const cell = (c: CellText | undefined) => (!c || c.kind === 'null' ? '*NULL*' : c.kind === 'unsupported' ? '*not shown*' : `${escape(c.text)}${c.truncated ? '…' : ''}`);
  const rows = r.rows.slice(0, MARKDOWN_ROWS);
  const lines = [
    `| ${r.columns.map((c) => escape(c.name)).join(' | ')} |`,
    `|${r.columns.map(() => ' --- ').join('|')}|`,
    ...rows.map((row) => `| ${r.columns.map((_, ci) => cell(row[ci])).join(' | ')} |`),
  ];
  const notes = [
    ...(r.rows.length > rows.length ? [`*${n(rows.length)} of ${n(r.rows.length)} loaded rows.*`] : []),
    ...truncationCauses(r).map((c) => `*${c}*`),
  ];
  return `${lines.join('\n')}\n${notes.length ? `\n${notes.join('\n\n')}\n` : ''}`;
}

/** Unique object keys for the columns: a repeated name gets " (2)", " (3)", … */
export function columnKeys(r: BoundedResult): string[] {
  const used = new Set<string>();
  return r.columns.map((c) => {
    let key = c.name;
    for (let k = 2; used.has(key); k++) key = `${c.name} (${k})`;
    used.add(key);
    return key;
  });
}

type JsonCell = string | null | { readonly notExported: string; readonly reason: string };
function jsonCell(c: CellText | undefined): JsonCell {
  if (!c || c.kind === 'null') return null;
  if (c.kind === 'unsupported') return { notExported: c.type, reason: c.reason };
  return c.text;
}

/**
 * JSON export: `{ header, columns, rows }`. `rows` is an array of objects keyed by column (in column
 * order), with exact string values, null for SQL NULL, and `{ notExported, reason }` for a value
 * that is not available as exact text. Numbers are never converted, so values beyond 2^53 and
 * decimals keep every digit.
 */
export function resultToJson(r: BoundedResult, meta: ResultExportMeta = {}): string {
  const s = resultExportScope(r);
  const keys = columnKeys(r);
  const header = {
    format: 'QueryVerdict result export',
    scope: {
      rowsExported: s.rowsExported,
      columnsExported: s.columnsExported,
      truncated: s.truncated,
      truncationCauses: s.causes,
      order: meta.ordered ? 'ORDER BY (the first rows in that order)' : 'display order (not guaranteed without ORDER BY)',
      cutCells: s.cutCells,
      unavailableCells: s.unavailableCells,
      note: 'Only the rows loaded in the workspace are exported. Values are exact text; null is SQL NULL.',
    },
  };
  const columns = r.columns.map((c, i) => ({ name: c.name, type: c.type, key: keys[i] ?? c.name }));
  // Rows are written by hand so keys keep column order (a JavaScript object would move integer-like
  // keys such as "1" first).
  const rows = r.rows.map((row) => `    {${keys.map((k, ci) => `${JSON.stringify(k)}: ${JSON.stringify(jsonCell(row[ci]))}`).join(', ')}}`);
  const indent = (v: unknown) => JSON.stringify(v, null, 2).replace(/\n/g, '\n  ');
  return `{\n  "header": ${indent(header)},\n  "columns": ${indent(columns)},\n  "rows": [${rows.length ? `\n${rows.join(',\n')}\n  ` : ''}]\n}\n`;
}
