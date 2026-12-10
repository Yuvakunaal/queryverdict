// The landing page's demo (P-141): once the demo tables are loaded, the example opens in a
// worksheet of its own and is run and analysed, so the first screen shows the measured evidence.
// The user's worksheets are not changed. Loading the demo from inside the workspace does not use
// this: there, nothing runs until the user chooses Run SQL or Analyze.
import type { EngineRuntime } from './bootstrap';
import type { Studio } from './studio';
import { splitStatements } from '../core/query/sqlText';
import { DEMO_EXPECTATION, demoQuery, type DemoTables } from '../demo/demo';
import type { WorkspaceStore } from '../stores/workspaceStore';

export const DEMO_WORKSHEET_NAME = 'demo';

export function openDemoTour(runtime: Pick<EngineRuntime, 'queries' | 'analyses' | 'expectations'>, workspace: WorkspaceStore, studio: Pick<Studio, 'worksheets' | 'ui'>, tables: DemoTables): void {
  const sql = demoQuery(tables);
  const { worksheets, ui } = studio;
  // The worksheet that already holds the example, or a new one.
  const existing = worksheets.getSnapshot().worksheets.find((w) => w.sql === sql);
  if (existing) worksheets.activate(existing.id);
  else worksheets.create(DEMO_WORKSHEET_NAME, sql);
  workspace.setSql(sql);
  workspace.setSelection(null);
  runtime.expectations.replace([DEMO_EXPECTATION]);
  const { activity } = ui.getSnapshot();
  if (activity === 'profiler' || activity === 'rules') ui.setActivity('explorer');
  workspace.setVerdictDetail(false);

  const statements = splitStatements(sql).map((s) => s.text);
  workspace.request('run', sql);
  runtime.queries.run(statements, sql);
  const analyzed = statements[0] ?? sql;
  workspace.request('analyze', analyzed);
  runtime.analyses.analyze(analyzed, runtime.expectations.values());
}
