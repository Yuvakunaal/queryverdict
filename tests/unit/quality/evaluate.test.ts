// Rule evaluation on the scripted stand-in engine: result interpretation (satisfied only when the
// check ran and found nothing; violated with exact counts and samples; not checked with a reason
// for every other ending), the operation kind and bounds, and stale/outdated detection.
import { afterEach, describe, expect, it } from 'vitest';
import type { DatasetEntry } from '../../../src/core/datasets/types';
import { EngineSession } from '../../../src/core/engine/session';
import type { DataEpoch, Generation, Rows, SessionEvent } from '../../../src/core/engine/types';
import { DEFAULT_PROFILE } from '../../../src/core/profile/profile';
import { evaluateRule, interpretCounts, interpretSamples, isOutdated, resolveDataset, statusOf, type RuleResult } from '../../../src/core/quality/evaluate';
import type { QualityRule } from '../../../src/core/quality/rules';
import { FakeDriver } from '../engine/fake-driver';

let session: EngineSession;
let driver: FakeDriver;

const entry = (over: Partial<DatasetEntry> = {}): DatasetEntry => ({
  relation: 'payments', kind: 'table', origin: 'imported', state: 'ready', verdictEligible: true,
  identity: { database: 'memory', schema: 'main', oid: '7' },
  columns: [{ name: 'payment_id', type: 'BIGINT', nullable: true }, { name: 'amount', type: 'DECIMAL(10,2)', nullable: true }, { name: 'note', type: 'VARCHAR', nullable: true }],
  ...over,
});
const rule = (over: Partial<QualityRule> = {}): QualityRule => ({ id: 'r1', name: 'payment_id is unique in payments', dataset: 'payments', column: 'payment_id', kind: 'unique', enabled: true, ...over });

interface Script {
  catalog?: Rows | Error;
  counts?: Rows | Error | 'stall';
  samples?: Rows;
}
async function setup(script: Script = {}) {
  driver = new FakeDriver();
  session = new EngineSession({ driver, bootMs: 5_000, recoveryMs: 5_000, memoryLimit: '1GB' });
  await session.start();
  driver.current.handler = (sql) => {
    if (sql.includes('FROM duckdb_columns()')) return script.catalog ?? [['payment_id', 'BIGINT'], ['amount', 'DECIMAL(10,2)'], ['note', 'VARCHAR']];
    if (sql.includes('AS rows_checked')) return script.counts ?? [['3', '0', '0', '0']];
    if (sql.includes('AS row_count')) return script.samples ?? [];
    return undefined;
  };
}
afterEach(() => session?.dispose());
const userCalls = () => driver.current.calls.filter((c) => c.includes('rows_checked') || c.includes('row_count') || c.includes('duckdb_columns()'));

describe('evaluateRule', () => {
  it('Satisfied only after the count statement ran and found zero violating rows; no samples are read', async () => {
    await setup({ counts: [['3', '0', '0', '0']] });
    const kinds: string[] = [];
    session.subscribe((e: SessionEvent) => {
      if (e.type === 'operation' && e.phase === 'queued') kinds.push(e.kind);
    });
    const ev = evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE);
    expect(ev.id).not.toBeNull();
    const r = await ev.result;
    expect(kinds).toEqual(['preview']);
    expect(r).toMatchObject({ status: 'satisfied', counts: { rowsChecked: '3', violatingRows: '0', nullRows: '0', duplicateGroups: '0' }, samples: [] });
    expect(r.stamp).toEqual({ generation: session.generation, epoch: session.epoch });
    expect(r.sql).toHaveLength(1);
    expect(r.sql[0]).toContain('FROM "memory"."main"."payments"');
    expect(userCalls().some((c) => c.includes('row_count'))).toBe(false);
  });

  it('Violated: exact counts as text (beyond 2^53), duplicate groups, and up to 5 samples with NULL kept as null', async () => {
    await setup({ counts: [['9007199254740995', '9007199254740993', '1', '2']], samples: [[null, '1'], ['42', '5'], ['x'.repeat(201), '2']] });
    const r = await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result;
    expect(r.status).toBe('violated');
    if (r.status !== 'violated') return;
    expect(r.counts).toEqual({ rowsChecked: '9007199254740995', violatingRows: '9007199254740993', nullRows: '1', duplicateGroups: '2' });
    expect(r.samples).toEqual([
      { value: null, truncated: false, rows: '1' },
      { value: '42', truncated: false, rows: '5' },
      { value: 'x'.repeat(200), truncated: true, rows: '2' },
    ]);
    expect(r.sql).toHaveLength(2);
    expect(r.sql[1]).toContain('LIMIT 5');
  });

  it('Not checked (table missing) without engine work when the dataset is not listed or not available', async () => {
    await setup();
    const r1 = await evaluateRule(session, rule({ dataset: 'gone' }), [entry()], DEFAULT_PROFILE).result;
    expect(r1).toMatchObject({ status: 'not-checked', reason: 'table-missing', stamp: null });
    const r2 = await evaluateRule(session, rule(), [entry({ state: 'needs-reimport' })], DEFAULT_PROFILE).result;
    expect(r2).toMatchObject({ status: 'not-checked', reason: 'table-missing' });
    expect(r2.status === 'not-checked' && r2.message).toMatch(/imported again/);
    expect(userCalls()).toEqual([]);
  });

  it('Not checked (table missing / column missing / not applicable) from the live catalog, never satisfied', async () => {
    await setup({ catalog: [] });
    expect(await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result).toMatchObject({ status: 'not-checked', reason: 'table-missing' });
    session.dispose();
    await setup({ catalog: [['other', 'BIGINT']] });
    expect(await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result).toMatchObject({ status: 'not-checked', reason: 'column-missing' });
    session.dispose();
    await setup({ catalog: [['payment_id', 'VARCHAR']] });
    const r = await evaluateRule(session, rule({ kind: 'non_negative' }), [entry()], DEFAULT_PROFILE).result;
    expect(r).toMatchObject({ status: 'not-checked', reason: 'not-applicable' });
    expect(userCalls().some((c) => c.includes('rows_checked'))).toBe(false);
  });

  it('Not checked (engine error) when the engine fails or returns an unexpected shape', async () => {
    await setup({ counts: new Error('Binder Error: boom') });
    const r = await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result;
    expect(r).toMatchObject({ status: 'not-checked', reason: 'engine-error' });
    session.dispose();
    await setup({ counts: [['3', 'many', '0', '0']] });
    expect(await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result).toMatchObject({ status: 'not-checked', reason: 'engine-error' });
  });

  it('Not checked (invalid rule) for a malformed rule, without engine work', async () => {
    await setup();
    const r = await evaluateRule(session, rule({ kind: 'range', column: 'amount', min: 9, max: 1 }), [entry()], DEFAULT_PROFILE).result;
    expect(r).toMatchObject({ status: 'not-checked', reason: 'invalid-rule' });
    expect(userCalls()).toEqual([]);
  });

  it('Not checked (cancelled) when cancelled while running', async () => {
    await setup({ counts: 'stall' });
    const ev = evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE);
    await new Promise((res) => setTimeout(res, 10));
    ev.cancel();
    expect(await ev.result).toMatchObject({ status: 'not-checked', reason: 'cancelled' });
  });

  it('Not checked (superseded) when the data changes while the check runs', async () => {
    await setup({ counts: 'stall' });
    const ev = evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE);
    await new Promise((res) => setTimeout(res, 10));
    session.markDataChanged();
    driver.current.pending[0]?.resolve([['3', '0', '0', '0']]);
    expect(await ev.result).toMatchObject({ status: 'not-checked', reason: 'superseded' });
  });
});

describe('interpretation', () => {
  it('interpretCounts requires one row of exact counts in the declared shape', () => {
    expect(interpretCounts({ kind: 'unique' }, [['2', '0', '0', '0']])).toEqual({ counts: { rowsChecked: '2', violatingRows: '0', nullRows: '0', duplicateGroups: '0' } });
    expect(interpretCounts({ kind: 'not_null' }, [['2', '1', '1', null]])).toEqual({ counts: { rowsChecked: '2', violatingRows: '1', nullRows: '1', duplicateGroups: null } });
    expect(interpretCounts({ kind: 'unique' }, [])).toHaveProperty('error');
    expect(interpretCounts({ kind: 'unique' }, [['2', '0', '0', null]])).toHaveProperty('error');
    expect(interpretCounts({ kind: 'range' }, [['2', '0', '0', '1']])).toHaveProperty('error');
    expect(interpretCounts({ kind: 'range' }, [['2', '-1', '0', null]])).toHaveProperty('error');
    expect(interpretCounts({ kind: 'range' }, [['2', '3', '0', null]])).toHaveProperty('error');
    expect(interpretCounts({ kind: 'range' }, [['2.0', '0', '0', null]])).toHaveProperty('error');
  });
  it('statusOf: zero violating rows is satisfied; anything else is violated', () => {
    expect(statusOf({ rowsChecked: '0', violatingRows: '0', nullRows: '0', duplicateGroups: null })).toBe('satisfied');
    expect(statusOf({ rowsChecked: '5', violatingRows: '1', nullRows: '0', duplicateGroups: null })).toBe('violated');
  });
  it('interpretSamples keeps at most 5, cuts long values, keeps NULL and empty distinct', () => {
    const s = interpretSamples([['', '1'], [null, '2'], ['a', '1'], ['b', '1'], ['c', '1'], ['d', '1']]);
    expect(s).toHaveLength(5);
    expect(s[0]).toEqual({ value: '', truncated: false, rows: '1' });
    expect(s[1]).toEqual({ value: null, truncated: false, rows: '2' });
  });
  it('resolveDataset uses the registry identity when present', () => {
    expect(resolveDataset('payments', [entry()])).toEqual({ ref: { relation: 'payments', database: 'memory', schema: 'main' } });
    expect(resolveDataset('payments', [entry({ identity: undefined })])).toEqual({ ref: { relation: 'payments' } });
    expect(resolveDataset('payments', [entry({ state: 'changed' })])).toHaveProperty('ref');
    expect(resolveDataset('payments', [entry({ state: 'missing' })])).toHaveProperty('missing');
  });
});

describe('isOutdated', () => {
  const g = (n: number) => n as Generation;
  const e = (n: number) => n as DataEpoch;
  const checked: RuleResult = { ruleId: 'r1', checkKey: 'k', sql: [], status: 'satisfied', counts: { rowsChecked: '1', violatingRows: '0', nullRows: '0', duplicateGroups: '0' }, samples: [], stamp: { generation: g(1), epoch: e(0) } };
  it('is outdated when the generation or the epoch differs, or no engine is running', () => {
    expect(isOutdated(checked, { generation: g(1), epoch: e(0) })).toBe(false);
    expect(isOutdated(checked, { generation: g(1), epoch: e(1) })).toBe(true);
    expect(isOutdated(checked, { generation: g(2), epoch: e(0) })).toBe(true);
    expect(isOutdated(checked, { generation: null, epoch: e(0) })).toBe(true);
  });
  it('a result that never reached the engine has no stamp and is never outdated', () => {
    const nc: RuleResult = { ruleId: 'r1', checkKey: 'k', sql: [], status: 'not-checked', reason: 'table-missing', message: 'm', stamp: null };
    expect(isOutdated(nc, { generation: g(9), epoch: e(9) })).toBe(false);
  });
  it('a real check becomes outdated after the session marks data changed', async () => {
    await setup();
    const r = await evaluateRule(session, rule(), [entry()], DEFAULT_PROFILE).result;
    expect(isOutdated(r, { generation: session.generation, epoch: session.epoch })).toBe(false);
    session.markDataChanged();
    expect(isOutdated(r, { generation: session.generation, epoch: session.epoch })).toBe(true);
  });
});
