import { ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import type { FlowStep } from '../../core/insight/types';
import { DataTable } from './DataTable';
import { changeOf, group } from './model';

const width = (v: string, max: bigint) => (max === 0n ? '0%' : `${v === '0' ? 0 : Math.max(1.5, Number((BigInt(v) * 1000n) / max) / 10)}%`);

function Samples({ step }: { step: FlowStep }) {
  const id = useId();
  const [shown, setShown] = useState(step.samples[0]?.id ?? '');
  const sample = step.samples.find((s) => s.id === shown) ?? step.samples[0];
  if (!sample) return <p className="muted">No sample rows for this step.</p>;
  return (
    <div className="ck-samples">
      <div className="ck-chips" role="group" aria-label={`Samples of ${step.label}`}>
        {step.samples.map((s) => (
          <button key={s.id} type="button" className="ck-chip" aria-pressed={s.id === sample.id} aria-controls={`${id}-table`} onClick={() => setShown(s.id)}>
            {s.label}{s.total !== undefined ? ` (${group(s.total)})` : ''}
          </button>
        ))}
      </div>
      <div id={`${id}-table`}>
        <DataTable caption={`${sample.label}: sample rows`} columns={sample.columns} rows={sample.rows} />
        {sample.total !== undefined && BigInt(sample.total) > BigInt(sample.rows.length) ? <p className="muted ck-more">Showing {sample.rows.length} of {group(sample.total)} rows.</p> : null}
      </div>
    </div>
  );
}

/** Every step of the query: rows in and out, with samples of what was kept, rejected or unmatched. */
export function RowFlow({ steps, open, onToggle }: { steps: readonly FlowStep[]; open: ReadonlySet<string>; onToggle(id: string): void }) {
  const base = useId();
  if (!steps.length) return <p className="muted">No steps were measured.</p>;
  const max = steps.reduce((m, s) => {
    for (const v of [s.rowsOut, s.rowsIn, s.rightRows]) if (v && BigInt(v) > m) m = BigInt(v);
    return m;
  }, 0n);
  return (
    <div className="ck-flow">
      <p className="muted">Light bar: rows entering the step. Dark bar: rows leaving it. Open a step to see samples.</p>
      <ol>
        {steps.map((s, i) => {
          const heading = s.scope !== steps[i - 1]?.scope;
          const change = changeOf(s);
          const expanded = open.has(s.id);
          return (
            <li key={s.id}>
              {heading ? <h4 className="ck-scope">{s.scope}</h4> : null}
              <div className="ck-step" id={`${base}-${s.id}`} data-step={s.id}>
                <button type="button" className="ck-step-head" aria-expanded={expanded} onClick={() => onToggle(s.id)}>
                  <span className="ck-step-index" aria-hidden="true">{i + 1}</span>
                  <span className="ck-step-what">
                    <strong>{s.label}</strong>
                    <span className="ck-step-detail">{s.detail}</span>
                  </span>
                  <span className="ck-bars" aria-hidden="true">
                    {s.rowsIn !== null ? <i className="ck-bar-in" style={{ width: width(s.rowsIn, max) }} /> : null}
                    <i className="ck-bar-out" data-tone={change?.tone} style={{ width: width(s.rowsOut, max) }} />
                  </span>
                  <span className="ck-step-rows">
                    <span className="ck-step-count"><strong>{group(s.rowsOut)}</strong> rows</span>
                    <span data-tone={change?.tone}>{s.rowsIn === null ? '' : `from ${group(s.rowsIn)}${s.rightRows ? ` × ${group(s.rightRows)}` : ''} (${change?.text})`}</span>
                  </span>
                  {expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
                </button>
                {expanded ? <div className="ck-step-body"><Samples step={s} /></div> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
