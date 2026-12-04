import { useMemo, useSyncExternalStore, type ReactNode } from 'react';
import type { EngineRuntime } from '../../app/bootstrap';
import type { Studio } from '../../app/studio';
import type { WorkspaceStore } from '../../stores/workspaceStore';
import { analyzeTarget, type StudioViews } from '../workspace/Workspace';
import { QueryFlow } from '../verdict/QueryFlow';
import { nodeDetail } from '../verdict/flowModel';
import { ChartView } from '../results/ChartView';
import { ProfilerView } from '../profiler/ProfilerView';
import { ProfiledColumnDetail } from '../profiler/ColumnDetail';
import { exportFileName, profileToJson, profileToMarkdown } from '../profiler/model';
import { QualityView } from '../quality/QualityView';
import { downloadText } from '../export/download';
import { ExportMenu } from './ExportMenu';
import '../../styles/flow.css';
import '../../styles/chart.css';
import '../../styles/profiler.css';
import '../../styles/quality.css';

export interface StudioViewParts {
  readonly views: StudioViews;
  /** What the inspector shows for the current selection, if anything. */
  readonly inspectorDetail: { readonly title: string; readonly body: ReactNode } | null;
  readonly rulesSummary: string;
}

const noStore = { subscribe: () => () => undefined, getSnapshot: () => null };

/** Wires the Studio's modules (Query Flow, Chart, Profiler, Data quality rules, Export) into the shell. */
export function useStudioViews(runtime: EngineRuntime, workspace: WorkspaceStore, studio: Studio): StudioViewParts {
  const reportView = useSyncExternalStore(runtime.reports.subscribe, runtime.reports.getSnapshot);
  const query = useSyncExternalStore(runtime.queries.subscribe, runtime.queries.getSnapshot);
  const entries = useSyncExternalStore(runtime.datasets.registry.subscribe, runtime.datasets.registry.getSnapshot);
  const ui = useSyncExternalStore(studio.ui.subscribe, studio.ui.getSnapshot);
  const quality = useSyncExternalStore(studio.quality?.subscribe ?? noStore.subscribe, studio.quality?.getSnapshot ?? noStore.getSnapshot);
  const selectedNode = ui.selection?.kind === 'node' ? ui.selection.id : null;
  const selectedColumn = ui.selection?.kind === 'column' ? ui.selection : null;
  const { announce } = runtime.announcer;

  const openSql = (sql: string, name: string) => {
    studio.ui.setActivity('explorer');
    studio.worksheets.create(name, sql);
    announce(`Opened the SQL in ${studio.worksheets.active().name}.sql. Run SQL when you are ready.`);
  };

  const views = useMemo<StudioViews>(() => ({
    chart: (state) => <ChartView result={state.status === 'done' ? (state.run.result ?? null) : null} />,
    flow: () => (
      <div className="output-view output-fill">
        <QueryFlow
          view={reportView}
          selected={selectedNode}
          onSelect={(id) => studio.ui.select(id ? { kind: 'node', id } : null)}
          onAnalyze={() => {
            // The same target as the toolbar's Analyze: the statement at the cursor, or the selection.
            analyzeTarget(runtime, workspace);
            workspace.setOutput('flow'); // Analyze opens the Verdict; stay on the flow
          }}
        />
      </div>
    ),
    profiler: () =>
      studio.profiler ? (
        <div className="panel st-center">
          <ProfilerView
            store={studio.profiler}
            entries={entries}
            // A dataset is preselected (choosing one starts no work; only Profile does).
            dataset={ui.profilerDataset ?? entries.find((e) => e.state === 'ready' && e.kind === 'table')?.relation ?? null}
            onDataset={(r) => {
              studio.ui.setProfilerDataset(r);
              if (selectedColumn) studio.ui.select(null);
            }}
            selectedColumn={selectedColumn?.column ?? null}
            onColumn={(c) => {
              const ds = ui.profilerDataset ?? entries.find((e) => e.state === 'ready' && e.kind === 'table')?.relation ?? null;
              studio.ui.select(c && ds ? { kind: 'column', dataset: ds, column: c } : null);
            }}
            onExport={(f, p) => {
              downloadText(exportFileName(p, f === 'json' ? 'json' : 'md'), f === 'json' ? profileToJson(p) : profileToMarkdown(p), f === 'json' ? 'application/json;charset=utf-8' : 'text/markdown;charset=utf-8');
              announce(`Downloaded the profile of ${p.relation} as ${f === 'json' ? 'JSON' : 'Markdown'}.`);
            }}
          />
        </div>
      ) : null,
    rules: () =>
      studio.quality ? (
        <div className="panel st-center">
          <QualityView
            store={studio.quality}
            datasets={entries}
            onExport={(json) => {
              downloadText('queryverdict-data-quality-rules.json', json, 'application/json;charset=utf-8');
              announce('Downloaded the data quality rules and results as JSON.');
            }}
            onOpenSql={(sql) => openSql(sql, 'rule_check')}
            announce={announce}
          />
        </div>
      ) : null,
    outputActions: () => <ExportMenu query={query.state} report={reportView} announce={announce} />,
    // openSql is recreated each render but only reads stores.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [reportView, query.state, entries, ui.profilerDataset, selectedNode, selectedColumn, studio, workspace, runtime, announce]);

  let inspectorDetail: StudioViewParts['inspectorDetail'] = null;
  const node = selectedNode ? nodeDetail(reportView, selectedNode) : null;
  if (node) {
    inspectorDetail = {
      title: 'Query Flow node',
      body: (
        <div className="st-node-detail">
          {node.historical ? <p className="st-hist-note">{node.historical}</p> : null}
          <h3 className="st-insp-sub">{node.heading}</h3>
          <dl>
            {node.rows.map((r) => (
              <div key={r.label} className="st-insp-kv">
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
          {node.findings.length ? (
            <>
              <h3 className="st-section-label">Related findings</h3>
              <ul className="st-insp-findings">
                {node.findings.map((f, i) => (
                  <li key={`${f.title}-${i}`}>
                    <strong>{f.label} · {f.title}</strong>
                    <p>{f.message}</p>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <p className="st-insp-note">A node in QueryVerdict’s logical model of the join, built from validated evidence. DuckDB’s physical plan may reorder or fuse these steps.</p>
        </div>
      ),
    };
  } else if (selectedColumn && studio.profiler) {
    inspectorDetail = {
      title: 'Column profile',
      body: <ProfiledColumnDetail store={studio.profiler} entries={entries} dataset={selectedColumn.dataset} column={selectedColumn.column} onClose={() => studio.ui.select(null)} />,
    };
  }

  const rulesSummary = (() => {
    if (!quality || !quality.rules.length) return 'No data quality rules yet.';
    const results = quality.rules.map((r) => quality.results[r.id]).filter(Boolean);
    const count = (s: string) => results.filter((r) => r?.status === s).length;
    const parts = [`${quality.rules.length} rule${quality.rules.length === 1 ? '' : 's'}`];
    if (count('satisfied')) parts.push(`${count('satisfied')} satisfied`);
    if (count('violated')) parts.push(`${count('violated')} violated`);
    const unchecked = quality.rules.length - count('satisfied') - count('violated');
    if (unchecked) parts.push(`${unchecked} not checked`);
    return `${parts.join(' · ')} (results can be outdated after data changes; see Rules).`;
  })();

  return { views, inspectorDetail, rulesSummary };
}
