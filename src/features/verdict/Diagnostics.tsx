import { useState } from 'react';
import { AlertOctagon, AlertTriangle, Ban, CheckCircle2, CircleDashed, Info, ShieldAlert } from 'lucide-react';
import type { FindingCategory, VerdictReport } from '../../core/verdict/types';
import type { Answer } from './answer';
import { findingViews, type FindingView } from './model';
import { StatusMark } from './VerdictStates';

/** Finding groups for the filter chips (P-130), in severity order. */
export const FINDING_GROUPS: readonly { readonly id: string; readonly label: string; readonly categories: readonly FindingCategory[] }[] = [
  { id: 'violations', label: 'Expectation violations', categories: ['expectation-violation'] },
  { id: 'suspicious', label: 'Suspicious patterns', categories: ['suspicious'] },
  { id: 'observations', label: 'Observations', categories: ['observed'] },
  { id: 'unchecked', label: 'Unchecked', categories: ['expectation-unchecked'] },
  { id: 'failures', label: 'Failures', categories: ['query-failure', 'diagnostic-failure'] },
  { id: 'notes', label: 'Coverage notes', categories: ['unsupported', 'inconclusive'] },
];

/** Notes about what was not analysed. They explain coverage and are never counted as findings (P-141). */
export const isCoverageNote = (category: FindingCategory) => category === 'unsupported' || category === 'inconclusive';

/** The line under the Analysis status: how many findings, or that nothing was checked. */
export function findingsLine(report: VerdictReport): string {
  if (report.status === 'unsupported') return 'Unsupported by Verdict, so nothing was checked.';
  const n = findingViews(report, true).filter((f) => f.category === 'observed' || f.category === 'suspicious' || f.category === 'expectation-violation').length;
  return n ? `${n} ${n === 1 ? 'finding' : 'findings'} from deterministic checks` : 'No findings: nothing was measured.';
}

/**
 * The top of the Verdict (P-130, in the style of a diagnostics panel): what Run SQL did, beside
 * what Analyze found. Executing successfully is never presented as the answer to correctness.
 */
export function VerdictSummary({ execution, answer, report }: { execution: { readonly state: string; readonly detail?: string }; answer: Answer | null; report: VerdictReport | null }) {
  const Icon = !answer ? CircleDashed : answer.tone === 'violation' ? AlertOctagon : answer.tone === 'warning' ? AlertTriangle : answer.tone === 'success' ? CheckCircle2 : answer.tone === 'neutral' && report && (report.status === 'unsupported' || report.status === 'inconclusive') ? Ban : Info;
  return (
    <div className="vd-summary" role="group" aria-label="Execution and analysis">
      <div className="vd-summary-cell">
        <p className="vd-summary-label">Execution</p>
        <p className="vd-summary-value">{execution.state}</p>
        <p className="vd-summary-note">{execution.detail ?? 'Success means DuckDB accepted the SQL, not that the result is right.'}</p>
      </div>
      <div className="vd-summary-cell" data-tone={answer?.tone}>
        <p className="vd-summary-label">Analysis</p>
        <p className="vd-summary-value">
          <Icon size={16} aria-hidden="true" />
          {answer ? answerLabel(answer, report) : 'Not analyzed'}
        </p>
        <p className="vd-summary-note">
          {report ? findingsLine(report) : 'Analyze measures the join with scoped probes; nothing runs until you choose Analyze.'}
        </p>
      </div>
    </div>
  );
}

function answerLabel(answer: Answer, report: VerdictReport | null): string {
  if (!report) return 'Not analyzed';
  switch (report.status) {
    case 'unsupported': return 'No join measured';
    case 'inconclusive': return 'Inconclusive';
    case 'query-failed': return 'Query failed';
    case 'diagnostic-failed': return 'Diagnostic failed';
    case 'cancelled': return 'Cancelled';
    case 'budget-exhausted': return 'Stopped at a limit';
    case 'stale': return 'Out of date';
    case 'partially-analyzed': return 'Limited evidence';
    default:
      return answer.tone === 'violation' ? 'Expectation violated' : answer.tone === 'warning' ? 'Suspicious pattern' : answer.tone === 'success' ? 'No issues found in these checks' : 'Measured';
  }
}

function Card({ f }: { f: FindingView }) {
  return (
    <li className="vd-finding" data-tone={f.tone} data-category={f.category}>
      <p className="vd-finding-head">
        <StatusMark tone={f.tone} />
        <span className="vd-finding-label">{f.label}</span>
        <span className="vd-finding-title">{f.title}</span>
      </p>
      <p className="vd-finding-text">{f.message}</p>
      <p className="vd-finding-meta">
        <span>Side: {f.side}</span>
        <span>Stage: {f.stage}</span>
        <span>Evidence: {f.confidence}</span>
      </p>
      {f.evidence.length ? (
        <dl className="vd-finding-evidence">
          {f.evidence.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

/**
 * Every finding of the report with category filter chips and counts (P-130). The chips are a
 * toggle group (aria-pressed); "All" shows everything. Labels and tones are the core's.
 */
export function FindingsBrowser({ report, current }: { report: VerdictReport; current: boolean }) {
  const views = findingViews(report, current);
  const findings = views.filter((f) => !isCoverageNote(f.category));
  const notes = views.filter((f) => isCoverageNote(f.category));
  const [group, setGroup] = useState<string>('all');
  const groups = FINDING_GROUPS.map((g) => ({ ...g, items: views.filter((f) => g.categories.includes(f.category)) }));
  const shown = group === 'all' ? findings : (groups.find((g) => g.id === group)?.items ?? []);
  return (
    <section className="vd-section vd-browser" aria-label="All findings">
      <div className="vd-chips" role="group" aria-label="Filter findings">
        <button type="button" className="vd-chip" aria-pressed={group === 'all'} onClick={() => setGroup('all')}>
          All <span className="vd-chip-n">{findings.length}</span>
        </button>
        {groups.map((g) => (
          <button key={g.id} type="button" className="vd-chip" aria-pressed={group === g.id} onClick={() => setGroup(g.id)} data-group={g.id}>
            {g.id === 'violations' ? <ShieldAlert size={13} aria-hidden="true" /> : null}
            {g.label} <span className="vd-chip-n">{g.items.length}</span>
          </button>
        ))}
      </div>
      {shown.length ? (
        <ul className="vd-findings">
          {shown.map((f) => (
            <Card key={f.key} f={f} />
          ))}
        </ul>
      ) : (
        <p className="empty-note">{group === 'all' ? 'No findings.' : 'No findings in this group.'}</p>
      )}
      {group === 'all' && notes.length ? (
        <>
          <h3 className="vd-subhead">Coverage notes (not findings)</h3>
          <ul className="vd-findings">
            {notes.map((f) => (
              <Card key={f.key} f={f} />
            ))}
          </ul>
        </>
      ) : null}
      {!current ? <p className="vd-foot">These findings belong to a historical report and are not current.</p> : null}
    </section>
  );
}
