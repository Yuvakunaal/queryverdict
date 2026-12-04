import { useEffect, useRef, useState } from 'react';
import type { EngineSession } from '../../core/engine/session';
import type { OperationHandle } from '../../core/engine/types';
import { typeReport, type TypeReport } from '../../core/datasets/typeReport';
import type { ReleaseProfile } from '../../core/profile/profile';
import type { DatasetEntry } from '../../core/datasets/types';
import { Button } from '../../ui/Button';
import { groupDigits } from './model';

type State = { readonly status: 'idle' } | { readonly status: 'running' } | { readonly status: 'done'; readonly report: TypeReport } | { readonly status: 'failed'; readonly message: string };

/** The import report under the schema: why each column has its type. Reads only when asked. */
export function TypeReportView({ entry, session, profile, engineReady }: { entry: DatasetEntry; session: EngineSession; profile: ReleaseProfile; engineReady: boolean }) {
  const [state, setState] = useState<State>({ status: 'idle' });
  const handle = useRef<OperationHandle<TypeReport> | null>(null);
  useEffect(() => () => handle.current?.cancel(), []);
  const run = () => {
    if (!entry.identity || !entry.source) return;
    setState({ status: 'running' });
    const h = typeReport(session, profile, { relation: entry.relation, identity: entry.identity }, entry.source.format);
    handle.current = h;
    void h.result.then((r) => {
      if (handle.current !== h) return;
      if (r.terminal.status === 'ok' && r.value) setState({ status: 'done', report: r.value });
      else setState({ status: 'failed', message: r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : 'The report did not finish.' });
    });
  };
  if (!entry.source || !entry.identity) return null;
  return (
    <section className="type-report" aria-label={`Import report of ${entry.relation}`}>
      {state.status === 'done' ? null : (
        <Button className="btn-small" onClick={run} disabled={!engineReady || state.status === 'running'}>
          {state.status === 'running' ? 'Reading every value…' : 'Explain column types'}
        </Button>
      )}
      {state.status === 'failed' ? <p className="muted">{state.message}</p> : null}
      {state.status === 'done' ? (
        <>
          <h3>Why each column has its type</h3>
          <dl>
            {state.report.columns.map((c) => (
              <div key={c.name} className="type-row" data-caution={c.cautions.length ? true : undefined}>
                <dt><span className="mono">{c.name}</span> <span className="muted mono">{c.type}</span></dt>
                <dd>
                  {c.explanation}
                  {c.nulls !== '0' ? <span className="muted"> {groupDigits(c.nulls)} NULL.</span> : null}
                  {c.cautions.map((x) => <span key={x} className="type-caution"> {x}</span>)}
                </dd>
              </div>
            ))}
          </dl>
          {state.report.skipped ? <p className="muted">{state.report.skipped} further columns were not read.</p> : null}
        </>
      ) : null}
    </section>
  );
}
