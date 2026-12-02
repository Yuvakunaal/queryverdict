// Quality store and presentation model: validated authoring, explicit sequential evaluation on the
// session queue, cancel, outdated detection, export, display status and the rule editor's draft.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { DatasetEntry } from '../../../src/core/datasets/types';
import { EngineSession } from '../../../src/core/engine/session';
import type { Rows } from '../../../src/core/engine/types';
import { DEFAULT_PROFILE } from '../../../src/core/profile/profile';
import type { QualityRuleInput } from '../../../src/core/quality/rules';
import { QualityView } from '../../../src/features/quality/QualityView';
import { buildRule, displayStatus, draftFor, formatCount, kindOptions, resultSentence, summarise, summaryText, withColumn } from '../../../src/features/quality/model';
import { createQualityStore, type QualityStore } from '../../../src/stores/qualityStore';
import { FakeDriver } from '../engine/fake-driver';

const entry = (over: Partial<DatasetEntry> = {}): DatasetEntry => ({
  relation: 'payments', kind: 'table', origin: 'imported', state: 'ready', verdictEligible: true,
  identity: { database: 'memory', schema: 'main', oid: '7' },
  columns: [{ name: 'payment_id', type: 'BIGINT', nullable: true }, { name: 'amount', type: 'DOUBLE', nullable: true }, { name: 'note', type: 'VARCHAR', nullable: true }],
  ...over,
});
const input = (over: Partial<QualityRuleInput> = {}): QualityRuleInput => ({ name: '', dataset: 'payments', column: 'payment_id', kind: 'unique', enabled: true, ...over });
const tick = (ms = 10) => new Promise((res) => setTimeout(res, ms));

let session: EngineSession;
let driver: FakeDriver;
let store: QualityStore;
let datasets: DatasetEntry[];
let counts: (sql: string) => Rows | 'stall';

async function setup() {
  driver = new FakeDriver();
  session = new EngineSession({ driver, bootMs: 5_000, recoveryMs: 5_000, memoryLimit: '1GB' });
  await session.start();
  datasets = [entry()];
  counts = () => [['4', '0', '0', '0']];
  driver.current.handler = (sql) => {
    if (sql.includes('FROM duckdb_columns()')) return [['payment_id', 'BIGINT'], ['amount', 'DOUBLE'], ['note', 'VARCHAR']];
    if (sql.includes('AS rows_checked')) return counts(sql);
    if (sql.includes('AS row_count')) return [['-1', '2']];
    return undefined;
  };
  store = createQualityStore({ session, profile: DEFAULT_PROFILE, datasets: () => datasets });
}
afterEach(() => {
  store?.dispose();
  session?.dispose();
});
const countCalls = () => driver.current.calls.filter((c) => c.includes('AS rows_checked')).length;

describe('quality store authoring', () => {
  it('adds a valid rule with a generated name; refuses an invalid one and stores nothing', async () => {
    await setup();
    const r = store.add(input());
    expect(r.ok).toBe(true);
    expect(store.getSnapshot().rules[0]).toMatchObject({ name: 'payment_id is unique in payments', kind: 'unique', enabled: true });
    const bad = store.add(input({ column: 'amount', kind: 'range', min: 5, max: 1 }));
    expect(bad).toEqual({ ok: false, errors: { max: 'The maximum must be at least the minimum.' } });
    const wrongType = store.add(input({ column: 'note', kind: 'non_negative' }));
    expect(wrongType.ok === false && wrongType.errors.kind).toMatch(/numeric column/);
    expect(store.getSnapshot().rules).toHaveLength(1);
    expect(countCalls()).toBe(0); // nothing is evaluated without an explicit action
  });

  it('a change to the checked definition drops the result; a rename keeps it', async () => {
    await setup();
    const r = store.add(input());
    if (!r.ok) throw new Error('add failed');
    store.evaluate([r.id]);
    await tick();
    expect(store.getSnapshot().results[r.id]?.status).toBe('satisfied');
    store.update(r.id, input({ name: 'renamed' }));
    expect(store.getSnapshot().results[r.id]?.status).toBe('satisfied');
    store.update(r.id, input({ column: 'amount', kind: 'non_negative' }));
    expect(store.getSnapshot().results[r.id]).toBeUndefined();
  });
});

describe('quality store evaluation', () => {
  it('Evaluate all runs every enabled rule once, one operation at a time; disabled rules are skipped', async () => {
    await setup();
    store.add(input());
    store.add(input({ column: 'amount', kind: 'non_negative' }));
    const off = store.add(input({ column: 'note', kind: 'not_null' }));
    if (!off.ok) throw new Error('add failed');
    store.setEnabled(off.id, false);
    let maxConcurrent = 0;
    let live = 0;
    session.subscribe((e) => {
      if (e.type !== 'operation') return;
      if (e.phase === 'active') maxConcurrent = Math.max(maxConcurrent, ++live);
      if (e.phase === 'settled') live--;
    });
    counts = (sql) => (sql.includes('< 0') ? [['4', '1', '0', null]] : [['4', '0', '0', '0']]);
    store.evaluateAll();
    expect(store.getSnapshot().running).not.toBeNull();
    await tick(30);
    const s = store.getSnapshot();
    expect(s.running).toBeNull();
    expect(s.pending).toEqual([]);
    expect(Object.values(s.results).map((r) => r.status).sort()).toEqual(['satisfied', 'violated']);
    expect(s.results[off.id]).toBeUndefined();
    expect(maxConcurrent).toBe(1);
    expect(countCalls()).toBe(2);
    expect(summaryText(summarise(s))).toBe('1 satisfied · 1 violated · 1 disabled');
  });

  it('Cancel stops the running check and records queued ones as Not checked (cancelled)', async () => {
    await setup();
    counts = () => 'stall';
    const a = store.add(input());
    const b = store.add(input({ column: 'amount', kind: 'non_negative' }));
    if (!a.ok || !b.ok) throw new Error('add failed');
    store.evaluateAll();
    await tick();
    store.cancel();
    await tick(30);
    const s = store.getSnapshot();
    expect(s.results[a.id]).toMatchObject({ status: 'not-checked', reason: 'cancelled' });
    expect(s.results[b.id]).toMatchObject({ status: 'not-checked', reason: 'cancelled' });
    expect(s.running).toBeNull();
  });

  it('a satisfied result turns Outdated when the data changes, and is not counted as satisfied', async () => {
    await setup();
    const r = store.add(input());
    if (!r.ok) throw new Error('add failed');
    store.evaluate([r.id]);
    await tick();
    const rule = store.getSnapshot().rules[0]!;
    expect(displayStatus(rule, store.getSnapshot())).toBe('satisfied');
    session.markDataChanged();
    expect(displayStatus(rule, store.getSnapshot())).toBe('outdated');
    expect(summarise(store.getSnapshot()).satisfied).toBe(0);
    const exported = JSON.parse(store.exportJson()) as { rules: { result: { status: string; outdated: boolean } }[] };
    expect(exported.rules[0]?.result).toMatchObject({ status: 'outdated', outdated: true });
  });

  it('a missing dataset is Not checked, never satisfied, and the export says so', async () => {
    await setup();
    const r = store.add(input());
    if (!r.ok) throw new Error('add failed');
    datasets = [];
    store.evaluate([r.id]);
    await tick();
    expect(store.getSnapshot().results[r.id]).toMatchObject({ status: 'not-checked', reason: 'table-missing' });
    const exported = JSON.parse(store.exportJson()) as { format: string; rules: { result: { status: string; reason: string } }[] };
    expect(exported.format).toBe('queryverdict-data-quality-rules');
    expect(exported.rules[0]?.result).toMatchObject({ status: 'not-checked', reason: 'table-missing' });
  });

  it('removing a rule cancels its check and drops its result', async () => {
    await setup();
    counts = () => 'stall';
    const r = store.add(input());
    if (!r.ok) throw new Error('add failed');
    store.evaluate([r.id]);
    await tick();
    store.remove(r.id);
    await tick(30);
    expect(store.getSnapshot().rules).toEqual([]);
    expect(store.getSnapshot().results).toEqual({});
  });
});

describe('model', () => {
  it('kind options disable numeric kinds on a text column, with the reason', () => {
    const d = withColumn(draftFor(null, [entry()]), [entry()], 'note');
    const opts = kindOptions(d, [entry()]);
    expect(opts.map((o) => [o.kind, o.disabled])).toEqual([
      ['unique', null],
      ['not_null', null],
      ['non_negative', 'Needs a numeric column; this column is VARCHAR.'],
      ['range', 'Needs a numeric column; this column is VARCHAR.'],
    ]);
  });
  it('a kind that no longer applies falls back to unique when the column changes', () => {
    const d = { ...draftFor(null, [entry()]), column: 'amount', kind: 'range' as const };
    expect(withColumn(d, [entry()], 'note').kind).toBe('unique');
    expect(withColumn(d, [entry()], 'payment_id').kind).toBe('range');
  });
  it('buildRule reports field errors for bounds', () => {
    const d = { ...draftFor(null, [entry()]), column: 'amount', kind: 'range' as const, min: 'x', max: '' };
    expect(buildRule(d, [entry()]).errors).toEqual({ min: 'Enter a number, for example 0, 12.5 or -3.', max: 'Enter a maximum.' });
    expect(buildRule({ ...d, min: '10', max: '1' }, [entry()]).errors).toEqual({ max: 'The maximum must be at least the minimum.' });
    expect(buildRule({ ...d, min: '0', max: '10.5' }, [entry()]).value).toMatchObject({ kind: 'range', min: 0, max: 10.5 });
  });
  it('formats counts without changing their digits, and words results without overclaiming', () => {
    expect(formatCount('9007199254740993')).toBe('9,007,199,254,740,993');
    const rule = { id: 'r', name: 'n', dataset: 'payments', column: 'amount', kind: 'non_negative' as const, enabled: true };
    const base = { ruleId: 'r', checkKey: 'k', sql: [], samples: [], stamp: { generation: 1 as never, epoch: 0 as never } };
    expect(resultSentence(rule, { ...base, status: 'satisfied', counts: { rowsChecked: '0', violatingRows: '0', nullRows: '0', duplicateGroups: null } })).toMatch(/dataset is empty/);
    expect(resultSentence(rule, { ...base, status: 'satisfied', counts: { rowsChecked: '5', violatingRows: '0', nullRows: '2', duplicateGroups: null } })).toBe('No violating rows: 5 rows checked. 2 NULL values were not checked by this rule.');
  });
});

describe('QualityView (static render)', () => {
  it('empty state', async () => {
    await setup();
    const html = renderToStaticMarkup(createElement(QualityView, { store, datasets, onExport: () => undefined, onOpenSql: () => undefined }));
    expect(html).toContain('Data quality rules');
    expect(html).toContain('No rules declared');
    expect(html).toContain('separate from the join expectations');
  });
  it('a violated rule shows its badge text, counts, samples and SQL', async () => {
    await setup();
    counts = () => [['4', '1', '0', null]];
    const r = store.add(input({ column: 'amount', kind: 'non_negative' }));
    if (!r.ok) throw new Error('add failed');
    store.evaluate([r.id]);
    await tick();
    const html = renderToStaticMarkup(createElement(QualityView, { store, datasets, onExport: () => undefined, onOpenSql: () => undefined }));
    expect(html).toContain('data-status="violated"');
    expect(html).toContain('>Violated<');
    expect(html).toContain('Violating rows');
    expect(html).toContain('-1');
    expect(html).toContain('SQL used');
    expect(html).toContain('Engine generation');
  });
});
