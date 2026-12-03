// Pasted or typed data for the Import dialog (v1.1.0). Pure functions only: detection of the
// layout (JSON array, NDJSON, or delimited text with its separator), the exact text that is
// imported, and its UTF-8 size. The text is then imported as a File through the normal importer,
// so admission (size limits), naming and the transactional import all apply unchanged.
//
// Nothing here rewrites the data. The only changes to the pasted text are: blank lines before the
// first and after the last line are dropped (a leading blank line would otherwise become the
// header), and a single JSON object that spans several lines is wrapped in "[" and "]" so it is a
// JSON array of one object (its characters are kept exactly; it is never parsed and re-written,
// which would round large numbers).
import type { DatasetFormat, PastedDelimiter } from './types';

export type Delimiter = ',' | '\t' | PastedDelimiter;

/** Candidate separators, in tie-break order. */
export const DELIMITERS: readonly Delimiter[] = [',', '\t', ';', '|'];

/** Records looked at when choosing a separator (the rest are checked against the choice). */
export const SAMPLE_RECORDS = 50;

export const NO_SEPARATOR =
  'Could not find a consistent separator. Use a header row and separate columns with commas, tabs, semicolons or pipes.';
export const EMPTY = 'Paste or type some data first.';

export type PasteDetection =
  | {
      readonly ok: true;
      readonly kind: 'delimited';
      readonly format: 'csv' | 'tsv';
      readonly delimiter: Delimiter;
      /** Columns of the header row (every row has the same number). */
      readonly columns: number;
      /** Data rows, not counting the header row. */
      readonly rows: number;
      /** The text to import. */
      readonly text: string;
    }
  | { readonly ok: true; readonly kind: 'json'; readonly format: 'json'; readonly records: number; readonly text: string; readonly single: boolean }
  | { readonly ok: true; readonly kind: 'ndjson'; readonly format: 'ndjson'; readonly records: number; readonly text: string }
  | { readonly ok: false; readonly reason: string };

/** Drops whole blank lines (spaces only) before the first and after the last line of text. */
const LEADING_BLANK = /^(?:[ \u00a0]*\r?\n)+/;
const TRAILING_BLANK = /(?:\r?\n[ \u00a0]*)+$/;
export function trimBlankLines(text: string): string {
  return text.replace(LEADING_BLANK, '').replace(TRAILING_BLANK, '');
}

/**
 * Bytes of `text` encoded as UTF-8: exactly the `size` of `new File([text], …)`. A lone UTF-16
 * surrogate is encoded as U+FFFD (3 bytes), as TextEncoder and Blob do.
 */
export function utf8Length(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

const isRecord = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
const tryParse = (s: string): { ok: true; value: unknown } | { ok: false; message: string } => {
  try {
    return { ok: true, value: JSON.parse(s) as unknown };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
};

/** One parsed record of delimited text: its field count and the line it starts on (1-based). */
export interface DelimitedRecord {
  readonly fields: number;
  readonly line: number;
}

/**
 * Splits delimited text into records (RFC 4180 quoting, as the importer's strict CSV dialect:
 * quote '"', a doubled quote "" inside a quoted field is a literal quote, and separators and line
 * breaks inside quotes are data). Line breaks are LF, CRLF or CR. Stops after `limit` records.
 * `unclosed` is the line of a quoted field that never closes.
 */
export function splitRecords(text: string, delimiter: Delimiter, limit = Infinity): { records: DelimitedRecord[]; unclosed: number | null } {
  const records: DelimitedRecord[] = [];
  const d = delimiter.charCodeAt(0);
  let line = 1;
  let start = 1;
  let fields = 1;
  let i = 0;
  const n = text.length;
  let atFieldStart = true;
  // Whether the current record has any character yet (a line break after a record ends it).
  let dirty = false;
  while (i < n) {
    const c = text.charCodeAt(i);
    if (atFieldStart && c === 34 /* " */) {
      dirty = true;
      const quoteLine = line;
      i++;
      for (;;) {
        if (i >= n) return { records, unclosed: quoteLine };
        const q = text.charCodeAt(i);
        if (q === 34) {
          if (text.charCodeAt(i + 1) === 34) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (q === 10 || (q === 13 && text.charCodeAt(i + 1) !== 10)) line++;
        i++;
      }
      atFieldStart = false;
      continue;
    }
    if (c === d) {
      dirty = true;
      fields++;
      atFieldStart = true;
      i++;
      continue;
    }
    if (c === 10 || c === 13) {
      i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
      records.push({ fields, line: start });
      if (records.length >= limit) return { records, unclosed: null };
      line++;
      start = line;
      fields = 1;
      atFieldStart = true;
      dirty = false;
      continue;
    }
    dirty = true;
    atFieldStart = false;
    i++;
  }
  // The last record, unless the text ended with its line break.
  if (dirty) records.push({ fields, line: start });
  return { records, unclosed: null };
}

/** Whether every sampled record has the same field count, of at least 2. */
function consistentColumns(text: string, delimiter: Delimiter): number | null {
  const { records, unclosed } = splitRecords(text, delimiter, SAMPLE_RECORDS);
  if (unclosed !== null || !records.length) return null;
  const cols = records[0]!.fields;
  return cols >= 2 && records.every((r) => r.fields === cols) ? cols : null;
}

/**
 * Chooses the separator: among comma, tab, semicolon and pipe, the ones whose first
 * SAMPLE_RECORDS records all have the same column count (at least 2); of those, the one with the
 * most columns, then the earlier in DELIMITERS. Null when none is consistent.
 */
export function chooseDelimiter(text: string): { delimiter: Delimiter; columns: number } | null {
  let best: { delimiter: Delimiter; columns: number } | null = null;
  for (const d of DELIMITERS) {
    const cols = consistentColumns(text, d);
    if (cols !== null && (!best || cols > best.columns)) best = { delimiter: d, columns: cols };
  }
  return best;
}

function detectJson(trimmed: string, text: string, lead: number): PasteDetection {
  if (trimmed.startsWith('[')) {
    const r = tryParse(trimmed);
    if (!r.ok) return { ok: false, reason: `This looks like a JSON array, but it is not valid JSON: ${r.message}` };
    if (!Array.isArray(r.value)) return { ok: false, reason: 'This looks like a JSON array, but it is not valid JSON.' };
    if (!r.value.length) return { ok: false, reason: 'The JSON array is empty. Add at least one object.' };
    const bad = r.value.findIndex((v) => !isRecord(v));
    if (bad >= 0) return { ok: false, reason: `Item ${bad + 1} of the JSON array is not an object. Every item must be an object such as {"id": 1}.` };
    return { ok: true, kind: 'json', format: 'json', records: r.value.length, text, single: false };
  }
  // A single object: imported as NDJSON when it is on one line; a multi-line object is wrapped in
  // [ ] (characters unchanged) so it is read as a JSON array of one object.
  const whole = tryParse(trimmed);
  if (whole.ok && isRecord(whole.value)) {
    return /[\r\n]/.test(trimmed)
      ? { ok: true, kind: 'json', format: 'json', records: 1, text: `[\n${text}\n]`, single: true }
      : { ok: true, kind: 'ndjson', format: 'ndjson', records: 1, text };
  }
  const lines = text.split(/\r\n|\n|\r/);
  let records = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (!l) continue;
    const r = tryParse(l);
    if (!r.ok || !isRecord(r.value)) return { ok: false, reason: `Line ${i + 1 + lead} is not a JSON object. For newline-delimited JSON, put one object such as {"id": 1} on each line.` };
    records++;
  }
  return { ok: true, kind: 'ndjson', format: 'ndjson', records, text };
}

const SEPARATOR_NAME: Readonly<Record<Delimiter, string>> = { ',': 'comma-separated', '\t': 'tab-separated', ';': 'semicolon-separated', '|': 'pipe-separated' };

const mismatch = (bad: DelimitedRecord, columns: number, lead: number, delimiter: Delimiter) =>
  `Line ${bad.line + lead} has ${bad.fields} ${bad.fields === 1 ? 'column' : 'columns'}, but the header row has ${columns} (${SEPARATOR_NAME[delimiter]}). Every row needs the same number of columns.`;

/**
 * When no separator is fully consistent: the one whose header has at least 2 columns and that
 * most sampled rows (more than half) match, with its first mismatching row. Null if none.
 */
function nearlyConsistent(text: string): { delimiter: Delimiter; columns: number; bad: DelimitedRecord } | null {
  let best: { delimiter: Delimiter; columns: number; bad: DelimitedRecord; share: number } | null = null;
  for (const d of DELIMITERS) {
    const { records } = splitRecords(text, d, SAMPLE_RECORDS);
    const columns = records[0]?.fields ?? 0;
    const bad = records.find((r) => r.fields !== columns);
    if (columns < 2 || records.length < 3 || !bad) continue;
    const share = records.filter((r) => r.fields === columns).length / records.length;
    if (share > 0.5 && (!best || share > best.share || (share === best.share && columns > best.columns))) best = { delimiter: d, columns, bad, share };
  }
  return best && { delimiter: best.delimiter, columns: best.columns, bad: best.bad };
}

/** Detects the layout of pasted text and returns the exact text to import, or why it cannot be imported. */
export function detectPasted(raw: string): PasteDetection {
  if (!raw.trim()) return { ok: false, reason: EMPTY };
  const text = trimBlankLines(raw);
  // Line numbers in messages count the blank lines that were dropped above the data.
  const lead = (LEADING_BLANK.exec(raw)?.[0].match(/\n/g) ?? []).length;
  const trimmed = text.trim();
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) return detectJson(trimmed, text, lead);
  const choice = chooseDelimiter(text);
  if (!choice) {
    const unclosed = DELIMITERS.map((d) => splitRecords(text, d, SAMPLE_RECORDS).unclosed).find((u) => u !== null);
    if (unclosed != null) return { ok: false, reason: `A quoted field that starts on line ${unclosed + lead} is never closed. ${NO_SEPARATOR}` };
    // A separator that most rows agree on: name the first row that does not match its header.
    const near = nearlyConsistent(text);
    return { ok: false, reason: near ? mismatch(near.bad, near.columns, lead, near.delimiter) : NO_SEPARATOR };
  }
  // Every row, not just the sample, must match the header: the import is strict and would fail.
  const { records, unclosed } = splitRecords(text, choice.delimiter);
  if (unclosed !== null) return { ok: false, reason: `A quoted field that starts on line ${unclosed + lead} is never closed. Close it with a double quote (").` };
  const bad = records.find((r) => r.fields !== choice.columns);
  if (bad) return { ok: false, reason: mismatch(bad, choice.columns, lead, choice.delimiter) };
  const format = choice.delimiter === '\t' ? 'tsv' : 'csv';
  return { ok: true, kind: 'delimited', format, delimiter: choice.delimiter, columns: choice.columns, rows: records.length - 1, text };
}

export const DELIMITER_LABEL: Readonly<Record<Delimiter, string>> = {
  ',': 'CSV, comma-separated',
  '\t': 'TSV, tab-separated',
  ';': 'Semicolon-separated',
  '|': 'Pipe-separated',
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The "Detected:" description, for example "CSV, comma-separated · header row · 3 columns · 12 rows". */
export function describeDetection(d: Extract<PasteDetection, { ok: true }>): string {
  switch (d.kind) {
    case 'delimited':
      return `${DELIMITER_LABEL[d.delimiter]} · header row · ${plural(d.columns, 'column', 'columns')} · ${plural(d.rows, 'row', 'rows')}`;
    case 'json':
      return d.single ? 'JSON object · 1 row' : `JSON array of ${plural(d.records, 'object', 'objects')}`;
    case 'ndjson':
      return `NDJSON, ${plural(d.records, 'line', 'lines')}`;
  }
}

/** Extension of the File built for a detection (admission detects the format from it). */
export const extensionOf = (format: DatasetFormat) => (format === 'ndjson' ? 'ndjson' : format);

/** The extra separator the importer needs (semicolon or pipe), if any. */
export const pastedDelimiter = (d: Extract<PasteDetection, { ok: true }>): PastedDelimiter | undefined =>
  d.kind === 'delimited' && (d.delimiter === ';' || d.delimiter === '|') ? d.delimiter : undefined;

/** The File imported for pasted text under the given table name. */
export function pastedFile(d: Extract<PasteDetection, { ok: true }>, tableName: string): File {
  return new File([d.text], `${tableName}.${extensionOf(d.format)}`);
}

/** Admission speaks of "the file"; for pasted text it is "the pasted data". */
export const pastedReason = (reason: string) => reason.replace(/^The file is /, 'The pasted data is ');
