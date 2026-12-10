// Query checks as one operation on the engine session (P-140). It holds the engine exclusively
// through its lease, so nothing changes the data while it runs; every statement is a read-only
// SELECT in auto-commit. It refuses while the user has a transaction open (a failing probe would
// abort it), outside the active folder (P-136), and for queries it cannot repeat faithfully.
import { refuseOpenTransaction } from '../datasets/transaction';
import type { EngineSession } from '../engine/session';
import type { Lease, OperationBounds, OperationHandle, OperationResult } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { checkFolderAccess } from '../query/folderGuard';
import { RefusedError } from '../util/errors';
import { parserQualified } from '../verdict/parser-adapter';
import { analyseScope, finish, NotCheckable, preflight } from './analyse';
import { Collector, type Limits } from './collector';
import { boundJoins } from './guard';
import { Probe, TooManyProbes, type Querier } from './probe';
import { ParseFailed, parseSelect } from './tree';
import type { ChecksReport, ChecksStatus } from './types';

export interface CheckInput {
  readonly sql: string;
  readonly engineVersion: string | null | undefined;
  readonly limits: Limits;
  readonly signal?: AbortSignal | null;
}

export type CheckBody = Pick<ChecksReport, 'status' | 'reason' | 'steps' | 'findings' | 'checked' | 'notChecked' | 'resultRows' | 'statements'>;

/** Runs the checks against any querier (the session lease, or a test engine). */
export async function runChecks(querier: Querier, input: CheckInput): Promise<CheckBody> {
  const probe = new Probe(querier);
  const c = new Collector(probe, input.limits, input.signal ?? null);
  const done = (status: ChecksStatus, rows: bigint | null, reason?: string): CheckBody => ({
    status, ...(reason ? { reason } : {}), steps: c.steps, findings: sortFindings(c.findings), checked: c.checked, notChecked: c.notChecked, resultRows: rows === null ? null : rows.toString(), statements: probe.statements,
  });
  const unqualified = parserQualified(input.engineVersion);
  if (unqualified) return done('unsupported', null, `Query checks are unavailable: ${unqualified}.`);
  try {
    const node = await parseSelect(probe.scalar, input.sql);
    const aggregates = await preflight(c, node);
    const bound = await boundJoins(c, node);
    if (bound.exceeded) {
      c.skip(bound.exceeded);
      return done('unsupported', null, `Not checked: ${bound.exceeded}.`);
    }
    for (const u of bound.unbounded) c.skip(u);
    const result = await analyseScope(c, node, [], 'Main query', aggregates);
    await finish(c, () => probe.sql(node, []), result.rows, result.step);
    return done(c.steps.length ? (c.notChecked.length ? 'partial' : 'checked') : 'unsupported', result.rows, c.steps.length ? undefined : 'nothing in this query could be measured');
  } catch (e) {
    if (e instanceof NotCheckable) return done('unsupported', null, `Not checked: ${e.message}.`);
    if (e instanceof ParseFailed) return done('unsupported', null, /only select/i.test(e.message) ? 'Query checks read SELECT queries only.' : `Query checks could not read this query: ${e.message.split('\n')[0]}.`);
    if (e instanceof TooManyProbes) {
      c.skip(e.message);
      return done('partial', null);
    }
    throw e;
  }
}

const RANK = { suspicious: 0, observed: 1 } as const;
const sortFindings = <T extends { category: keyof typeof RANK }>(f: readonly T[]) => [...f].sort((a, b) => RANK[a.category] - RANK[b.category]);

export function checksBounds(profile: ReleaseProfile): OperationBounds {
  const b = profile.bounds;
  return { queueWaitMs: b.queueWaitMs, runMs: b.verdictMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
}

export function checkQuery(session: EngineSession, profile: ReleaseProfile, sql: string): OperationHandle<ChecksReport> {
  const epoch = () => session.epoch;
  const body = async (lease: Lease): Promise<ChecksReport> => {
    const folders = session.folderContext();
    const refusal = folders ? checkFolderAccess(sql, folders) : null;
    if (refusal) throw new RefusedError(`Not checked: ${refusal.reason}`);
    await refuseOpenTransaction(lease, 'running Query checks');
    const stamp = { generation: lease.generation, epoch: epoch() };
    const result = await runChecks(lease, {
      sql,
      engineVersion: session.info?.duckdb,
      limits: { pairRows: profile.verdict.executionPairRows, maxInputRows: profile.verdict.maxInputRows },
      signal: lease.signal,
    });
    return { id: crypto.randomUUID(), sqlText: sql, stamp, ...result };
  };
  const inner = session.submit<ChecksReport>('checks', body, checksBounds(profile), 'the query in the editor');
  const result = inner.result.then((r): OperationResult<ChecksReport> => {
    if (r.terminal.status !== 'ok' || !r.value) return r;
    if (r.cancelRequested) return { terminal: { status: 'cancelled', by: 'user', stop: 'cooperative' }, generation: r.generation };
    if (r.value.stamp.generation !== session.generation) return { terminal: { status: 'stale', reason: 'generation-changed' }, generation: r.generation };
    if (r.value.stamp.epoch !== session.epoch) return { terminal: { status: 'refused', reason: 'The data changed while Query checks ran. Run them again.' }, generation: r.generation };
    return r;
  });
  return { id: inner.id, kind: inner.kind, get generation() { return inner.generation; }, result, cancel: () => inner.cancel() };
}
