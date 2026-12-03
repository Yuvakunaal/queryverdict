import type { ReleaseProfile } from '../../core/profile/profile';
import type { EngineSnapshot } from '../../stores/engineStore';
import type { QueryState } from '../../stores/queryStore';
import type { ReportView } from '../../stores/reportStore';
import { answerFor } from '../verdict/answer';
import { bytesText, elapsedText, truncationNotes } from '../results/ResultsPanel';
import { useSettings } from '../settings/context';
import { effectiveResultRows } from '../../stores/settingsStore';

const n = (v: number) => v.toLocaleString('en-US');

/**
 * Execution Details tab (P-126): what is known about the latest Run SQL, measured or configured
 * only. Memory and CPU are not reported by the engine, so none are shown (UI_SPECIFICATION §6).
 */
export function ExecutionDetails({ state, engine, report, profile }: { state: QueryState; engine: EngineSnapshot; report: ReportView; profile: ReleaseProfile }) {
  // The row limit Run SQL uses now (Settings → Results, never more than the profile's).
  const rowLimit = effectiveResultRows(useSettings().resultRows, profile.results.maxRows);
  if (state.status === 'idle') return <p className="st-empty">No query has run in this session. Run SQL to see its execution details here.</p>;
  const rows: [string, string][] = [
    ['State', state.status === 'done' ? (state.run.statement === 'select' ? 'SQL executed' : 'Statement executed') : state.status === 'error' ? `Error (${state.phase})` : state.status[0]?.toUpperCase() + state.status.slice(1)],
    ['Dialect', `DuckDB SQL · DuckDB ${engine.info?.duckdb ?? 'version not reported yet'} in this tab (WebAssembly)`],
  ];
  if (state.status === 'done' || state.status === 'error') rows.push(['Elapsed (page clock)', elapsedText(state.elapsedMs)]);
  if (state.status === 'done') {
    const r = state.run;
    rows.push(['Statements run', String(r.statements ?? 1)]);
    if (r.result) {
      rows.push(['Rows shown', n(r.result.rows.length)]);
      const notes = truncationNotes(r.result, r.ordered);
      rows.push(['Completeness', notes.length ? notes.join(' ') : 'Complete: every row of the result is shown']);
      rows.push(['Columns', r.result.columns.map((c) => `${c.name} ${c.type}`).join(', ') || 'none']);
      rows.push(['Row order', r.ordered ? 'Defined by ORDER BY' : 'Display order (no ORDER BY)']);
    } else {
      rows.push(['Result', r.affectedRows !== undefined ? `${r.affectedRows} rows affected` : 'No result set']);
    }
    rows.push(['Data changed', r.dataChanged ? 'Yes: results and reports from before are marked historical' : 'No']);
    if (state.historical) rows.push(['Currency', `Historical: ${state.historical}`]);
  }
  if (state.status === 'error') rows.push(['Message', state.message]);
  if (state.status === 'refused' || state.status === 'cancelled' || state.status === 'stale') rows.push(['Message', state.message]);
  const rep = report.report;
  rows.push(['Verdict', rep ? answerFor(rep, report.current, report.historicalReason).headline : 'Not analyzed. Use Analyze for join evidence.']);
  rows.push(['Result limits', `${n(rowLimit)} rows · ${n(profile.results.maxColumns)} columns · ${n(profile.results.maxCellChars)} characters per cell · ${bytesText(profile.results.maxArrowBytes)} of result data`]);
  rows.push(['Physical plan', 'Not shown. Run EXPLAIN in a worksheet to see DuckDB’s plan.']);
  rows.push(['Memory and CPU', 'Not reported by the engine, so none are shown.']);
  const sql = 'sql' in state ? state.sql : '';
  return (
    <div className="st-details">
      <dl className="st-kv">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {sql ? (
        <>
          <h3 className="st-section-label">Executed SQL</h3>
          <pre className="st-code mono">{sql}</pre>
        </>
      ) : null}
    </div>
  );
}
