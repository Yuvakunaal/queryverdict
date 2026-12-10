// Where Analyze lands (P-141). When Verdict cannot measure a query's join but Query checks, which
// run right after it, do measure the query, the output moves to the Checks tab, where the numbers
// are. It moves only while the user is still waiting on the Verdict of that same Analyze: choosing
// a tab, using the Verdict, editing the SQL or starting something else leaves the view alone.
// Nothing here runs SQL.
import type { ChecksReport } from '../core/insight/types';
import type { ChecksStore } from '../stores/checksStore';
import type { WorkspaceStore, WorkspaceState } from '../stores/workspaceStore';

export interface ChecksHandoff {
  /** An Analyze of `sql` settled as unsupported (with that headline); its Query checks start next. */
  expect(sql: string, headline: string): void;
  /** The user is using the output: keep it where it is. */
  hold(): void;
  dispose(): void;
}

/** Whether the checks counted more than the size of the result: a table, a join, a filter, a total. */
export const measuredQuery = (report: Pick<ChecksReport, 'status' | 'steps'>): boolean => report.status !== 'unsupported' && report.steps.some((s) => s.kind !== 'result');

export interface HandoffDeps {
  readonly workspace: Pick<WorkspaceStore, 'getSnapshot' | 'subscribe' | 'setOutput'>;
  readonly checks: Pick<ChecksStore, 'getSnapshot' | 'subscribe'>;
  announce(message: string): void;
}

export function createChecksHandoff({ workspace, checks, announce }: HandoffDeps): ChecksHandoff {
  let pending: { sql: string; headline: string; at: WorkspaceState } | null = null;
  const offWorkspace = workspace.subscribe(() => {
    if (!pending) return;
    const now = workspace.getSnapshot();
    const { at } = pending;
    if (now.output !== 'verdict' || now.verdictDetail || now.sql !== at.sql || now.lastRun !== at.lastRun || now.lastAnalyze !== at.lastAnalyze) pending = null;
  });
  const offChecks = checks.subscribe(() => {
    if (!pending) return;
    const { run } = checks.getSnapshot();
    if (run.status === 'failed' && run.sql === pending.sql) {
      pending = null;
      return;
    }
    if (run.status !== 'done' || run.report.sqlText !== pending.sql) return;
    const { headline } = pending;
    pending = null;
    if (!measuredQuery(run.report)) return;
    workspace.setOutput('checks');
    announce(`Verdict: ${headline} Query checks counted the rows of the whole query: see the Checks tab.`);
  });
  return {
    expect(sql, headline) {
      const at = workspace.getSnapshot();
      pending = at.output === 'verdict' && !at.verdictDetail && at.lastAnalyze?.sql === sql ? { sql, headline, at } : null;
    },
    hold() {
      pending = null;
    },
    dispose() {
      offWorkspace();
      offChecks();
    },
  };
}
