// The profile operation and store on the scripted stand-in engine: one `preview` operation,
// explicit start only, identity re-check, column cap, tolerated moment failures, stale-result
// rejection, cancellation and outdated tracking.
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionEvent } from '../../../src/core/engine/types';
import { EngineSession } from '../../../src/core/engine/session';
import { DEFAULT_PROFILE } from '../../../src/core/profile/profile';
import { isOutdated, profileBounds, profileTable } from '../../../src/core/profiling/profile';
import { createProfilerStore, slotFor } from '../../../src/stores/profilerStore';
import { FakeDriver } from '../engine/fake-driver';

let session: EngineSession;
let driver: FakeDriver;
const target = { relation: 'my "t"', identity: { database: 'memory', schema: 'main', oid: '42' } };
const BEYOND = '9007199254740993';
const tick = (ms = 10) => new Promise((res) => setTimeout(res, ms));

async function setup(opts: { oid?: string; columns?: [string, string][]; stall?: boolean; momentsFail?: boolean } = {}) {
  driver = new FakeDriver();
  session = new EngineSession({ driver, bootMs: 5_000, recoveryMs: 5_000, memoryLimit: '1GB' });
  await session.start();
  const columns = opts.columns ?? [['id', 'BIGINT'], ['na"me', 'VARCHAR']];
  driver.current.handler = (sql) => {
    if (sql.includes('FROM duckdb_tables()')) return [[opts.oid ?? '42']];
    if (sql.includes('FROM duckdb_columns()')) return columns;
    if (sql.includes('SELECT DISTINCT *')) return opts.stall ? 'stall' : [[BEYOND, '9007199254740990']];
    if (sql.includes('AS c0') && sql.includes('avg(')) return opts.momentsFail ? new Error('Out of Range Error: overflow') : [['2.5', '2.0', '1.0']];
    if (sql.includes('AS c0')) {
      return sql.includes('length(') ? [[BEYOND, '7', '9007199254740986', '3', '4', 'a', 'zz', '1', '2']] : [[BEYOND, BEYOND, '0', BEYOND, '0', '-1', BEYOND, null, null]];
    }
    if (sql.includes('GROUP BY')) return sql.startsWith('WITH') ? Array.from({ length: 12 }, (_, i) => [String(i), '-1.0', '9.0e15', i === 11 ? '1' : '0', '0']) : [[null, '9007199254740986'], ['a', '4']];
    return undefined;
  };
}
afterEach(() => session?.dispose());

const profileCalls = () => driver.current.calls.filter((c) => c.includes('AS c0') || c.includes('GROUP BY') || c.includes('DISTINCT *'));

describe('profileTable', () => {
  it('is one preview operation bounded by the release profile; counts stay exact text', async () => {
    await setup();
    const events: SessionEvent[] = [];
    session.subscribe((e) => events.push(e));
    const h = profileTable(session, target, DEFAULT_PROFILE, { now: () => new Date('2026-11-28T00:00:00Z') });
    expect(h.kind).toBe('preview');
    const r = await h.result;
    expect(r.terminal.status).toBe('ok');
    expect(events.filter((e) => e.type === 'operation' && e.phase === 'queued')).toHaveLength(1);
    expect(profileBounds(DEFAULT_PROFILE)).toEqual({ queueWaitMs: 30_000, runMs: 30_000, cancelGraceMs: 2_000, cleanupMs: 5_000 });
    const p = r.value;
    expect(p).toMatchObject({ rows: BEYOND, duplicateRows: '3', missingValues: '9007199254740986', columnCount: 2, profiledAt: '2026-11-28T00:00:00.000Z', stamp: { generation: session.generation, epoch: session.epoch } });
    expect(p?.columns[0]).toMatchObject({ name: 'id', distinct: BEYOND, max: { kind: 'text', text: BEYOND }, mean: '2.5' });
    expect(p?.columns[0]?.histogram?.bins).toHaveLength(12);
    expect(p?.columns[1]).toMatchObject({ name: 'na"me', typeClass: 'text', histogram: null, mean: null, minLength: '1' });
    expect(p?.columns[1]?.topValues[0]).toEqual({ value: { kind: 'null' }, count: '9007199254740986' });
    expect(driver.current.calls.some((c) => c.includes('FROM "memory"."main"."my ""t"""'))).toBe(true);
  });

  it('caps the columns profiled and lists the rest', async () => {
    await setup({ columns: [['a', 'BIGINT'], ['b', 'BIGINT'], ['c', 'BIGINT']] });
    const r = await profileTable(session, target, DEFAULT_PROFILE, { maxColumns: 2 }).result;
    expect(r.value?.columns.map((c) => c.name)).toEqual(['a', 'b']);
    expect(r.value?.skippedColumns).toEqual([{ name: 'c', type: 'BIGINT' }]);
    expect(r.value?.columnCount).toBe(3);
    expect(profileCalls().some((c) => c.includes('"c"'))).toBe(false);
  });

  it('a failed moments query is recorded on the column; the profile still completes', async () => {
    await setup({ momentsFail: true });
    const r = await profileTable(session, target, DEFAULT_PROFILE).result;
    expect(r.terminal.status).toBe('ok');
    expect(r.value?.columns[0]?.momentsError).toMatch(/overflow/);
  });

  it('refuses a removed or replaced table before reading any data', async () => {
    await setup({ oid: '99' });
    const r = await profileTable(session, target, DEFAULT_PROFILE).result;
    expect(r.terminal).toMatchObject({ status: 'refused', reason: expect.stringMatching(/no longer the table/) });
    expect(profileCalls()).toEqual([]);
  });

  it('a result read before a data change or engine restart is never delivered', async () => {
    await setup({ stall: true });
    const h = profileTable(session, target, DEFAULT_PROFILE);
    await tick();
    session.markDataChanged();
    driver.current.pending[0]?.resolve([['1', '1']]);
    expect((await h.result).terminal).toMatchObject({ status: 'refused', reason: expect.stringMatching(/data changed/) });
    const h2 = profileTable(session, target, DEFAULT_PROFILE);
    await tick();
    await session.restart('test');
    expect((await h2.result).terminal.status).toBe('stale');
  });
});

describe('profiler store', () => {
  it('starts only on request, then marks the shown profile outdated when the data changes', async () => {
    await setup();
    const store = createProfilerStore(session, DEFAULT_PROFILE);
    await tick();
    expect(profileCalls()).toEqual([]);
    expect(slotFor(store.getSnapshot(), target.relation)).toEqual({ run: { status: 'idle' }, profile: null });
    store.start(target);
    expect(slotFor(store.getSnapshot(), target.relation).run.status).toBe('running');
    await tick(20);
    const slot = slotFor(store.getSnapshot(), target.relation);
    expect(slot.run.status).toBe('idle');
    expect(slot.profile?.rows).toBe(BEYOND);
    expect(isOutdated(slot.profile!.stamp, store.getSnapshot().engine)).toBe(false);
    session.markDataChanged();
    expect(isOutdated(slot.profile!.stamp, store.getSnapshot().engine)).toBe(true);
    store.clear(target.relation);
    expect(store.getSnapshot().slots.size).toBe(0);
    store.dispose();
  });

  it('cancel stops a running profile and keeps the previous one', async () => {
    await setup({ stall: true });
    const store = createProfilerStore(session, DEFAULT_PROFILE);
    store.start(target);
    await tick();
    expect(slotFor(store.getSnapshot(), target.relation).run).toMatchObject({ status: 'running', phase: 'active' });
    store.cancel(target.relation);
    await tick(30);
    expect(slotFor(store.getSnapshot(), target.relation)).toMatchObject({ run: { status: 'cancelled', message: expect.stringMatching(/cancelled/) }, profile: null });
    store.dispose();
  });

  it('errors are reported with their reason', async () => {
    await setup({ oid: '7' });
    const store = createProfilerStore(session, DEFAULT_PROFILE);
    store.start(target);
    await tick(20);
    expect(slotFor(store.getSnapshot(), target.relation).run).toMatchObject({ status: 'error', message: expect.stringMatching(/no longer the table/) });
    store.dispose();
  });
});
