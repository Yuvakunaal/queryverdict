import { CircleAlert, Info, ListChecks, Square } from 'lucide-react';
import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { CHECKS_DISCLAIMER, type CheckFinding, type ChecksReport } from '../../core/insight/types';
import type { ChecksStore } from '../../stores/checksStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { TabList } from '../../ui/Tabs';
import { DataTable } from './DataTable';
import { Journey } from './Journey';
import { headline, historicalReason, plural } from './model';
import { RowFlow } from './RowFlow';

type Section = 'findings' | 'flow' | 'coverage';

function FindingCard({ f, historical, onStep }: { f: CheckFinding; historical: boolean; onStep(id: string): void }) {
  const suspicious = f.category === 'suspicious';
  return (
    <li className="ck-finding" data-category={historical ? 'historical' : f.category}>
      <span className="ck-finding-icon" aria-hidden="true">{suspicious ? <CircleAlert size={18} /> : <Info size={18} />}</span>
      <div className="ck-finding-body">
        <p className="ck-finding-head">
          <Badge tone={historical ? 'neutral' : suspicious ? 'warning' : 'info'}>{suspicious ? 'Suspicious pattern' : 'Observation'}</Badge>
          <strong>{f.title}</strong>
        </p>
        <p>{f.detail}</p>
        {f.evidence && f.evidence.rows.length ? (
          <figure className="ck-evidence">
            {f.evidence.note ? <figcaption>{f.evidence.note}</figcaption> : null}
            <DataTable caption={`Evidence: ${f.title}`} columns={f.evidence.columns} rows={f.evidence.rows.slice(0, 8)} />
          </figure>
        ) : null}
        {f.suggestion ? <p className="ck-suggest"><span>Try</span> {f.suggestion}</p> : null}
        {f.step ? <button type="button" className="ck-link" onClick={() => onStep(f.step as string)}>Show this step in row flow</button> : null}
      </div>
    </li>
  );
}

function Report({ report, historical }: { report: ChecksReport; historical: string | null }) {
  const id = useId();
  const [section, setSection] = useState<Section>('findings');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const panel = useRef<HTMLDivElement>(null);
  const showStep = (step: string) => {
    setSection('flow');
    setOpen((o) => new Set(o).add(step));
    requestAnimationFrame(() => {
      const el = panel.current?.querySelector<HTMLElement>(`[data-step="${step}"] button`);
      el?.focus();
      el?.scrollIntoView({ block: 'nearest' });
    });
  };
  const suspicious = report.findings.filter((f) => f.category === 'suspicious').length;
  const tone = historical || report.status === 'unsupported' ? 'neutral' : suspicious ? 'warning' : 'info';
  return (
    <>
      {historical ? <p className="ck-historical"><Badge tone="neutral">Historical</Badge> {historical}</p> : null}
      <div className="ck-summary" data-tone={tone}>
        <h3>{historical ? `Earlier result: ${headline(report)}` : headline(report)}</h3>
        <p>
          {report.status === 'unsupported'
            ? report.reason
            : `${plural(report.findings.length - suspicious, 'observation')} · ${plural(report.steps.length, 'step')} measured${report.resultRows !== null ? ` · result ${Number(report.resultRows).toLocaleString('en-US')} rows` : ''}${report.notChecked.length ? ` · ${plural(report.notChecked.length, 'part')} not checked` : ''}.`}
        </p>
        <p className="ck-disclaimer">{CHECKS_DISCLAIMER}</p>
      </div>
      {report.status === 'unsupported' ? null : (
        <>
          <Journey steps={report.steps} findings={report.findings} onStep={showStep} />
          <TabList<Section>
            label="Query checks sections"
            idBase={id}
            className="ck-tabs"
            selected={section}
            onSelect={setSection}
            tabs={[
              { id: 'findings', label: `Findings (${report.findings.length})`, controls: `${id}-panel` },
              { id: 'flow', label: `Row flow (${report.steps.length})`, controls: `${id}-panel` },
              { id: 'coverage', label: 'Coverage', controls: `${id}-panel` },
            ]}
          />
          <div ref={panel} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-tab-${section}`}>
            {section === 'findings' ? (
              report.findings.length ? (
                <ul className="ck-findings">
                  {report.findings.map((f, i) => <FindingCard key={`${f.code}-${i}`} f={f} historical={!!historical} onStep={showStep} />)}
                </ul>
              ) : (
                <p className="muted">None of the checks that ran measured anything to report. See Coverage for what was and was not checked.</p>
              )
            ) : section === 'flow' ? (
              <RowFlow steps={report.steps} open={open} onToggle={(s) => setOpen((o) => {
                const n = new Set(o);
                if (n.has(s)) n.delete(s);
                else n.add(s);
                return n;
              })} />
            ) : (
              <div className="ck-coverage">
                <h4>Checked</h4>
                {report.checked.length ? <ul>{report.checked.map((c) => <li key={c}>{c}</li>)}</ul> : <p className="muted">Nothing.</p>}
                <h4>Not checked</h4>
                <ul>
                  {report.notChecked.map((c) => <li key={c}>{c}</li>)}
                  <li>whether the query expresses what you meant</li>
                </ul>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

export interface ChecksViewProps {
  readonly store: ChecksStore;
  /** The editor's text, to mark a report of edited SQL as historical. */
  readonly editorSql: string;
  readonly engineReady: boolean;
  /** Checks the statement at the cursor (or the selection). */
  onCheck(): void;
  /** Set when the current Verdict measured no join for the checked SQL (P-141). */
  readonly unsupportedVerdict?: { readonly sql: string; readonly headline: string; onOpen(): void } | null;
}

/** The Checks tab (P-140): what whole-query checks measured, step by step. */
export function ChecksView({ store, editorSql, engineReady, onCheck, unsupportedVerdict }: ChecksViewProps) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { run } = state;
  const running = run.status === 'running';
  return (
    <section className="ck" aria-labelledby="ck-title">
      <header className="ck-head">
        <h2 id="ck-title"><ListChecks size={18} aria-hidden="true" /> Query checks</h2>
        {running ? (
          <Button className="btn-small" onClick={() => store.cancel()}><Square size={13} aria-hidden="true" /> Cancel checks</Button>
        ) : (
          <Button className="btn-small" variant={run.status === 'idle' ? 'primary' : 'secondary'} onClick={onCheck} disabled={!engineReady}>{run.status === 'idle' ? 'Check query' : 'Check again'}</Button>
        )}
      </header>
      {run.status === 'done' && unsupportedVerdict && unsupportedVerdict.sql === run.report.sqlText && !historicalReason(run.report, state.engine, editorSql) ? (
        <p className="ck-verdict-note">
          <span><strong>Verdict measured no join.</strong> {unsupportedVerdict.headline}</span>
          <button type="button" className="ck-link" onClick={unsupportedVerdict.onOpen}>Open Verdict</button>
        </p>
      ) : null}
      {run.status === 'idle' ? (
        <p className="muted">Counts the rows at every join, filter and total of your query, and flags patterns that often give quietly wrong answers. It also runs each time you Analyze.</p>
      ) : run.status === 'running' ? (
        <p aria-busy="true">Counting rows at each step of the query…</p>
      ) : run.status === 'failed' ? (
        <div className="output-note" data-tone="neutral"><p className="output-note-title">Query checks did not finish</p><p>{run.message}</p></div>
      ) : (
        <Report key={run.report.id} report={run.report} historical={historicalReason(run.report, state.engine, editorSql)} />
      )}
    </section>
  );
}
