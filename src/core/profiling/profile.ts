// Column profiler operation and model (workspace studio). A profile runs only when the user asks
// for one, as ONE `preview` operation on the shared session queue (no new operation kind):
//  - queue wait: bounds.queueWaitMs; run deadline: bounds.verdictMs (the profile is an
//    analysis-sized, whole-table read like a Verdict, so it shares that deadline); cancel grace:
//    bounds.cancelRequestMs; cleanup: bounds.cleanupMs. The lease is revoked on cancel or deadline
//    and every statement is cooperatively cancellable.
//  - Inside the lease the table's identity and columns are re-read from the catalog (the registry
//    snapshot is not trusted); a removed or replaced table is refused.
//  - At most MAX_PROFILED_COLUMNS columns are profiled; top values are LIMITed; text values are
//    cut in the engine. Every count is exact engine text (BigInt-safe), never a JS Number.
//  - The result is stamped with the engine generation and data epoch it was read on. It is not
//    published if either changed while it ran, and a published profile whose stamp no longer
//    matches the session is outdated (isOutdated).
import type { EngineSession } from '../engine/session';
import type { DataEpoch, Generation, Lease, OperationBounds, OperationHandle, OperationResult, QueryShape, Rows } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { toCellText } from '../results/bounds';
import type { CellText } from '../results/types';
import { errorText } from '../engine/errors';
import { LeaseRevokedError, RefusedError } from '../util/errors';
import {
  classifyType, columnStatsSql, columnsSql, COLUMN_STATS_WIDTH, HISTOGRAM_BINS, histogramSql, identitySql, isFloatType, isNumericClass,
  MAX_PROFILED_COLUMNS, momentsSql, MOMENTS_WIDTH, summarySql, TOP_VALUES, topValuesSql, VALUE_CHARS, type TableLocation, type TypeClass,
} from './sql';
import { FLAG_COLUMNS, parseTextFlags, textFlagsSql, type TextFlags } from './flags';

export interface ProfileStamp {
  readonly generation: Generation;
  readonly epoch: DataEpoch;
}

export interface TopValue {
  /** The value as exact engine text (cut at VALUE_CHARS), or SQL NULL. */
  readonly value: CellText;
  /** Exact count as decimal text. */
  readonly count: string;
}

export interface HistogramBin {
  /** Lower and upper edge as DuckDB DOUBLE text. */
  readonly lo: string;
  readonly hi: string;
  /** Exact count as decimal text. */
  readonly count: string;
}

export interface Histogram {
  readonly bins: readonly HistogramBin[];
  /** Exact count of non-null values left out because they are NaN or ±Infinity. */
  readonly nonFinite: string;
}

export interface ColumnProfile {
  readonly name: string;
  readonly type: string;
  readonly typeClass: TypeClass;
  /** Exact decimal text. */
  readonly rows: string;
  readonly nonNull: string;
  readonly nulls: string;
  /** Distinct non-null values. */
  readonly distinct: string;
  /** Non-null values minus distinct values. */
  readonly duplicateValues: string;
  /** null when not computed for this type ('other'); a NULL cell when every value is NULL. */
  readonly min: CellText | null;
  readonly max: CellText | null;
  /**
   * Numeric columns only: DuckDB's avg, median and stddev_samp as text (floating point, not exact
   * counts). null when not applicable or when the column has no (finite) value.
   */
  readonly mean: string | null;
  readonly median: string | null;
  readonly stddev: string | null;
  /** Float columns: the moments and histogram use finite values only. */
  readonly finiteOnly: boolean;
  /** Float columns: how many NaN and infinite values were left out, when it could be read. */
  readonly nonFinite?: string | null;
  /** Moments left out because computing them overflowed a DOUBLE. */
  readonly overflowed?: readonly string[];
  /** Why the moments or the histogram could not be computed (the rest of the profile is valid). */
  readonly momentsError: string | null;
  readonly histogramError: string | null;
  /** Text columns only: shortest and longest value, in characters. */
  readonly minLength: string | null;
  readonly maxLength: string | null;
  readonly topValues: readonly TopValue[];
  /** More distinct values (NULL included) exist than the TOP_VALUES shown. */
  readonly topValuesCapped: boolean;
  /** Numeric columns with at least one finite value. */
  readonly histogram: Histogram | null;
  /** Text columns: data-quality counts; null when not applicable or not read (P-140). */
  readonly flags?: TextFlags | null;
}

export interface DatasetProfile {
  readonly relation: string;
  readonly identity: TableLocation['identity'];
  readonly stamp: ProfileStamp;
  /** ISO time the profile finished. */
  readonly profiledAt: string;
  readonly rows: string;
  readonly distinctRows: string;
  /** rows − distinct rows (every column compared). */
  readonly duplicateRows: string;
  /** NULL cells summed over the profiled columns. */
  readonly missingValues: string;
  /** Columns in the table. */
  readonly columnCount: number;
  readonly columns: readonly ColumnProfile[];
  /** Columns that were not profiled because of the per-run cap (names only). */
  readonly skippedColumns: readonly { readonly name: string; readonly type: string }[];
  readonly scope: 'full-table-exact';
  readonly limits: { readonly maxColumns: number; readonly topValues: number; readonly valueChars: number; readonly histogramBins: number };
}

const EXACT = /^-?\d+$/;

/** Reads one exact integer cell; anything else is an engine contract break. */
function exact(cell: string | null | undefined, what: string): string {
  if (typeof cell !== 'string' || !EXACT.test(cell)) throw new Error(`Unexpected engine value for ${what}: ${String(cell)}`);
  return cell;
}

const opt = (cell: string | null | undefined) => (cell === undefined ? null : cell);

/** Parses the summary row: [rows, distinct rows]. */
export function parseSummary(rows: Rows): { rows: string; distinctRows: string; duplicateRows: string } {
  const r = rows[0];
  if (rows.length !== 1 || !r) throw new Error('The profile summary returned no row.');
  const total = exact(r[0], 'row count');
  const distinct = exact(r[1], 'distinct rows');
  return { rows: total, distinctRows: distinct, duplicateRows: (BigInt(total) - BigInt(distinct)).toString() };
}

/** A query whose failure is recorded instead of failing the profile. */
export type Attempt<T> = { readonly ok: true; readonly rows: T } | { readonly ok: false; readonly error: string };

/**
 * Parses one column's exact statistics, top values, and (numeric columns) moments and histogram
 * into its profile. `moments` and `histogram` are null when they were not computed.
 */
export function parseColumn(
  column: { readonly name: string; readonly type: string },
  stats: Rows,
  top: Rows,
  moments: Attempt<Rows> | null = null,
  histogram: Attempt<Rows> | null = null,
): ColumnProfile {
  const typeClass = classifyType(column.type);
  const s = stats[0];
  if (stats.length !== 1 || !s || s.length !== COLUMN_STATS_WIDTH) throw new Error(`The statistics for "${column.name}" have an unexpected shape.`);
  const ranged = typeClass !== 'other';
  const distinct = exact(s[3], 'distinct values');
  const nulls = exact(s[2], 'NULL count');
  const topValues: TopValue[] = top.slice(0, TOP_VALUES).map((r) => ({ value: toCellText(r[0] ?? null, VALUE_CHARS), count: exact(r[1], 'value count') }));
  const groups = BigInt(distinct) + (BigInt(nulls) > 0n ? 1n : 0n);
  const m = moments?.ok ? moments.rows[0] : undefined;
  // The inputs are finite, so a result of inf or nan is an overflow and not a statistic.
  const overflowed: string[] = [];
  const moment = (i: number, name: string) => {
    const v = opt(m?.[i]);
    if (v === null || !/^-?(inf|nan)$/i.test(v)) return v;
    overflowed.push(name);
    return null;
  };
  const mean = moment(0, 'mean');
  const median = moment(1, 'median');
  const stddev = moment(2, 'standard deviation');
  if (moments?.ok && (moments.rows.length !== 1 || !m || m.length !== MOMENTS_WIDTH)) throw new Error(`The moments for "${column.name}" have an unexpected shape.`);
  return {
    name: column.name,
    type: column.type,
    typeClass,
    rows: exact(s[0], 'row count'),
    nonNull: exact(s[1], 'non-null count'),
    nulls,
    distinct,
    duplicateValues: exact(s[4], 'duplicate values'),
    min: ranged ? toCellText(opt(s[5]), VALUE_CHARS) : null,
    max: ranged ? toCellText(opt(s[6]), VALUE_CHARS) : null,
    minLength: typeClass === 'text' ? opt(s[7]) : null,
    maxLength: typeClass === 'text' ? opt(s[8]) : null,
    mean,
    median,
    stddev,
    finiteOnly: isFloatType(column.type),
    nonFinite: isFloatType(column.type) && histogram?.ok ? (histogram.rows[0]?.[4] ?? null) : null,
    overflowed,
    momentsError: moments && !moments.ok ? moments.error : null,
    topValues,
    topValuesCapped: groups > BigInt(topValues.length),
    histogram: histogram?.ok ? parseHistogram(histogram.rows) : null,
    histogramError: histogram && !histogram.ok ? histogram.error : null,
  };
}

/** Parses histogram rows; null when there is no finite value to bin. */
export function parseHistogram(rows: Rows): Histogram | null {
  if (rows.length !== HISTOGRAM_BINS) throw new Error('The histogram has an unexpected number of bins.');
  const first = rows[0];
  if (!first || first[1] === null || first[1] === undefined) return null; // no finite value
  const nonFinite = exact(first[4], 'non-finite count');
  const bins = rows.map((r) => ({ lo: r[1] ?? '', hi: r[2] ?? '', count: exact(r[3], 'bin count') }));
  // Every value equal: one bin holds everything; the other eleven are empty and have zero width.
  if (first[1] === first[2]) return { bins: bins.slice(0, 1), nonFinite };
  return { bins, nonFinite };
}

/** Sums exact decimal strings with BigInt. */
export const sumExact = (values: readonly string[]) => values.reduce((s, v) => s + BigInt(v), 0n).toString();

/** Whether a published profile no longer describes the session's data. */
export function isOutdated(stamp: ProfileStamp, current: { readonly generation: Generation | null; readonly epoch: DataEpoch }): boolean {
  return current.generation === null || stamp.generation !== current.generation || stamp.epoch !== current.epoch;
}

export interface ProfileOptions {
  /** Clock for profiledAt (tests). */
  readonly now?: () => Date;
  /** Override the per-run column cap (tests); never above MAX_PROFILED_COLUMNS. */
  readonly maxColumns?: number;
}

/**
 * Runs a statement whose engine error (for example a numeric overflow) is recorded rather than
 * failing the whole profile. Cancellation, deadline and revocation always propagate.
 */
async function tolerant(lease: Lease, sql: string, shape: QueryShape): Promise<Attempt<Rows>> {
  try {
    return { ok: true, rows: await lease.query(sql, shape) };
  } catch (e) {
    if (e instanceof LeaseRevokedError || lease.signal.aborted) throw e;
    return { ok: false, error: errorText(e) };
  }
}

async function body(lease: Lease, session: EngineSession, target: TableLocation, profile: ReleaseProfile, options: ProfileOptions): Promise<DatasetProfile> {
  const stamp: ProfileStamp = { generation: lease.generation, epoch: session.epoch };
  const maxBytes = profile.results.maxArrowBytes;
  const ids = await lease.query(identitySql(target), { columns: 1, maxRows: 2 });
  if (ids.length !== 1 || ids[0]?.[0] !== target.identity.oid) {
    throw new RefusedError(`"${target.relation}" is no longer the table that was selected (it was removed or replaced). Refresh the dataset list.`);
  }
  const cols = await lease.query(columnsSql(target.identity.oid), { columns: 2, maxRows: 100_000, maxBytes });
  const all = cols.map((r) => ({ name: r[0] ?? '', type: r[1] ?? '' }));
  const cap = Math.min(options.maxColumns ?? MAX_PROFILED_COLUMNS, MAX_PROFILED_COLUMNS);
  const shown = all.slice(0, cap);
  const summary = parseSummary(await lease.query(summarySql(target, all.length), { columns: 2, exactRows: 1, maxRows: 1 }));
  const columns: ColumnProfile[] = [];
  for (const c of shown) {
    const cls = classifyType(c.type);
    const stats = await lease.query(columnStatsSql(target, c.name, c.type), { columns: COLUMN_STATS_WIDTH, exactRows: 1, maxRows: 1, maxBytes });
    const top = await lease.query(topValuesSql(target, c.name, c.type), { columns: 2, maxRows: TOP_VALUES, maxBytes });
    const numeric = isNumericClass(cls) && stats[0]?.[1] !== '0';
    const moments = numeric ? await tolerant(lease, momentsSql(target, c.name, c.type), { columns: MOMENTS_WIDTH, exactRows: 1, maxRows: 1 }) : null;
    const hist = numeric ? await tolerant(lease, histogramSql(target, c.name), { columns: 5, exactRows: HISTOGRAM_BINS, maxRows: HISTOGRAM_BINS, maxBytes }) : null;
    const read = cls === 'text' ? await tolerant(lease, textFlagsSql(target, c.name), { columns: FLAG_COLUMNS, maxRows: 1, maxBytes }) : null;
    columns.push({ ...parseColumn(c, stats, top, moments, hist), flags: read?.ok ? parseTextFlags(read.rows) : null });
  }
  return {
    relation: target.relation,
    identity: target.identity,
    stamp,
    profiledAt: (options.now?.() ?? new Date()).toISOString(),
    ...summary,
    missingValues: sumExact(columns.map((c) => c.nulls)),
    columnCount: all.length,
    columns,
    skippedColumns: all.slice(cap),
    scope: 'full-table-exact',
    limits: { maxColumns: cap, topValues: TOP_VALUES, valueChars: VALUE_CHARS, histogramBins: HISTOGRAM_BINS },
  };
}

/** Bounds of one profile run (see the header comment). */
export function profileBounds(profile: ReleaseProfile): OperationBounds {
  const b = profile.bounds;
  return { queueWaitMs: b.queueWaitMs, runMs: b.verdictMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
}

/**
 * Starts one profile run. The handle settles `stale` if the engine was replaced, `refused` if the
 * data changed while it ran, and `cancelled` if a cancel was requested at any point.
 */
export function profileTable(session: EngineSession, target: TableLocation, profile: ReleaseProfile, options: ProfileOptions = {}): OperationHandle<DatasetProfile> {
  const inner = session.submit<DatasetProfile>('preview', (lease) => body(lease, session, target, profile, options), profileBounds(profile), `profile ${target.relation}`);
  const result = inner.result.then((r): OperationResult<DatasetProfile> => {
    if (r.terminal.status !== 'ok' || !r.value) return r;
    if (r.cancelRequested) return { terminal: { status: 'cancelled', by: 'user', stop: 'cooperative' }, generation: r.generation };
    if (r.pastDeadline) return { terminal: { status: 'cancelled', by: 'deadline', stop: 'cooperative' }, generation: r.generation };
    const v = r.value;
    if (v.stamp.generation !== session.generation || r.generation !== v.stamp.generation) return { terminal: { status: 'stale', reason: 'generation-changed' }, generation: r.generation };
    if (v.stamp.epoch !== session.epoch) return { terminal: { status: 'refused', reason: 'The data changed while the profile was running. Profile again.' }, generation: r.generation };
    return r;
  });
  return { id: inner.id, kind: inner.kind, get generation() { return inner.generation; }, result, cancel: () => inner.cancel() };
}
