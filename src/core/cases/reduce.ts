// Verified minimal reproduction and synthetic redaction for a shared investigation (P-139).
//
// Reduction is evidence-guided, never random. It starts from Verdict's own witness keys (the
// deterministic sample keys behind each kind of problem, at most five per kind), adds up to three
// deterministic example keys per symptom found in the data (fan-out each way, unmatched each way),
// plus one NULL-key row per side when the original had NULL keys, and builds candidate tables in a hidden scratch
// schema. Every candidate is analysed by the app's own Verdict engine; it is kept only if the
// SELECTED SYMPTOMS still hold:
//   - each selected expectation outcome is unchanged;
//   - each selected count that was non-zero is still non-zero, and each that was zero still zero;
//   - a selected relationship is unchanged.
// Keys are then dropped one at a time, re-analysing each time, while the symptoms hold (greedy,
// bounded: at most MAX_ANALYSES analyses and MAX_MS, cancellable). The result is small, not
// claimed to be globally minimal.
//
// Redaction replaces values with synthetic ones, locally and deterministically:
//   - join keys: every distinct key value (both inputs together, per key column pair) gets a
//     rank 1, 2, 3, … of the same integer type, so equality, duplicates and NULLs are preserved;
//   - other columns: text becomes 'v1', 'v2', … per column, numbers their rank, dates and
//     timestamps a day offset from 2000-01-01, booleans are kept, NULL stays NULL;
//   - any other type is refused (named), never silently changed;
//   - table and column names and the SQL are NOT changed (the shared SQL must still run).
// After redaction the analysis must measure EXACTLY the same values for every selected
// criterion, or the redaction is rejected. Redaction is not anonymisation: names, SQL and the
// shape of the data remain.
import type { EngineSession } from '../engine/session';
import type { Lease, OperationBounds } from '../engine/types';
import { quoteIdent } from '../datasets/naming';
import type { VerdictReport, VerdictService } from '../verdict/types';
import { RefusedError } from '../util/errors';
import { snapshotOnLease } from './snapshot';
import type { CaseCriterion } from './types';
import { criteriaFromReport } from './verification';

export const REDUCE_LIMITS = { maxAnalyses: 16, maxMs: 60_000, maxKeys: 16, perSymptom: 3 } as const;

export interface ReduceRequest {
  readonly sql: string;
  readonly expectations: readonly unknown[];
  /** The current, authoritative report on the full data. */
  readonly report: VerdictReport;
  /** Selected criteria keys (the symptoms to keep). */
  readonly criteriaKeys: readonly string[];
  readonly reduce: boolean;
  readonly redact: boolean;
}

export interface ReducedTable {
  readonly name: string;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
  readonly bytes: Uint8Array;
  readonly rows: string;
  readonly sourceRows: string;
  readonly sample: readonly (readonly (string | null)[])[];
}

export interface ReduceResult {
  readonly tables: readonly ReducedTable[];
  /** The analysis of the final (reduced and/or redacted) data. */
  readonly report: VerdictReport;
  /** The selected criteria as measured on the final data (what the recipient must reproduce). */
  readonly criteria: readonly CaseCriterion[];
  /** What was done, in words (shown to the sender and stored in the case notes). */
  readonly summary: string;
  readonly analyses: number;
}

const INT_TYPE = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT)$/;
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|DOUBLE|REAL|DECIMAL\(\d+,\d+\))$/;
const TEXT = /^(VARCHAR|TEXT|STRING)$/;

/** The first selected symptom `measured` does not keep, in words, or null when all are kept. */
export function lostSymptom(original: readonly CaseCriterion[], measured: VerdictReport, keys: readonly string[]): string | null {
  if (!measured.authoritative) return `the analysis of the candidate was not authoritative (${measured.status}${measured.findings[0] ? `: ${measured.findings[0].message}` : ''})`;
  const m = new Map(criteriaFromReport(measured).map((c) => [c.key, c.reported]));
  for (const c of original) {
    if (!keys.includes(c.key)) continue;
    const v = m.get(c.key);
    if (v === undefined) return `${c.label} was not measured`;
    if (c.key.startsWith('expectation.') || c.key.endsWith('.relationship')) {
      if (v !== c.reported) return `${c.label} became ${v} (was ${c.reported})`;
    } else if (c.key !== 'output.rows' && c.key !== 'output.matchedPairs' && !c.key.endsWith('.inputRows') && !c.key.endsWith('.matchedRows')) {
      // A symptom count: present stays present, absent stays absent.
      if ((c.reported === '0') !== (v === '0')) return `${c.label} became ${v} (was ${c.reported})`;
    }
  }
  return null;
}

/** Whether `measured` keeps the symptoms of `original` for the selected keys. */
export const keepsSymptoms = (original: readonly CaseCriterion[], measured: VerdictReport, keys: readonly string[]) => lostSymptom(original, measured, keys) === null;

/** Whether every selected criterion has exactly the same value (redaction must change nothing). */
export function sameMeasurements(before: VerdictReport, after: VerdictReport, keys: readonly string[]): boolean {
  if (!after.authoritative) return false;
  const a = new Map(criteriaFromReport(after).map((c) => [c.key, c.reported]));
  return criteriaFromReport(before).filter((c) => keys.includes(c.key)).every((c) => a.get(c.key) === c.reported);
}

/** A key value as an SQL literal: exact integer text only (Verdict keys are integer columns). */
const intLiteral = (v: string) => {
  if (!/^-?[0-9]+$/.test(v)) throw new RefusedError(`A key value (${v.slice(0, 20)}) is not an integer; this finding cannot be reduced.`);
  return v;
};

interface Plan {
  readonly left: string;
  readonly right: string;
  readonly keys: readonly { readonly left: string; readonly right: string; readonly type: string }[];
}

function planOf(report: VerdictReport): Plan {
  const j = report.join;
  if (!report.authoritative || !j?.stats) throw new RefusedError('Only a current, authoritative Verdict report can be reduced or redacted.');
  if (!j.keys.length || j.keys.some((k) => !INT_TYPE.test(k.type.toUpperCase()))) throw new RefusedError('The join keys are not integer columns; this finding cannot be reduced.');
  return { left: j.left.name, right: j.right.name, keys: j.keys };
}

const keyMatch = (cols: readonly string[], keys: readonly (readonly string[])[]) =>
  keys.length ? keys.map((k) => `(${cols.map((c, i) => `${quoteIdent(c)} = ${intLiteral(k[i] as string)}`).join(' AND ')})`).join(' OR ') : 'false';

/**
 * Builds, verifies and snapshots a reduced and/or redacted copy of the two input tables.
 * Runs in a hidden scratch schema that is always dropped afterwards. Throws RefusedError with the
 * reason when the symptoms cannot be kept.
 */
export async function reduceCase(session: EngineSession, verdict: VerdictService, bounds: OperationBounds, req: ReduceRequest, signal: AbortSignal, onStep: (s: string) => void = () => undefined): Promise<ReduceResult> {
  if (!req.reduce && !req.redact) throw new RefusedError('Nothing to do.');
  const plan = planOf(req.report);
  const original = criteriaFromReport(req.report);
  const started = Date.now();
  const scratch = `__qv_reduce_${Math.random().toString(36).slice(2, 10)}`;
  const S = quoteIdent(scratch);
  const L = quoteIdent(plan.left);
  const R = quoteIdent(plan.right);
  const lk = plan.keys.map((k) => k.left);
  const rk = plan.keys.map((k) => k.right);
  const nullFilter = (cols: readonly string[]) => cols.map((c) => `${quoteIdent(c)} IS NULL`).join(' OR ');
  const s = req.report.join?.stats;
  const nulls = { left: s ? s.leftNullKeyRows !== '0' : false, right: s ? s.rightNullKeyRows !== '0' : false };
  let analyses = 0;

  const run = <T,>(body: (l: Lease) => Promise<T>, label: string) =>
    session.submit('preview', body, bounds, label).result.then((r) => {
      if (r.terminal.status !== 'ok') {
        const t = r.terminal;
        throw new RefusedError(t.status === 'error' ? t.message : t.status === 'refused' ? t.reason : `The reduction step did not complete (${t.status}).`);
      }
      return r.value as T;
    });
  const analyse = async (schema: string): Promise<VerdictReport> => {
    if (signal.aborted) throw new RefusedError('Cancelled.');
    if (++analyses > REDUCE_LIMITS.maxAnalyses || Date.now() - started > REDUCE_LIMITS.maxMs) throw new RefusedError(`Stopped at the reducer's limit (${REDUCE_LIMITS.maxAnalyses} analyses or ${REDUCE_LIMITS.maxMs / 1000} seconds).`);
    const r = await verdict.analyze(req.sql, req.expectations, { schema, publish: false }).result;
    if (!r.value) throw new RefusedError('The analysis did not complete.');
    return r.value;
  };
  // Candidate tables in the scratch schema: full copies (no reduction), or the rows of `keys`.
  const build = (keys: readonly (readonly string[])[] | null) =>
    run(async (l) => {
      // Not a deferred cleanup: the scratch schema must outlive this operation (the analyses read
      // it); reduceCase drops it in its own finally, whatever happens.
      await l.query(`CREATE SCHEMA IF NOT EXISTS ${S}`, { maxRows: 1 });
      const pick = (cols: readonly string[], hasNull: boolean) =>
        keys === null ? '' : ` WHERE ${keyMatch(cols, keys)}${hasNull ? ` OR rowid IN (SELECT rowid FROM SRC WHERE ${nullFilter(cols)} LIMIT 1)` : ''}`;
      await l.query(`CREATE OR REPLACE TABLE ${S}.${L} AS SELECT * FROM ${L}${pick(lk, nulls.left).replace('SRC', L)}`, { maxRows: 1 });
      await l.query(`CREATE OR REPLACE TABLE ${S}.${R} AS SELECT * FROM ${R}${pick(rk, nulls.right).replace('SRC', R)}`, { maxRows: 1 });
    }, 'reduced case');

  const steps: string[] = [];
  try {
    let current = req.report;
    let schema = scratch;
    if (req.reduce) {
      const witnesses = req.report.join?.witnesses ?? [];
      // Evidence-guided keys: Verdict's witnesses, plus up to three deterministic example keys per
      // symptom asked of the data itself (the witnesses are capped per kind and need not cover
      // every symptom, e.g. both directions of a fan-out).
      onStep('Finding example keys for each symptom');
      const discovered = await run(async (l) => {
        const sel = (alias: string, cols: readonly string[]) => cols.map((c) => `${alias}.${quoteIdent(c)}::VARCHAR`).join(', ');
        const on = plan.keys.map((k) => `l.${quoteIdent(k.left)} = r.${quoteIdent(k.right)}`).join(' AND ');
        const notNull = (alias: string, cols: readonly string[]) => cols.map((c) => `${alias}.${quoteIdent(c)} IS NOT NULL`).join(' AND ');
        const n = REDUCE_LIMITS.perSymptom;
        const queries = [
          // left rows multiplied: keys duplicated on the right that match a left row
          `SELECT ${sel('r', rk)} FROM ${R} r SEMI JOIN ${L} l ON ${on} GROUP BY ALL HAVING count(*) > 1 ORDER BY ALL LIMIT ${n}`,
          // right rows multiplied: keys duplicated on the left that match a right row
          `SELECT ${sel('l', lk)} FROM ${L} l SEMI JOIN ${R} r ON ${on} GROUP BY ALL HAVING count(*) > 1 ORDER BY ALL LIMIT ${n}`,
          // left rows unmatched
          `SELECT ${sel('l', lk)} FROM ${L} l ANTI JOIN ${R} r ON ${on} WHERE ${notNull('l', lk)} GROUP BY ALL ORDER BY ALL LIMIT ${n}`,
          // right rows unmatched
          `SELECT ${sel('r', rk)} FROM ${R} r ANTI JOIN ${L} l ON ${on} WHERE ${notNull('r', rk)} GROUP BY ALL ORDER BY ALL LIMIT ${n}`,
        ];
        const out: string[][] = [];
        for (const q of queries) for (const row of await l.query(q, { columns: plan.keys.length, maxRows: n })) out.push(row.map((v) => v ?? ''));
        return out;
      }, 'reducer key discovery');
      let keys = [...new Map([...witnesses.map((w) => w.key), ...discovered].filter((k) => k.every((v) => v !== '')).map((k) => [k.join('\u0000'), k])).values()].slice(0, REDUCE_LIMITS.maxKeys);
      if (!keys.length && !nulls.left && !nulls.right) throw new RefusedError('The report has no sample keys to reduce to.');
      onStep('Building the reduced tables from the sample keys');
      await build(keys);
      onStep('Verifying the reduced case');
      current = await analyse(scratch);
      const lost = lostSymptom(original, current, req.criteriaKeys);
      if (lost) throw new RefusedError(`The rows of the example keys alone do not reproduce the selected symptoms (${lost}), so no reduced case is offered. Share the exact data instead, or select fewer criteria.`);
      // Greedy removal while the symptoms hold.
      for (const k of [...keys]) {
        if (keys.length <= 1 || analyses >= REDUCE_LIMITS.maxAnalyses || Date.now() - started > REDUCE_LIMITS.maxMs) break;
        const without = keys.filter((x) => x !== k);
        onStep(`Trying without key ${k.join(', ')} (analysis ${analyses + 1} of at most ${REDUCE_LIMITS.maxAnalyses})`);
        await build(without);
        const r = await analyse(scratch);
        if (keepsSymptoms(original, r, req.criteriaKeys)) {
          keys = without;
          current = r;
        }
      }
      await build(keys); // the kept candidate (the last try may have been rejected)
      steps.push(`reduced to the rows of ${keys.length} key${keys.length === 1 ? '' : 's'}${nulls.left || nulls.right ? ' and one NULL-key row per side that had them' : ''}, verified by ${analyses} analyses`);
    } else {
      onStep('Copying the tables');
      await build(null);
    }
    if (req.redact) {
      onStep('Replacing values with synthetic ones');
      const red = `${scratch}_r`;
      await run(async (l) => {
        const SR = quoteIdent(red);
        await l.query(`CREATE SCHEMA IF NOT EXISTS ${SR}`, { maxRows: 1 });
        // One mapping per key column pair, over both inputs: equal values stay equal.
        for (const [i, k] of plan.keys.entries()) {
          await l.query(`CREATE TABLE ${SR}.${quoteIdent(`__qv_map_${i}`)} AS SELECT v, row_number() OVER (ORDER BY v) AS r FROM (SELECT ${quoteIdent(k.left)} AS v FROM ${S}.${L} UNION SELECT ${quoteIdent(k.right)} FROM ${S}.${R}) WHERE v IS NOT NULL`, { maxRows: 1 });
        }
        for (const [side, T, cols] of [['left', L, lk], ['right', R, rk]] as const) {
          const described = await l.query(`SELECT column_name::VARCHAR, column_type::VARCHAR FROM (DESCRIBE SELECT * FROM ${S}.${T})`, { columns: 2, maxRows: 10_000 });
          const exprs = described.map(([name, type], ci) => {
            const c = quoteIdent(name ?? '');
            const t = (type ?? '').toUpperCase();
            const keyIndex = cols.indexOf(name ?? '');
            if (keyIndex >= 0) return `(SELECT CAST(m.r AS ${t}) FROM ${SR}.${quoteIdent(`__qv_map_${keyIndex}`)} m WHERE m.v = s.${c}) AS ${c}`;
            const rank = `dense_rank() OVER (ORDER BY s.${c})`;
            if (TEXT.test(t)) return `CASE WHEN s.${c} IS NULL THEN NULL ELSE 'v' || ${rank} END AS ${c}`;
            if (NUMERIC.test(t)) return `CASE WHEN s.${c} IS NULL THEN NULL ELSE CAST(${rank} AS ${t}) END AS ${c}`;
            if (t === 'DATE') return `CASE WHEN s.${c} IS NULL THEN NULL ELSE DATE '2000-01-01' + CAST(${rank} - 1 AS INTEGER) END AS ${c}`;
            if (t === 'TIMESTAMP') return `CASE WHEN s.${c} IS NULL THEN NULL ELSE TIMESTAMP '2000-01-01 00:00:00' + to_days(CAST(${rank} - 1 AS INTEGER)) END AS ${c}`;
            if (t === 'BOOLEAN') return `s.${c}`;
            throw new RefusedError(`Column ${name} of ${side === 'left' ? plan.left : plan.right} (column ${ci + 1}) has type ${type}, which the redactor does not replace; no redacted case is offered.`);
          });
          await l.query(`CREATE TABLE ${SR}.${T} AS SELECT ${exprs.join(', ')} FROM ${S}.${T} s`, { maxRows: 1 });
        }
      }, 'redacted case');
      onStep('Verifying the redacted case');
      const r = await analyse(red);
      if (!sameMeasurements(current, r, req.criteriaKeys)) throw new RefusedError('Redaction changed what the analysis measures, so no redacted case is offered.');
      current = r;
      schema = red;
      steps.push('values replaced with synthetic ones (join keys remapped consistently), verified unchanged');
    }
    onStep('Packing the tables');
    const tables = await run(async (l) => {
      const out: ReducedTable[] = [];
      for (const name of [plan.left, plan.right]) {
        const from = `${quoteIdent(schema)}.${quoteIdent(name)}`;
        const [total] = await l.query(`SELECT count(*)::VARCHAR FROM ${quoteIdent(name)}`, { columns: 1, maxRows: 1, exactRows: 1 });
        const snap = await snapshotOnLease(l, from, from, 'all', 64 * 1024 * 1024);
        out.push({ name, columns: snap.columns, bytes: snap.bytes, rows: snap.rows, sourceRows: total?.[0] ?? '0', sample: snap.sample });
      }
      return out;
    }, 'reduced case snapshot');
    const criteria = criteriaFromReport(current).filter((c) => req.criteriaKeys.includes(c.key));
    return { tables, report: current, criteria, analyses, summary: `Made with QueryVerdict's reducer: ${steps.join('; ')}.` };
  } finally {
    await run(async (l) => {
      await l.query(`DROP SCHEMA IF EXISTS ${S} CASCADE`, { maxRows: 1 });
      await l.query(`DROP SCHEMA IF EXISTS ${quoteIdent(`${scratch}_r`)} CASCADE`, { maxRows: 1 });
    }, 'reducer cleanup').catch(() => undefined);
  }
}
