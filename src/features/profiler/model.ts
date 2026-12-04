import { columnFlags } from '../../core/profiling/flags';
// Pure helpers for the column profiler view: exact percentages (BigInt, never through Number),
// labels, outdated detection against the current data, and the JSON and Markdown exports.
import type { DatasetEntry } from '../../core/datasets/types';
import type { DataEpoch, Generation } from '../../core/engine/types';
import { isOutdated, type ColumnProfile, type DatasetProfile, type TopValue } from '../../core/profiling/profile';
import type { TypeClass } from '../../core/profiling/sql';
import type { CellText } from '../../core/results/types';
import { groupDigits } from '../explorer/model';

/** Tables that can be profiled now: ready base tables with a known identity. */
export function profilableEntries(entries: readonly DatasetEntry[]): DatasetEntry[] {
  return entries.filter((e) => e.state === 'ready' && e.kind === 'table' && e.identity !== undefined);
}

/** The profilable entry for a relation name (the first, when several share it), or null. */
export function entryFor(entries: readonly DatasetEntry[], relation: string | null): DatasetEntry | null {
  if (relation === null) return null;
  return profilableEntries(entries).find((e) => e.relation === relation) ?? null;
}

/**
 * Hundredths of a percent of part/whole, rounded half up, computed with BigInt. null when whole
 * is zero (no rows: no percentage).
 */
export function basisPoints(part: string, whole: string): bigint | null {
  const w = BigInt(whole);
  if (w <= 0n) return null;
  return (BigInt(part) * 20_000n + w) / (2n * w);
}

/**
 * Exact-to-two-decimals percentage text. A non-zero share that rounds to 0.00 reads "<0.01%" and
 * a share short of the whole that rounds to 100.00 reads ">99.99%", so rounding never hides a
 * value or claims completeness.
 */
export function percentText(part: string, whole: string): string {
  const bp = basisPoints(part, whole);
  if (bp === null) return '—';
  const p = BigInt(part);
  const w = BigInt(whole);
  if (bp === 0n && p > 0n) return '<0.01%';
  if (bp === 10_000n && p < w) return '>99.99%';
  return `${bp / 100n}.${(bp % 100n).toString().padStart(2, '0')}%`;
}

/** Bar width in percent (0–100) for a decorative bar; precision is irrelevant here. */
export function barPercent(part: string, whole: string): number {
  const bp = basisPoints(part, whole);
  return bp === null ? 0 : Number(bp) / 100;
}

/** Plain text for a profiled value: NULL, the empty string and cut text are spelt out. */
export function valueText(cell: CellText | null): string {
  if (cell === null) return '—';
  if (cell.kind === 'null') return 'NULL';
  if (cell.kind === 'unsupported') return `${cell.type} not shown`;
  if (cell.text === '') return '(empty string)';
  return cell.truncated ? `${cell.text}…` : cell.text;
}

/** "min … max", or why there is no range. */
export function rangeText(c: ColumnProfile): string {
  if (c.min === null || c.max === null) return 'Not computed for this type';
  if (c.min.kind === 'null') return 'No values (all NULL)';
  return `${valueText(c.min)} … ${valueText(c.max)}`;
}

/** Relative bar heights (0–100) of the top values against the most frequent one. */
export function topValueHeights(values: readonly TopValue[]): number[] {
  const max = values.reduce((m, v) => (BigInt(v.count) > m ? BigInt(v.count) : m), 0n);
  if (max === 0n) return values.map(() => 0);
  return values.map((v) => Number((BigInt(v.count) * 1000n) / max) / 10);
}

/** Text alternative of the top-values sparkline. */
export function topValuesSummary(c: ColumnProfile): string {
  if (!c.topValues.length) return 'No values.';
  const list = c.topValues.map((v) => `${valueText(v.value)} (${groupDigits(v.count)})`).join(', ');
  return `Most common: ${list}${c.topValuesCapped ? ', and other values' : ''}.`;
}

export const TYPE_CLASS_LABEL: Record<TypeClass, string> = {
  integer: 'Integer',
  decimal: 'Decimal or floating point',
  text: 'Text',
  temporal: 'Date or time',
  boolean: 'Boolean',
  other: 'Other type',
};

export interface ProfileCurrency {
  readonly outdated: boolean;
  /** Visible explanation when outdated. */
  readonly message: string | null;
}

/** Whether a profile still describes the selected table and the session's current data. */
export function profileCurrency(
  profile: DatasetProfile,
  engine: { readonly generation: Generation | null; readonly epoch: DataEpoch },
  entry: Pick<DatasetEntry, 'identity'> | null,
): ProfileCurrency {
  if (!entry?.identity || entry.identity.oid !== profile.identity.oid) return { outdated: true, message: 'Outdated: the table was replaced or removed since profiling. Profile again to refresh.' };
  if (isOutdated(profile.stamp, engine)) return { outdated: true, message: 'Outdated: data changed since profiling. Profile again to refresh.' };
  return { outdated: false, message: null };
}

export const findColumn = (profile: DatasetProfile | null, name: string | null): ColumnProfile | null =>
  profile && name !== null ? (profile.columns.find((c) => c.name === name) ?? null) : null;

/** Notes about what this profile did not cover (shown and exported). */
export function profileNotes(p: DatasetProfile): string[] {
  const notes: string[] = [];
  if (p.skippedColumns.length) {
    notes.push(`${p.columns.length} of ${p.columnCount} columns were profiled (at most ${p.limits.maxColumns} per run). Missing values count the profiled columns only.`);
  }
  const unread = p.columns.filter((c) => c.typeClass === 'text' && c.flags === null);
  if (unread.length) notes.push(`Data-quality flags could not be read for ${unread.map((c) => c.name).join(', ')}.`);
  notes.push(`Top values show at most ${p.limits.topValues} values per column; values longer than ${p.limits.valueChars} characters are cut (marked …).`);
  return notes;
}

const SCOPE_TEXT = 'Full table, exact';
const STATS_NOTE = 'Counts are exact, computed by DuckDB over every row. Mean, median and standard deviation are DuckDB floating-point results; histogram edges are DOUBLE.';

/** A file-name-safe stem for exports. */
export const exportFileName = (p: DatasetProfile, ext: 'json' | 'md') => `${p.relation.replace(/[^A-Za-z0-9_.-]+/g, '_') || 'dataset'}-profile.${ext}`;

const jsonValue = (cell: CellText | null) =>
  cell === null ? null : cell.kind === 'null' ? { null: true } : cell.kind === 'unsupported' ? { unsupported: cell.type } : { text: cell.text, truncated: cell.truncated };

/**
 * JSON export. Every count is an exact decimal string (never a JSON number, which would lose
 * precision beyond 2^53). Values are { text, truncated } or { null: true }.
 */
export function profileToJson(p: DatasetProfile): string {
  return JSON.stringify(
    {
      format: 'queryverdict-profile/1',
      dataset: p.relation,
      location: { database: p.identity.database, schema: p.identity.schema },
      profiledAt: p.profiledAt,
      scope: SCOPE_TEXT,
      note: STATS_NOTE,
      engine: { generation: p.stamp.generation, dataEpoch: p.stamp.epoch },
      summary: { rows: p.rows, columns: p.columnCount, profiledColumns: p.columns.length, missingValues: p.missingValues, distinctRows: p.distinctRows, duplicateRows: p.duplicateRows },
      limits: p.limits,
      notes: profileNotes(p),
      flags: columnFlags(p.relation, p.columns).map((f) => ({ column: f.column, kind: f.code, text: f.text })),
      skippedColumns: p.skippedColumns,
      columns: p.columns.map((c) => ({
        name: c.name,
        type: c.type,
        rows: c.rows,
        nonNull: c.nonNull,
        nulls: c.nulls,
        nullPercent: percentText(c.nulls, c.rows),
        distinct: c.distinct,
        duplicateValues: c.duplicateValues,
        min: jsonValue(c.min),
        max: jsonValue(c.max),
        mean: c.mean,
        median: c.median,
        stddev: c.stddev,
        finiteOnly: c.finiteOnly,
        minLength: c.minLength,
        maxLength: c.maxLength,
        topValues: c.topValues.map((v) => ({ value: jsonValue(v.value), count: v.count })),
        topValuesCapped: c.topValuesCapped,
        histogram: c.histogram,
        errors: { moments: c.momentsError, histogram: c.histogramError },
      })),
    },
    null,
    2,
  );
}

/** Escapes text for a Markdown table cell. */
export const mdCell = (s: string) => s.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n|\r/g, ' ');

/** Markdown export: summary, notes and one table row per profiled column. */
export function profileToMarkdown(p: DatasetProfile): string {
  const lines = [
    `# Profile: ${mdCell(p.relation)}`,
    '',
    `- Rows: ${groupDigits(p.rows)}`,
    `- Columns: ${groupDigits(String(p.columnCount))}`,
    `- Missing values: ${groupDigits(p.missingValues)}`,
    `- Duplicate rows: ${groupDigits(p.duplicateRows)}`,
    `- Profile scope: ${SCOPE_TEXT}`,
    `- Profiled at: ${p.profiledAt}`,
    '',
    STATS_NOTE,
    '',
    ...profileNotes(p).map((n) => `> ${n}`),
    '',
    ...(columnFlags(p.relation, p.columns).length ? ['## Data-quality flags', '', ...columnFlags(p.relation, p.columns).map((f) => `- ${mdCell(f.text)}`), ''] : []),
    '| Column | Type | NULL % | Distinct | Duplicate values | Min | Max | Mean | Median | Std. dev. |',
    '|---|---|---:|---:|---:|---|---|---:|---:|---:|',
    ...p.columns.map((c) =>
      `| ${[
        c.name, c.type, percentText(c.nulls, c.rows), groupDigits(c.distinct), groupDigits(c.duplicateValues),
        valueText(c.min), valueText(c.max), c.mean ?? '', c.median ?? '', c.stddev ?? '',
      ].map(mdCell).join(' | ')} |`,
    ),
  ];
  if (p.skippedColumns.length) lines.push('', `Not profiled: ${p.skippedColumns.map((c) => mdCell(c.name)).join(', ')}`);
  return `${lines.join('\n')}\n`;
}
