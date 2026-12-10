// Where Analyze lands (P-141): the Checks tab is brought forward only for an unsupported Verdict
// whose checks measured the query, and only while the user is still waiting on that Verdict.
import { describe, expect, it } from 'vitest';
import { createChecksHandoff, measuredQuery } from '../../../src/app/checksHandoff';
import type { ChecksReport, FlowStep } from '../../../src/core/insight/types';
import { createStore } from '../../../src/stores/createStore';
import type { ChecksState } from '../../../src/stores/checksStore';
import { createWorkspaceStore } from '../../../src/stores/workspaceStore';

const SQL = 'SELECT region, count(*) FROM t GROUP BY region';
const step = (kind: FlowStep['kind']): FlowStep => ({ id: kind, scope: 'Main query', kind, label: kind, detail: '', rowsIn: null, rowsOut: '5', samples: [] });
const checksReport = (over: Partial<ChecksReport> = {}): ChecksReport => ({
  id: 'c1', sqlText: SQL, status: 'checked', steps: [step('source'), step('group'), step('result')], findings: [], checked: [], notChecked: [], resultRows: '5', stamp: { generation: null, epoch: 0 as never }, statements: 3, ...over,
});

function setup() {
  const workspace = createWorkspaceStore({ sql: SQL });
  const checks = createStore<ChecksState>({ run: { status: 'idle' }, trace: { status: 'closed' }, engine: { generation: null, epoch: 0 as never } });
  const said: string[] = [];
  const handoff = createChecksHandoff({ workspace, checks, announce: (m) => said.push(m) });
  const set = (run: ChecksState['run']) => checks.set({ ...checks.getSnapshot(), run });
  /** Analyze settles unsupported, then its checks run (as connectStudio does it). */
  const analyze = () => {
    workspace.request('analyze', SQL);
    handoff.expect(SQL, 'Verdict measured nothing.');
    set({ status: 'running', sql: SQL });
  };
  const finish = (report = checksReport()) => set({ status: 'done', report });
  return { workspace, handoff, said, set, analyze, finish };
}

describe('measuredQuery', () => {
  it('is true once the checks counted more than the result’s size', () => {
    expect(measuredQuery(checksReport())).toBe(true);
    expect(measuredQuery(checksReport({ status: 'partial', steps: [step('source'), step('result')] }))).toBe(true);
    expect(measuredQuery(checksReport({ steps: [step('result')] }))).toBe(false); // SELECT 42
    expect(measuredQuery(checksReport({ status: 'unsupported', steps: [] }))).toBe(false);
  });
});

describe('checks handoff', () => {
  it('opens Checks and says so, keeping the Verdict’s own answer in the announcement', () => {
    const t = setup();
    t.analyze();
    expect(t.workspace.getSnapshot().output).toBe('verdict');
    t.finish();
    expect(t.workspace.getSnapshot().output).toBe('checks');
    expect(t.said).toEqual(['Verdict: Verdict measured nothing. Query checks counted the rows of the whole query: see the Checks tab.']);
  });

  it.each([
    ['the checks could not read the query', checksReport({ status: 'unsupported', steps: [] })],
    ['the checks only counted the result', checksReport({ steps: [step('result')] })],
  ])('stays on Verdict when %s', (_, report) => {
    const t = setup();
    t.analyze();
    t.finish(report);
    expect(t.workspace.getSnapshot().output).toBe('verdict');
    expect(t.said).toEqual([]);
  });

  it('stays on Verdict when the checks fail', () => {
    const t = setup();
    t.analyze();
    t.set({ status: 'failed', sql: SQL, message: 'Cancelled.' });
    t.finish();
    expect(t.workspace.getSnapshot().output).toBe('verdict');
  });

  it.each([
    ['another tab was chosen', (t: ReturnType<typeof setup>) => t.workspace.setOutput('results'), 'results'],
    ['another tab was chosen and Verdict again', (t: ReturnType<typeof setup>) => { t.workspace.setOutput('results'); t.workspace.setOutput('verdict'); }, 'verdict'],
    ['the user is using the Verdict', (t: ReturnType<typeof setup>) => t.handoff.hold(), 'verdict'],
    ['the SQL was edited', (t: ReturnType<typeof setup>) => t.workspace.setSql(`${SQL} LIMIT 1`), 'verdict'],
    ['the full Verdict view was opened', (t: ReturnType<typeof setup>) => t.workspace.setVerdictDetail(true), 'verdict'],
    ['Run SQL was started', (t: ReturnType<typeof setup>) => t.workspace.request('run', SQL), 'results'],
  ])('leaves the view alone once %s', (_, act, output) => {
    const t = setup();
    t.analyze();
    act(t);
    t.finish();
    expect(t.workspace.getSnapshot().output).toBe(output);
    expect(t.said).toEqual([]);
  });

  it('does nothing for an analysis the workspace did not ask for, or for checks of other SQL', () => {
    const t = setup();
    t.handoff.expect(SQL, 'x');
    t.finish();
    expect(t.workspace.getSnapshot().output).toBe('results');
    t.analyze();
    t.finish(checksReport({ sqlText: 'SELECT other' }));
    expect(t.workspace.getSnapshot().output).toBe('verdict');
  });
});
