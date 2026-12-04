import { ChevronRight } from 'lucide-react';
import type { CheckFinding, FlowStep } from '../../core/insight/types';
import { changeOf, group, journeyLabel } from './model';

/** How many rows each step produced, left to right; a step with a suspicious pattern is marked. */
export function Journey({ steps, findings, onStep }: { steps: readonly FlowStep[]; findings: readonly CheckFinding[]; onStep(id: string): void }) {
  if (steps.length < 2) return null;
  const flagged = new Set(findings.filter((f) => f.category === 'suspicious' && f.step).map((f) => f.step as string));
  return (
    <section className="ck-journey" aria-label="Row journey">
      <h3 className="ck-section">Row journey</h3>
      <ol>
        {steps.map((s, i) => {
          const change = changeOf(s);
          return (
            <li key={s.id}>
              {i > 0 ? <ChevronRight size={14} aria-hidden="true" className="ck-arrow" /> : null}
              <button type="button" className="ck-node" data-flag={flagged.has(s.id) || undefined} onClick={() => onStep(s.id)} title={`${s.label} · ${s.scope}`}>
                <span className="ck-node-label">{journeyLabel(s)}</span>{' '}
                <span className="ck-node-rows">{group(s.rowsOut)}</span>{' '}
                <span className="ck-node-change" data-tone={change?.tone}>{change ? change.text : 'rows'}</span>
                <span className="visually-hidden">{flagged.has(s.id) ? ', has a suspicious pattern' : ''}, show in row flow</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
