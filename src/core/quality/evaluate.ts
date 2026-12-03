// Evaluation of one data quality rule on the shared engine session. Runs only when a caller asks
// (an explicit Evaluate action), as one `preview` operation on the session queue with bounds from
// the ReleaseProfile, and is cancellable through the returned handle.
//
// Inside the lease the dataset's columns are re-read from the catalog (the registry snapshot is not
// trusted), the kind is re-checked against the live column type, and then the exact counts are
// read as VARCHAR text. Samples are read only when there are violations. A rule is reported
// Satisfied only when its count statement actually ran and returned zero violating rows; every
// other ending is Not checked with its reason (AGENTS.md §8: never report an unchecked rule as
// passing). The result carries the engine generation and data epoch it was measured on; a result
// whose stamp no longer matches the session is outdated (see isOutdated).
//
// Bounded work: the count statement scans the whole column (and `unique` groups it), within the
// engine's memory_limit and the operation's run deadline; the transferred result is one row, and
// samples are at most MAX_SAMPLES rows of values cut to SAMPLE_CHARS + 1 characters by the engine.
import type { DatasetEntry } from '../datasets/types';
import type { DataEpoch, Generation, Lease, OperationBounds, OperationHandle, OperationId, OperationKind, OperationResult, Rows } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { buildRuleSql, catalogSql, hasErrors, kindApplicability, MAX_SAMPLES, ruleCheckKey, SAMPLE_CHARS, validateRule, type QualityRule, type RelationRef } from './rules';

export interface QualityStamp {
  readonly generation: Generation;
  readonly epoch: DataEpoch;
}

export type NotCheckedReason = 'table-missing' | 'column-missing' | 'not-applicable' | 'invalid-rule' | 'engine-error' | 'cancelled' | 'superseded';

export interface RuleCounts {
  /** Exact decimal text. */
  readonly rowsChecked: string;
  readonly violatingRows: string;
  readonly nullRows: string;
  /** Distinct non-NULL values that appear more than once (unique only; null otherwise). */
  readonly duplicateGroups: string | null;
}

export interface RuleSample {
  /** Value as text, or null for SQL NULL. */
  readonly value: string | null;
  /** The value was longer than SAMPLE_CHARS and is cut. */
  readonly truncated: boolean;
  /** Exact number of rows holding this value (decimal text). */
  readonly rows: string;
}

interface ResultBase {
  readonly ruleId: string;
  /** ruleCheckKey of the rule as evaluated; a result is current for a rule only while it matches. */
  readonly checkKey: string;
  /** The statements that ran (or would have run, when nothing ran), in order. */
  readonly sql: readonly string[];
}

export interface CheckedResult extends ResultBase {
  readonly status: 'satisfied' | 'violated';
  readonly counts: RuleCounts;
  readonly samples: readonly RuleSample[];
  readonly stamp: QualityStamp;
}

export interface NotCheckedResult extends ResultBase {
  readonly status: 'not-checked';
  readonly reason: NotCheckedReason;
  readonly message: string;
  /** Set when the check reached the engine. */
  readonly stamp: QualityStamp | null;
}

export type RuleResult = CheckedResult | NotCheckedResult;

/** What evaluation needs from the session (EngineSession satisfies it). */
export interface QualitySession {
  submit<T>(kind: OperationKind, body: (lease: Lease) => Promise<T>, bounds: OperationBounds, label?: string): OperationHandle<T>;
  readonly generation: Generation | null;
  readonly epoch: DataEpoch;
}

export interface RuleEvaluation {
  /** The queued operation, or null when the rule was not checked without reaching the engine. */
  readonly id: OperationId | null;
  /** Always settles, never rejects. */
  readonly result: Promise<RuleResult>;
  /** Cancels the operation (idempotent). */
  cancel(): void;
}

// ---------------------------------------------------------------------------------------------
// Pure interpretation

const COUNT = /^\d+$/;

/** Reads the one-row count result. Returns an error text when the shape is not what was asked. */
export function interpretCounts(rule: Pick<QualityRule, 'kind'>, rows: Rows): { readonly counts: RuleCounts } | { readonly error: string } {
  if (rows.length !== 1) return { error: `expected one count row, got ${rows.length}` };
  const [rowsChecked, violatingRows, nullRows, duplicateGroups] = rows[0] ?? [];
  if (typeof rowsChecked !== 'string' || !COUNT.test(rowsChecked)) return { error: 'rows_checked is not an exact count' };
  if (typeof violatingRows !== 'string' || !COUNT.test(violatingRows)) return { error: 'violating_rows is not an exact count' };
  if (typeof nullRows !== 'string' || !COUNT.test(nullRows)) return { error: 'null_rows is not an exact count' };
  if (rule.kind === 'unique') {
    if (typeof duplicateGroups !== 'string' || !COUNT.test(duplicateGroups)) return { error: 'duplicate_groups is not an exact count' };
  } else if (duplicateGroups !== null && duplicateGroups !== undefined) return { error: 'duplicate_groups is set for a rule that is not unique' };
  if (BigInt(violatingRows) > BigInt(rowsChecked) || BigInt(nullRows) > BigInt(rowsChecked)) return { error: 'counts are inconsistent (more violating or NULL rows than rows checked)' };
  return { counts: { rowsChecked, violatingRows, nullRows, duplicateGroups: rule.kind === 'unique' ? (duplicateGroups ?? null) : null } };
}

/** Reads sample rows (value text cut to SAMPLE_CHARS + 1, exact count). */
export function interpretSamples(rows: Rows): readonly RuleSample[] {
  return rows.slice(0, MAX_SAMPLES).map((r) => {
    const v = r[0] ?? null;
    const n = r[1] ?? '0';
    const truncated = v !== null && [...v].length > SAMPLE_CHARS;
    return { value: v === null ? null : truncated ? [...v].slice(0, SAMPLE_CHARS).join('') : v, truncated, rows: COUNT.test(n) ? n : '0' };
  });
}

/** Satisfied only for a check that ran and found zero violating rows. */
export function statusOf(counts: RuleCounts): 'satisfied' | 'violated' {
  return counts.violatingRows === '0' ? 'satisfied' : 'violated';
}

/**
 * True when a result was measured on an engine generation or data epoch other than the current
 * one (the data may have changed): it must not be shown or counted as satisfied. A result that
 * never reached the engine has nothing to go out of date.
 */
export function isOutdated(result: RuleResult, current: { readonly generation: Generation | null; readonly epoch: DataEpoch }): boolean {
  if (!result.stamp) return false;
  return result.stamp.generation !== current.generation || result.stamp.epoch !== current.epoch;
}

/** Where a listed dataset lives, or why it cannot be checked. */
export function resolveDataset(name: string, datasets: readonly DatasetEntry[]): { readonly ref: RelationRef } | { readonly missing: string } {
  const entry = datasets.find((d) => d.relation === name);
  if (!entry) return { missing: `Dataset "${name}" is not listed in this session.` };
  if (entry.state !== 'ready' && entry.state !== 'changed') {
    const why: Record<string, string> = {
      'needs-reimport': 'it was lost when the engine restarted and needs to be imported again',
      missing: 'it was dropped or renamed',
      failed: 'its import failed',
      importing: 'it is still being imported',
    };
    return { missing: `Dataset "${name}" is not available: ${entry.reason ?? why[entry.state] ?? entry.state}.` };
  }
  return { ref: entry.identity ? { relation: entry.relation, database: entry.identity.database, schema: entry.identity.schema } : { relation: entry.relation } };
}

// ---------------------------------------------------------------------------------------------
// Operation

type BodyValue =
  | { readonly kind: 'table-missing'; readonly stamp: QualityStamp }
  | { readonly kind: 'column-missing'; readonly stamp: QualityStamp }
  | { readonly kind: 'not-applicable'; readonly reason: string; readonly stamp: QualityStamp }
  | { readonly kind: 'bad-shape'; readonly error: string; readonly stamp: QualityStamp; readonly sql: readonly string[] }
  | { readonly kind: 'checked'; readonly counts: RuleCounts; readonly samples: readonly RuleSample[]; readonly stamp: QualityStamp; readonly sql: readonly string[] };

/** Operation bounds for one rule check (the profile's verdict deadline: a whole-column scan). */
export function qualityBounds(profile: ReleaseProfile): OperationBounds {
  const b = profile.bounds;
  return { queueWaitMs: b.queueWaitMs, runMs: b.verdictMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
}

const settled = (r: RuleResult): RuleEvaluation => ({ id: null, result: Promise.resolve(r), cancel: () => undefined });

/**
 * Evaluates one rule against the listed datasets. Never throws; the result promise never rejects.
 * The caller decides when to call it (an explicit user action only).
 */
/** `folder`: the active folder and its display name (P-136); a rule of another folder is not checked. */
export function evaluateRule(session: QualitySession, rule: QualityRule, datasets: readonly DatasetEntry[], profile: ReleaseProfile, folder?: { readonly active: string; label(name: string): string }): RuleEvaluation {
  const base = { ruleId: rule.id, checkKey: ruleCheckKey(rule) };
  const notChecked = (reason: NotCheckedReason, message: string, sql: readonly string[], stamp: QualityStamp | null = null): NotCheckedResult => ({ ...base, status: 'not-checked', reason, message, sql, stamp });

  const errors = validateRule(rule);
  if (hasErrors(errors)) return settled(notChecked('invalid-rule', `This rule is not valid: ${Object.values(errors).join(' ')}`, []));
  if (folder && rule.folder && rule.folder !== folder.active) {
    return settled(notChecked('table-missing', `${rule.dataset} is in the folder ${folder.label(rule.folder)}. Activate ${folder.label(rule.folder)} to check this rule.`, []));
  }
  const resolved = resolveDataset(rule.dataset, datasets);
  if ('missing' in resolved) return settled(notChecked('table-missing', resolved.missing, []));
  const ref = resolved.ref;
  const sql = buildRuleSql(rule, ref);

  const body = async (lease: Lease): Promise<BodyValue> => {
    const stamp: QualityStamp = { generation: lease.generation, epoch: session.epoch };
    const cols = await lease.query(catalogSql(ref), { columns: 2, maxRows: 100_000 });
    if (!cols.length) return { kind: 'table-missing', stamp };
    const col = cols.find((r) => r[0] === rule.column);
    if (!col) return { kind: 'column-missing', stamp };
    const applicable = kindApplicability(rule.kind, col[1] ?? undefined);
    if (!applicable.ok) return { kind: 'not-applicable', reason: applicable.reason, stamp };
    const countRows = await lease.query(sql.counts, { columns: 4, maxRows: 1, exactRows: 1 });
    const read = interpretCounts(rule, countRows);
    if ('error' in read) return { kind: 'bad-shape', error: read.error, stamp, sql: [sql.counts] };
    if (read.counts.violatingRows === '0') return { kind: 'checked', counts: read.counts, samples: [], stamp, sql: [sql.counts] };
    const sampleRows = await lease.query(sql.samples, { columns: 2, maxRows: MAX_SAMPLES, maxBytes: 64 * 1024 });
    return { kind: 'checked', counts: read.counts, samples: interpretSamples(sampleRows), stamp, sql: [sql.counts, sql.samples] };
  };

  const handle = session.submit<BodyValue>('preview', body, qualityBounds(profile), `rule on ${rule.dataset}`);
  const result = handle.result.then(
    (r: OperationResult<BodyValue>): RuleResult => interpret(r),
    (e: unknown): RuleResult => notChecked('engine-error', `The check did not complete: ${e instanceof Error ? e.message : String(e)}`, [sql.counts]),
  );

  function interpret(r: OperationResult<BodyValue>): RuleResult {
    const planned = [sql.counts];
    const t = r.terminal;
    if (t.status === 'cancelled') return notChecked('cancelled', t.by === 'deadline' ? `The check took longer than ${profile.bounds.verdictMs} ms and was stopped.` : 'The check was cancelled.', planned);
    if (t.status === 'stale') return notChecked('superseded', 'The engine restarted while the check was running.', planned);
    if (t.status === 'refused') return notChecked('engine-error', `The check did not run: ${t.reason}`, planned);
    if (t.status === 'error') return notChecked('engine-error', `The engine reported an error: ${t.message}`, planned);
    const v = r.value;
    if (!v) return notChecked('engine-error', 'The check returned no result.', planned);
    // A cancel that arrived too late to stop the work still withholds the evidence.
    if (r.cancelRequested) return notChecked('cancelled', 'The check was cancelled.', planned, v.stamp);
    // Stale-result rejection at hand-off: a result from a replaced engine or older data is dropped.
    if (v.stamp.generation !== session.generation || r.generation !== v.stamp.generation || v.stamp.epoch !== session.epoch) {
      return notChecked('superseded', 'The data or engine changed while the check was running. Evaluate again.', planned, v.stamp);
    }
    switch (v.kind) {
      case 'table-missing':
        return notChecked('table-missing', `Dataset "${rule.dataset}" no longer exists in the engine.`, planned, v.stamp);
      case 'column-missing':
        return notChecked('column-missing', `Column "${rule.column}" is not in ${rule.dataset}.`, planned, v.stamp);
      case 'not-applicable':
        return notChecked('not-applicable', v.reason, planned, v.stamp);
      case 'bad-shape':
        return notChecked('engine-error', `The count result could not be read: ${v.error}.`, v.sql, v.stamp);
      case 'checked':
        return { ...base, status: statusOf(v.counts), counts: v.counts, samples: v.samples, stamp: v.stamp, sql: v.sql };
    }
  }

  return { id: handle.id, result, cancel: () => handle.cancel() };
}
