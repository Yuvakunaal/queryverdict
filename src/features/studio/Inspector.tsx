import type { ReactNode } from 'react';
import { PanelRightClose, X } from 'lucide-react';
import type { ReleaseProfile } from '../../core/profile/profile';
import type { EngineSnapshot } from '../../stores/engineStore';
import { statusText } from '../../stores/engineStore';
import type { QueryState } from '../../stores/queryStore';
import type { ReportView } from '../../stores/reportStore';
import { answerFor } from '../verdict/answer';
import { elapsedText } from '../results/ResultsPanel';
import { formatBytes } from '../explorer/model';
import { Button } from '../../ui/Button';

export interface InspectorProps {
  /** A selected item's details (a profiled column, a Query Flow node), shown instead of the overview. */
  readonly detail?: { readonly title: string; readonly body: ReactNode } | null;
  onClearDetail(): void;
  onClose(): void;
  readonly query: QueryState;
  readonly report: ReportView;
  readonly engine: EngineSnapshot;
  readonly profile: ReleaseProfile;
  readonly datasets: number;
  readonly importedBytes: number;
  readonly declaredExpectations: number;
  /** One-line summary of the data quality rules (from the rules module). */
  readonly rulesSummary: string;
  readonly busy: boolean;
  onCancel(): void;
  onOperationDetails(el: HTMLElement): void;
  onOpenRules(): void;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="st-insp-section">
      <h3 className="st-section-label">{title}</h3>
      {children}
    </div>
  );
}

function KV({ k, v }: { k: string; v: string }) {
  return (
    <div className="st-insp-kv">
      <dt>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

/**
 * The Studio's right-hand inspector (P-126): details of the selected item, or an overview of the
 * latest query, the Verdict, rules and resources. Only measured or configured values are shown;
 * memory and CPU are not reported by the engine and are labelled as such.
 */
export function Inspector(p: InspectorProps) {
  const head = (title: string, back: boolean) => (
    <div className="st-insp-head">
      <h2 className="st-insp-title">{title}</h2>
      {back ? (
        <button type="button" className="st-icon-btn" aria-label="Back to overview" title="Back to overview" onClick={p.onClearDetail}>
          <X size={14} aria-hidden="true" />
        </button>
      ) : null}
      <button type="button" className="st-icon-btn" aria-label="Hide inspector" title="Hide inspector (Ctrl Alt I)" onClick={p.onClose}>
        <PanelRightClose size={15} aria-hidden="true" />
      </button>
    </div>
  );
  if (p.detail) {
    return (
      <aside className="st-inspector" aria-label="Inspector">
        {head(p.detail.title, true)}
        <div className="st-insp-body">{p.detail.body}</div>
      </aside>
    );
  }
  const q = p.query;
  const state =
    q.status === 'idle' ? 'Nothing run yet'
    : q.status === 'done' ? (q.run.statement === 'select' ? 'SQL executed' : 'Statement executed')
    : q.status === 'error' ? 'Error'
    : q.status[0]?.toUpperCase() + q.status.slice(1);
  const rows = q.status === 'done' ? (q.run.result ? `${q.run.result.rows.length.toLocaleString('en-US')} shown` : q.run.affectedRows !== undefined ? `${q.run.affectedRows} affected` : 'no result set') : '–';
  const complete = q.status === 'done' && q.run.result ? (Object.values(q.run.result.truncation).some(Boolean) ? 'Partial (limits applied)' : 'Complete') : '–';
  const verdict = p.report.report ? answerFor(p.report.report, p.report.current, p.report.historicalReason).headline : 'Not analyzed';
  return (
    <aside className="st-inspector" aria-label="Inspector">
      {head('Inspector', false)}
      <div className="st-insp-body">
        <Section title="Query">
          <dl>
            <KV k="State" v={state} />
            <KV k="Elapsed" v={q.status === 'done' || q.status === 'error' ? elapsedText(q.elapsedMs) : '–'} />
            <KV k="Rows" v={rows} />
            <KV k="Result" v={complete} />
          </dl>
        </Section>
        <Section title="Verdict">
          <p className="st-insp-text">{verdict}</p>
          <dl>
            <KV k="Join expectations" v={`${p.declaredExpectations} declared`} />
          </dl>
        </Section>
        <Section title="Data quality rules">
          <p className="st-insp-text">{p.rulesSummary}</p>
          <Button className="btn-small" onClick={p.onOpenRules}>Manage rules</Button>
        </Section>
        <Section title="Resources">
          <dl>
            <KV k="Engine" v={statusText(p.engine)} />
            <KV k="Datasets" v={String(p.datasets)} />
            <KV k="Imported files" v={`${formatBytes(p.importedBytes)} of ${formatBytes(p.profile.imports.maxCombinedBytes)} limit`} />
            <KV k="Result limit" v={`${p.profile.results.maxRows.toLocaleString('en-US')} rows`} />
            <KV k="Memory, CPU" v="Not reported" />
          </dl>
          <p className="st-insp-note">Values are measured or configured. The engine does not report memory or CPU, so none are estimated.</p>
          <div className="st-insp-actions">
            <Button className="btn-small" onClick={p.onCancel} disabled={!p.busy}>Cancel operation</Button>
            <Button className="btn-small" onClick={(e) => p.onOperationDetails(e.currentTarget)}>Operation details</Button>
          </div>
        </Section>
      </div>
    </aside>
  );
}
