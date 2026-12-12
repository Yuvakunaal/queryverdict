// M13 demo, landing and navigation units: the bundled files, loadDemo's steps and outcomes on a
// fake importer/registry, the demo store (one load at a time; query and expectation only after a
// complete load), the replacement-confirmation model, hash navigation and the landing page's
// statements. Known answers come from tests/fixtures/demo/expected.json, which the generator
// computes by brute force (and tests/oracle/test_demo.py checks against the oracle).
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DatasetEntry, ImportOptions, ImportRequest } from '../../../src/core/datasets/types';
import type { OperationHandle, OperationId, OperationResult } from '../../../src/core/engine/types';
import { mergeCatalog } from '../../../src/core/datasets/reconcile';
import { DEMO_EXPECTATION, DEMO_FILES, demoQuery, loadDemo, type DemoLoad } from '../../../src/demo/demo';
import { demoImpact, type DemoImpactInput } from '../../../src/features/demo/model';
import { Landing, LANDING_EXAMPLE } from '../../../src/features/landing/Landing';
import { APP_VERSION } from '../../../src/app/links';
import { DemoPanel } from '../../../src/features/demo/DemoPanel';
import { DemoDialog } from '../../../src/features/demo/DemoDialog';
import { createDemoStore, demoFailureText } from '../../../src/stores/demoStore';
import { createExpectationStore } from '../../../src/stores/expectationStore';
import { createNavigation, viewOfHash } from '../../../src/stores/navigation';
import { SOURCE_URL } from '../../../src/app/links';
import type { Datasets } from '../../../src/core/datasets/registry';

const expected = JSON.parse(readFileSync(new URL('../../fixtures/demo/expected.json', import.meta.url), 'utf8')) as {
  query: string;
  expectation: unknown;
  output: { rows: number };
  matchedPairs: number;
  left: { inputRows: number; excessCopies: number; droppedRows: number; nullKeyRows: number };
  right: { droppedRows: number };
  witnesses: { fanOut: { key: number }[]; unmatchedLeft: number[]; unmatchedRight: number[] };
};

const tick = () => new Promise((r) => setTimeout(r, 0));

type Outcome = OperationResult<DatasetEntry>;
const ok = (relation: string, file: string): Outcome => ({ terminal: { status: 'ok' }, value: entry(relation, 'demo', file), generation: 1 as never });
function entry(relation: string, origin: DatasetEntry['origin'], file?: string, state: DatasetEntry['state'] = 'ready'): DatasetEntry {
  return { relation, kind: 'table', origin, state, verdictEligible: true, identity: { database: 'memory', schema: 'main', oid: `oid-${relation}` }, ...(file ? { source: { fileName: file, bytes: 10, format: 'csv' as const } } : {}) };
}
function handle<T>(result: Promise<OperationResult<T>>, onCancel: () => void = () => undefined): OperationHandle<T> {
  return { id: 'op' as OperationId, kind: 'import', generation: null, result, cancel: onCancel };
}

/** A fake importer and registry that record what loadDemo asks for. */
function fake(opts: { entries?: DatasetEntry[]; outcomes?: (Outcome | Promise<Outcome>)[]; removeOutcome?: OperationResult<void>; afterImport?: DatasetEntry[] } = {}) {
  const log: string[] = [];
  let imported = false;
  const imports: { reqs: readonly ImportRequest[]; options?: ImportOptions }[] = [];
  const cancelled: string[] = [];
  const datasets = {
    registry: {
      // After the imports, the catalog shows what is really there (default: both demo tables ready).
      getSnapshot: () => (imported ? (opts.afterImport ?? [entry('orders', 'demo', 'orders.csv'), entry('customers', 'demo', 'customers.csv')]) : (opts.entries ?? [])),
      reconcile: async () => {
        log.push('reconcile');
      },
      remove: (relation: string, target?: { origin: string }) => {
        log.push(`remove ${relation} ${target?.origin ?? '-'}`);
        return handle(Promise.resolve(opts.removeOutcome ?? { terminal: { status: 'ok' }, generation: 1 as never }));
      },
    },
    importer: {
      import: (reqs: readonly ImportRequest[], options?: ImportOptions) => {
        log.push(`import ${reqs.map((r) => r.file.name).join(',')} ${options?.origin}`);
        imported = true;
        imports.push({ reqs, ...(options ? { options } : {}) });
        const outs = opts.outcomes ?? [ok('orders', 'orders.csv'), ok('customers', 'customers.csv')];
        return { handles: outs.map((o, i) => handle(Promise.resolve(o), () => cancelled.push(String(i)))), progress: { getSnapshot: () => [], subscribe: () => () => undefined } };
      },
    },
  } as unknown as Pick<Datasets, 'importer' | 'registry'>;
  return { datasets, log, imports, cancelled };
}

describe('bundled demo files (M13)', () => {
  it('are the generated CSV files, bundled as text', () => {
    expect(DEMO_FILES.map((f) => f.name)).toEqual(['orders.csv', 'customers.csv']);
    for (const f of DEMO_FILES) expect(f.text).toBe(readFileSync(new URL(`../../../src/demo/${f.name}`, import.meta.url), 'utf8'));
  });
  it('the example query and expectation are the generator’s (UI_SPECIFICATION §5, AM-011(d))', () => {
    expect(demoQuery()).toBe(expected.query);
    expect(DEMO_EXPECTATION).toEqual(expected.expectation);
  });
  it('the example query names the tables the demo was loaded as, quoting only when needed', () => {
    expect(demoQuery({ orders: 'orders_2', customers: 'customers' })).toContain('FROM orders_2 AS o');
    expect(demoQuery({ orders: 'Orders', customers: 'customers' })).toContain('FROM "Orders" AS o');
  });
});

describe('loadDemo', () => {
  it('imports both files through the importer with the demo origin and returns the table names', async () => {
    const f = fake();
    const r = await loadDemo(f.datasets).result;
    expect(r.terminal.status).toBe('ok');
    expect(r.value?.tables).toEqual({ orders: 'orders', customers: 'customers' });
    expect(f.log).toEqual(['import orders.csv,customers.csv demo', 'reconcile']);
    expect(await f.imports[0]?.reqs[0]?.file.text()).toBe(DEMO_FILES[0]?.text);
    expect(f.imports[0]?.reqs.every((r) => r.requestedName === undefined)).toBe(true); // the importer resolves taken names
  });

  it('replaces earlier demo tables first (exact target), never other origins', async () => {
    const f = fake({ entries: [entry('orders', 'demo', 'orders.csv'), entry('customers', 'demo', 'customers.csv'), entry('sales', 'imported', 'sales.csv'), entry('t', 'sql')] });
    await loadDemo(f.datasets).result;
    expect(f.log).toEqual(['remove orders demo', 'remove customers demo', 'import orders.csv,customers.csv demo', 'reconcile']);
  });

  it('refuses, dropping nothing, when a demo name now belongs to a table created by SQL', async () => {
    const f = fake({ entries: [entry('orders', 'demo', 'orders.csv', 'changed')] });
    const r = await loadDemo(f.datasets).result;
    expect(r.terminal.status).toBe('refused');
    expect(f.log).toEqual([]);
  });

  it('stops before importing when an earlier demo table cannot be removed', async () => {
    const f = fake({ entries: [entry('orders', 'demo', 'orders.csv')], removeOutcome: { terminal: { status: 'refused', reason: 'transaction open' }, generation: null } });
    const r = await loadDemo(f.datasets).result;
    expect(r.terminal).toMatchObject({ status: 'error' });
    expect(r.terminal.status === 'error' && r.terminal.message).toContain('transaction open');
    expect(f.log).toEqual(['remove orders demo']);
  });

  it('reports a partial load exactly: which file loaded, which did not and why', async () => {
    const f = fake({ outcomes: [ok('orders', 'orders.csv'), { terminal: { status: 'refused', reason: 'transaction open: commit or roll back first' }, generation: null }] });
    const r = await loadDemo(f.datasets).result;
    expect(r.terminal.status).toBe('error');
    expect(r.value?.tables).toBeUndefined();
    expect(r.value?.files).toEqual([{ file: 'orders.csv', relation: 'orders' }, { file: 'customers.csv', reason: 'transaction open: commit or roll back first' }]);
  });

  it('a cancelled load is reported as cancelled even if the imports committed; cancel reaches the step in progress', async () => {
    let release: (o: Outcome) => void = () => undefined;
    const pending = new Promise<Outcome>((r) => (release = r));
    const f = fake({ outcomes: [pending, ok('customers', 'customers.csv')] });
    const h = loadDemo(f.datasets);
    await tick();
    h.cancel();
    expect(f.cancelled).toEqual(['0', '1']);
    release(ok('orders', 'orders.csv'));
    const r = await h.result;
    expect(r.terminal.status).toBe('cancelled');
    expect(r.value?.tables).toBeUndefined();
    expect(r.value?.files.map((x) => x.relation)).toEqual(['orders', 'customers']);
  });

  it('a committed table that is gone by the time the load finishes is not reported as loaded (Codex M13)', async () => {
    const f = fake({ afterImport: [entry('orders', 'demo', 'orders.csv', 'missing'), entry('customers', 'demo', 'customers.csv')] });
    const r = await loadDemo(f.datasets).result;
    expect(r.terminal.status).toBe('error');
    expect(r.value?.tables).toBeUndefined();
    expect(r.value?.files).toEqual([
      { file: 'orders.csv', reason: 'imported as orders, but the table was dropped or renamed by SQL before the demo finished' },
      { file: 'customers.csv', relation: 'customers' },
    ]);
    for (const [state, why] of [['needs-reimport', 'was lost when the engine restarted'], ['changed', 'was replaced by a table created with SQL']] as const) {
      const g = fake({ afterImport: [entry('orders', 'demo', 'orders.csv'), entry('customers', 'demo', 'customers.csv', state)] });
      const x = await loadDemo(g.datasets).result;
      expect(x.terminal.status === 'error' && x.terminal.message).toContain(`customers.csv: imported as customers, but the table ${why}`);
    }
    const none = fake({ afterImport: [] });
    expect((await loadDemo(none.datasets).result).terminal.status).toBe('error');
  });

  it('a session ended mid-load is described as such, not as an engine restart', async () => {
    const f = fake({ outcomes: [{ terminal: { status: 'stale', reason: 'disposed' }, generation: null }, { terminal: { status: 'stale', reason: 'generation-changed' }, generation: null }] });
    const r = await loadDemo(f.datasets).result;
    expect(r.value?.files).toEqual([
      { file: 'orders.csv', reason: 'the session ended before it finished' },
      { file: 'customers.csv', reason: 'the engine was restarted before it finished' },
    ]);
  });

  it('never rejects', async () => {
    const datasets = { registry: { getSnapshot: () => { throw new Error('boom'); } }, importer: {} } as unknown as Pick<Datasets, 'importer' | 'registry'>;
    const r = await loadDemo(datasets).result;
    expect(r.terminal.status).toBe('error');
  });
});

describe('demo store', () => {
  function setup(result: Promise<OperationResult<DemoLoad>>) {
    const calls: string[] = [];
    let loads = 0;
    let cancelled = 0;
    let sql = 'SELECT my_work';
    const expectations = createExpectationStore([{ kind: 'row-count', min: 1 }]);
    const store = createDemoStore({
      datasets: {} as Pick<Datasets, 'importer' | 'registry'>,
      workspace: { setSql: (s) => { sql = s; calls.push(`sql:${s}`); }, getSnapshot: () => ({ sql }) as never },
      expectations,
      announcer: { announce: (m) => calls.push(`announce:${m}`) },
      load: () => {
        loads++;
        return handle(result, () => cancelled++);
      },
    });
    return { store, calls, expectations, loads: () => loads, cancelled: () => cancelled, type: (t: string) => (sql = t) };
  }
  const loaded: OperationResult<DemoLoad> = { terminal: { status: 'ok' }, value: { files: [], tables: { orders: 'orders', customers: 'customers' } }, generation: 1 as never };

  function tourSetup(result: Promise<OperationResult<DemoLoad>>) {
    const toured: string[] = [];
    const calls: string[] = [];
    let state = { sql: 'SELECT my_work', lastRun: null as { seq: number } | null, lastAnalyze: null };
    const expectations = createExpectationStore();
    const store = createDemoStore({
      datasets: {} as Pick<Datasets, 'importer' | 'registry'>,
      workspace: { setSql: (s) => calls.push(`sql:${s}`), getSnapshot: () => state as never },
      expectations,
      announcer: { announce: (m) => calls.push(m) },
      load: () => handle(result),
      tour: (tables) => toured.push(`${tables.orders}+${tables.customers}`),
    });
    return { store, toured, calls, run: () => (state = { ...state, lastRun: { seq: 1 } }) };
  }

  it('a tour (landing page) hands the example to the tour instead of replacing the editor text (P-141)', async () => {
    const t = tourSetup(Promise.resolve(loaded));
    t.store.load({ tour: true });
    await tick();
    expect(t.toured).toEqual(['orders+customers']);
    expect(t.calls.some((c) => c.startsWith('sql:'))).toBe(false);
    expect(t.store.getSnapshot()).toMatchObject({ status: 'loaded', example: 'applied', tour: true });
    expect(t.calls.at(-1)).toContain('Running and analyzing the example.');
  });

  it('a load from inside the workspace never tours', async () => {
    const t = tourSetup(Promise.resolve(loaded));
    t.store.load();
    await tick();
    expect(t.toured).toEqual([]);
    expect(t.calls).toContain(`sql:${demoQuery()}`);
  });

  it('a Run SQL started during a tour’s load stops the tour from taking over; it waits for the user', async () => {
    let finish: (r: OperationResult<DemoLoad>) => void = () => undefined;
    const t = tourSetup(new Promise((r) => (finish = r)));
    t.store.load({ tour: true });
    t.run();
    finish(loaded);
    await tick();
    expect(t.toured).toEqual([]);
    expect(t.store.getSnapshot()).toMatchObject({ example: 'pending', tour: true });
    t.store.applyExample();
    expect(t.toured).toEqual(['orders+customers']);
  });

  it('a failed or cancelled tour runs nothing and remembers it was a tour, for Load demo again', async () => {
    const t = tourSetup(Promise.resolve({ terminal: { status: 'error', message: 'refused', phase: 'engine' }, value: { files: [] }, generation: null }));
    t.store.load({ tour: true });
    await tick();
    expect(t.toured).toEqual([]);
    expect(t.store.getSnapshot()).toMatchObject({ status: 'failed', tour: true });
  });

  it('applies the example query and expectation only after both tables loaded; ignores a repeated request meanwhile', async () => {
    let finish: (r: OperationResult<DemoLoad>) => void = () => undefined;
    const t = setup(new Promise((r) => (finish = r)));
    expect(t.store.load()).toBe(true);
    expect(t.store.load()).toBe(false);
    expect(t.loads()).toBe(1);
    expect(t.calls.some((c) => c.startsWith('sql:'))).toBe(false);
    expect(t.expectations.values()).toEqual([{ kind: 'row-count', min: 1 }]);
    finish({ terminal: { status: 'ok' }, value: { files: [], tables: { orders: 'orders', customers: 'customers' } }, generation: 1 as never });
    await tick();
    expect(t.store.getSnapshot()).toMatchObject({ status: 'loaded', tables: { orders: 'orders', customers: 'customers' }, example: 'applied' });
    expect(t.calls).toContain(`sql:${demoQuery()}`);
    expect(t.expectations.values()).toEqual([DEMO_EXPECTATION]);
  });

  it('work changed during the load is kept: the example waits for an explicit action (Codex M13)', async () => {
    let finish: (r: OperationResult<DemoLoad>) => void = () => undefined;
    const t = setup(new Promise((r) => (finish = r)));
    t.store.load();
    t.type('SELECT newer_draft'); // typed while loading
    finish({ terminal: { status: 'ok' }, value: { files: [], tables: { orders: 'orders', customers: 'customers' } }, generation: 1 as never });
    await tick();
    expect(t.store.getSnapshot()).toMatchObject({ status: 'loaded', example: 'pending' });
    expect(t.calls.some((c) => c.startsWith('sql:'))).toBe(false);
    expect(t.expectations.values()).toEqual([{ kind: 'row-count', min: 1 }]);
    expect(t.calls.at(-1)).toContain('so they were kept');
    t.store.applyExample();
    expect(t.calls).toContain(`sql:${demoQuery()}`);
    expect(t.expectations.values()).toEqual([DEMO_EXPECTATION]);
    expect(t.store.getSnapshot()).toMatchObject({ example: 'applied' });
  });

  it('an expectation added during the load also keeps the user’s work; Keep mine declines the example', async () => {
    let finish: (r: OperationResult<DemoLoad>) => void = () => undefined;
    const t = setup(new Promise((r) => (finish = r)));
    t.store.load();
    t.expectations.add({ kind: 'row-count', max: 9 });
    finish({ terminal: { status: 'ok' }, value: { files: [], tables: { orders: 'orders', customers: 'customers' } }, generation: 1 as never });
    await tick();
    expect(t.store.getSnapshot()).toMatchObject({ example: 'pending' });
    t.store.dismiss();
    expect(t.store.getSnapshot()).toMatchObject({ example: 'kept' });
    t.store.applyExample(); // still possible later, only by explicit action
    expect(t.store.getSnapshot()).toMatchObject({ example: 'applied' });
  });

  it('a failed load changes neither the query nor the expectations and says what was loaded', async () => {
    const t = setup(Promise.resolve({ terminal: { status: 'error', message: 'customers.csv: refused', phase: 'engine' }, value: { files: [{ file: 'orders.csv', relation: 'orders' }, { file: 'customers.csv', reason: 'refused' }] }, generation: null }));
    t.store.load();
    await tick();
    const s = t.store.getSnapshot();
    expect(s.status).toBe('failed');
    expect(t.calls.some((c) => c.startsWith('sql:'))).toBe(false);
    expect(t.expectations.values()).toEqual([{ kind: 'row-count', min: 1 }]);
    expect(s.status === 'failed' && s.message).toContain('Loaded before it stopped: orders');
    expect(s.status === 'failed' && s.message).toContain('The example query and expectation were not added.');
  });

  it('cancel goes to the load in progress once', async () => {
    let finish: (r: OperationResult<DemoLoad>) => void = () => undefined;
    const t = setup(new Promise((r) => (finish = r)));
    t.store.load();
    t.store.cancel();
    t.store.cancel();
    expect(t.cancelled()).toBe(1);
    expect(t.store.getSnapshot().status).toBe('cancelling');
    finish({ terminal: { status: 'cancelled', by: 'user', stop: 'cooperative' }, value: { files: [] }, generation: null });
    await tick();
    expect(t.store.getSnapshot().status).toBe('cancelled');
  });

  it('failure text', () => {
    expect(demoFailureText('cancelled', [], '')).toBe('Demo loading was cancelled. No demo table was loaded. The example query and expectation were not added.');
  });
});

describe('replacement confirmation (UI_SPECIFICATION §2)', () => {
  const base: DemoImpactInput = { entries: [], sql: '', expectations: [], hasResult: false, hasReport: false, pendingWork: 0 };

  it('an empty workspace loads at once', () => {
    expect(demoImpact(base)).toEqual({ needsConfirmation: false, changes: [], kept: [], replacesUserWork: false });
  });
  it('the user’s SQL, expectations and shown evidence are listed', () => {
    const i = demoImpact({ ...base, sql: 'SELECT 1', expectations: [{ kind: 'row-count', max: 3 }], hasResult: true, hasReport: true });
    expect(i.needsConfirmation).toBe(true);
    expect(i.replacesUserWork).toBe(true);
    expect(i.changes).toEqual([
      'The query in the editor is replaced by the example query.',
      'Your 1 declared expectation is replaced by the example expectation (no left fan-out).',
      'The result and the Verdict report shown now stay visible, marked as earlier work, because the query changes.',
    ]);
  });
  it('datasets are kept and named; a taken demo name is explained', () => {
    const i = demoImpact({ ...base, entries: [entry('orders', 'imported', 'orders.csv'), entry('t', 'sql')] });
    expect(i.changes).toEqual([]);
    expect(i.kept).toEqual([
      'Your datasets are not changed: orders, t.',
      'The name orders is already used, so the demo table gets a numbered name (for example orders_2), and the example query uses it.',
    ]);
    expect(i.replacesUserWork).toBe(false);
  });
  it('reloading the demo over itself mentions only the reload', () => {
    const i = demoImpact({ ...base, entries: [entry('orders', 'demo', 'orders.csv'), entry('customers', 'demo', 'customers.csv')], sql: demoQuery(), expectations: [DEMO_EXPECTATION] });
    expect(i.changes).toEqual(['The demo tables (orders, customers) are loaded again from the bundled files. Changes made to them with SQL are discarded.']);
    expect(i.replacesUserWork).toBe(false);
  });
  it('running work is mentioned', () => {
    expect(demoImpact({ ...base, pendingWork: 2 }).kept).toEqual(['Work already queued or running (2 operations) continues; the demo tables load after it.']);
  });
});

describe('replacement confirmation for the landing page demo (P-141)', () => {
  const base: DemoImpactInput = { entries: [], sql: '', expectations: [], hasResult: false, hasReport: false, pendingWork: 0, tour: true };

  it('needs no confirmation for a query in the editor alone: the example opens in its own worksheet', () => {
    expect(demoImpact({ ...base, sql: 'SELECT 1' })).toEqual({ needsConfirmation: false, changes: [], kept: [], replacesUserWork: false });
  });

  it('says that a shown result and report are replaced, and that worksheets stay', () => {
    const i = demoImpact({ ...base, sql: 'SELECT 1', hasResult: true, hasReport: true });
    expect(i.needsConfirmation).toBe(true);
    expect(i.replacesUserWork).toBe(false);
    expect(i.changes).toEqual(['The result and the Verdict report shown now are replaced when the example is run and analyzed.']);
    expect(i.kept).toContain('Your worksheets are not changed: the example opens in its own worksheet.');
  });

  it('still asks before replacing declared expectations', () => {
    const i = demoImpact({ ...base, expectations: [{ kind: 'row-count', max: 3 }] });
    expect(i.replacesUserWork).toBe(true);
    expect(i.changes[0]).toContain('declared expectation is replaced');
  });
});

describe('registry origin for demo tables', () => {
  it('a tracked demo import is listed with origin demo, after user imports and before SQL tables', () => {
    const catalog = {
      currentDatabase: 'memory', currentSchema: 'main',
      objects: ['orders', 'zz_user', 'aa_sql'].map((name, i) => ({ kind: 'table' as const, database: 'memory', schema: 'main', name, oid: String(i), temporary: false, generated: false })),
      columns: [],
    };
    const t = (relation: string, oid: string, origin?: 'demo') => ({ relation, identity: { database: 'memory', schema: 'main', oid }, source: { fileName: `${relation}.csv`, bytes: 1, format: 'csv' as const }, file: {} as File, generation: 1 as never, rowCount: '1', rowCountEpoch: 0 as never, ...(origin ? { origin } : {}) });
    const out = mergeCatalog({ catalog, tracked: [t('orders', '0', 'demo'), t('zz_user', '1')], generation: 1 as never, epoch: 0 as never });
    expect(out.map((e) => [e.relation, e.origin])).toEqual([['zz_user', 'imported'], ['orders', 'demo'], ['aa_sql', 'sql']]);
    const lost = mergeCatalog({ catalog: null, tracked: [t('orders', '0', 'demo')], generation: null, epoch: 0 as never });
    expect(lost[0]).toMatchObject({ origin: 'demo', state: 'needs-reimport' });
  });
});

describe('expectation store replace', () => {
  it('replaces every declaration, or nothing when a value is invalid', () => {
    const s = createExpectationStore([{ kind: 'row-count', min: 1 }]);
    expect(s.replace([{ kind: 'no-fan-out', join: 0 } as never])).toMatchObject({ ok: false });
    expect(s.values()).toEqual([{ kind: 'row-count', min: 1 }]);
    expect(s.replace([DEMO_EXPECTATION])).toEqual({ ok: true });
    expect(s.values()).toEqual([DEMO_EXPECTATION]);
  });
});

describe('navigation (ARCHITECTURE §6.3)', () => {
  function win(hash = '') {
    const listeners: (() => void)[] = [];
    const location = { hash };
    return {
      location,
      addEventListener: (_: string, l: () => void) => listeners.push(l),
      removeEventListener: () => undefined,
      fire: (h: string) => {
        location.hash = h;
        listeners.forEach((l) => l());
      },
    };
  }
  it('only #/workspace is the workspace; anything else is the landing page', () => {
    expect(viewOfHash('#/workspace')).toBe('workspace');
    for (const h of ['', '#/', '#privacy', '#/workspace?x', '#/Workspace']) expect(viewOfHash(h)).toBe('landing');
  });
  it('go sets only the public view identifier and follows Back/Forward', () => {
    const w = win();
    const nav = createNavigation(w as unknown as Window);
    expect(nav.getSnapshot()).toBe('landing');
    nav.go('workspace');
    expect(w.location.hash).toBe('#/workspace');
    expect(nav.getSnapshot()).toBe('workspace');
    w.fire('#/');
    expect(nav.getSnapshot()).toBe('landing');
  });
});

describe('landing page statements (M13 field 17: verified facts only)', () => {
  const html = renderToStaticMarkup(createElement(Landing, { onTryDemo: () => undefined, onTryRevenue: () => undefined, onOpenWorkspace: () => undefined, demoLoading: false, theme: 'light', onThemeChange: () => undefined }));
  const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  it('has a theme switch that names the theme it switches to', () => {
    expect(html).toContain('aria-label="Switch to dark theme"');
    const dark = renderToStaticMarkup(createElement(Landing, { onTryDemo: () => undefined, onTryRevenue: () => undefined, onOpenWorkspace: () => undefined, demoLoading: false, theme: 'dark', onThemeChange: () => undefined }));
    expect(dark).toContain('aria-label="Switch to light theme"');
  });

  it('shows the revenue example before any engine loads, apart from the join example', () => {
    expect(text).toContain('Try the broken revenue query');
    expect(text).toContain('11,134');
    expect(text).toContain('9,004');
    expect(text).toContain('A second example: split payments');
  });

  it('carries the tagline, the two entry actions and the Supported SQL and Privacy sections', () => {
    expect(text).toContain('Your query passed. Did your data?');
    expect(html).toMatch(/<h1[^>]*>.*Your query passed\..*Did your data\?.*<\/h1>/);
    expect(text).toContain('Try the demo');
    expect(text).toContain('Open workspace');
    expect(html).toContain('id="supported-sql"');
    expect(html).toContain('id="privacy"');
  });

  it('states the chosen licence only, and makes no popularity, capacity, performance or completeness claim (AM-010, P-133)', () => {
    for (const banned of [/Apache/i, /GPL/i, /stars?\b/i, /downloads/i, /\b\d+\s*(GB|MB)\b/i, /fast(er|est)?\b/i, /every (SQL|bug)/i, /guarantee/i, /all browsers/i, /Safari|Chrome|Firefox/i, /testimonial/i]) {
      expect(text).not.toMatch(banned);
    }
    expect(text).toContain('Open source under the MIT licence');
    expect(text).toContain(`Version ${APP_VERSION}`);
    expect(APP_VERSION).toBe((JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version);
  });

  it('the only external link is the source repository, opened in a new tab without referrer', () => {
    const links = [...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*>/g)].map((m) => m[0]);
    const external = links.filter((l) => /href="https?:/.test(l));
    expect(external.length).toBe(2);
    for (const l of external) {
      expect(l).toContain(`href="${SOURCE_URL}"`);
      expect(l).toContain('target="_blank"');
      expect(l).toContain('rel="noopener noreferrer"');
    }
    expect(text).toContain('(opens in a new tab)');
  });

  it('the hero ledger draws exactly the rows of the bundled CSV files', () => {
    const parse = (name: string) => readFileSync(new URL(`../../../src/demo/${name}`, import.meta.url), 'utf8').trim().split('\n').slice(1).map((l) => l.split(',').map((v) => (v === '' ? null : /^\d+$/.test(v) ? Number(v) : v)));
    expect(LANDING_EXAMPLE.orders.map((r) => [...r])).toEqual(parse('orders.csv'));
    expect(LANDING_EXAMPLE.customers.map((r) => [...r])).toEqual(parse('customers.csv'));
  });

  it('the illustrative example matches the generator’s independently computed answers', () => {
    expect(html).toContain('Illustrative data');
    expect(LANDING_EXAMPLE.leftRows).toBe(expected.left.inputRows);
    expect(LANDING_EXAMPLE.outputRows).toBe(expected.output.rows);
    expect(LANDING_EXAMPLE.extraCopies).toBe(expected.left.excessCopies);
    expect(LANDING_EXAMPLE.leftRowsDropped).toBe(expected.left.droppedRows);
    expect(LANDING_EXAMPLE.nullKeyRows).toBe(expected.left.nullKeyRows);
    expect(LANDING_EXAMPLE.matchedPairs).toBe(expected.matchedPairs);
    expect(LANDING_EXAMPLE.rightRowsDropped).toBe(expected.right.droppedRows);
    expect(LANDING_EXAMPLE.rightRows).toBe(9); // UI_SPECIFICATION §5: nine customers rows
    expect(LANDING_EXAMPLE.keys.map((k) => Number(k.key))).toEqual([...expected.witnesses.fanOut.map((w) => w.key), ...expected.witnesses.unmatchedLeft]);
    expect(LANDING_EXAMPLE.rightOnlyKey).toBe(String(expected.witnesses.unmatchedRight[0]));
    // AM-011(b): the NULL key is counted outside the key rows; AM-011(a): the right-side loss is shown.
    expect(LANDING_EXAMPLE.keys.some((k) => (k.key as string) === 'NULL')).toBe(false);
    expect(text).toContain('customer 109');
    // AM-011(d): the example uses the workspace's ON form with aliases.
    expect(LANDING_EXAMPLE.join).toBe('orders AS o INNER JOIN customers AS c ON o.customer_id = c.customer_id');
  });
});

describe('demo panel and dialog (server render)', () => {
  it('the confirmation shows what changes and what stays, with Cancel', () => {
    const impact = demoImpact({ entries: [entry('sales', 'imported', 'sales.csv')], sql: 'SELECT 1', expectations: [], hasResult: false, hasReport: false, pendingWork: 0 });
    // The native dialog's content renders only while open; the server render shows the open markup.
    const html = renderToStaticMarkup(createElement(DemoDialog, { impact, onCancel: () => undefined, onConfirm: () => undefined, returnFocus: { current: null } }));
    expect(html).toContain('Load the demo?');
    expect(html).toContain('The query in the editor is replaced by the example query.');
    expect(html).toContain('Your datasets are not changed: sales.');
    expect(html).toContain('Replace and load demo');
    expect(html).toContain('>Cancel<');
  });
  it('loaded state lists the explicit next steps; nothing runs by itself', () => {
    const html = renderToStaticMarkup(createElement(DemoPanel, { state: { status: 'loaded', seq: 1, tables: { orders: 'orders', customers: 'customers' }, example: 'applied' }, present: true }));
    expect(html).toContain('Demo loaded');
    expect(html).toContain('Run SQL to see the joined rows.');
    expect(html).toContain('Analyze to measure');
    expect(renderToStaticMarkup(createElement(DemoPanel, { state: { status: 'loaded', seq: 1, tables: { orders: 'orders', customers: 'customers' }, example: 'applied' }, present: false }))).toBe('');
  });
});
