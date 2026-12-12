import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { splitStatements } from '../../core/query/sqlText';
import { REVENUE_EXAMPLE, REVENUE_STEPS, type RevenueStep } from '../../demo/revenue';
import type { QueryState } from '../../stores/queryStore';
import { exactDecimalSum } from '../results/chartModel';
import { groupDigits } from '../results/cellFormat';

const STEPS: readonly { readonly id: RevenueStep; readonly label: string }[] = [
  { id: 'broken', label: 'Broken query' },
  { id: 'duplicates', label: 'Duplicated purchases' },
  { id: 'fixed', label: 'Corrected query' },
];

/** The step's statement as the query store records it (statements, without their terminators). */
export const ranSql = (step: RevenueStep) => splitStatements(REVENUE_STEPS[step].sql).map((s) => s.text).join(';\n');

/** The sum of the step's money column in the result on screen, or null while there is none. */
export function measuredTotal(step: RevenueStep, query: QueryState): { total: string; rows: number } | null {
  if (query.status !== 'done' || query.sql !== ranSql(step)) return null;
  const { result } = query.run;
  if (!result) return null;
  const cells = result.rows.map((r) => r[1]);
  const texts = cells.flatMap((c) => (c?.kind === 'text' && !c.truncated && /^-?\d+(\.\d+)?$/.test(c.text) ? [c.text] : []));
  if (texts.length !== cells.length || Object.values(result.truncation).some(Boolean)) return null;
  return { total: exactDecimalSum(texts), rows: cells.length };
}

/** What the result on screen shows, in a sentence, against the bundled data's figures. */
export function verdictSentence(step: RevenueStep, measured: { total: string; rows: number } | null): string {
  if (!measured) return 'Waiting for this query’s result.';
  const total = groupDigits(measured.total);
  const expected = groupDigits(REVENUE_EXAMPLE.expected);
  if (step === 'duplicates') {
    return `${measured.rows} purchases have more than one payment row. Their values add up to ${total}, which the broken query counts a second time.`;
  }
  if (measured.total === REVENUE_EXAMPLE.expected) return `This result totals ${total}. It matches the expected total.`;
  if (step === 'broken' && measured.total === REVENUE_EXAMPLE.reported) return `This result totals ${total}. The expected total is ${expected}.`;
  return `This result totals ${total}, not the ${expected} the bundled data gives: the practice tables in this session have been changed.`;
}

const didNotFinish = (step: RevenueStep, query: QueryState) =>
  query.status !== 'idle' && query.sql === ranSql(step) && ['error', 'refused', 'cancelled', 'stale'].includes(query.status);

export interface RevenueGuideProps {
  readonly step: RevenueStep;
  readonly query: QueryState;
  readonly checksShown: boolean;
  onStep(step: RevenueStep): void;
  onChecks(): void;
  onDismiss(): void;
  /** Says the measured total through the app's one status region. */
  announce(message: string): void;
}

/** Beside the revenue walkthrough: the three steps, and what the result on screen adds up to. */
export function RevenueGuide({ step, query, checksShown, onStep, onChecks, onDismiss, announce }: RevenueGuideProps) {
  const measured = measuredTotal(step, query);
  const sentence = didNotFinish(step, query) ? 'This query did not finish. The message below says why.' : verdictSentence(step, measured);
  const settled = measured !== null || didNotFinish(step, query);
  useEffect(() => {
    if (settled) announce(sentence);
  }, [settled, sentence, announce]);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    const a = document.activeElement;
    if (a === null || a === document.body || a.id === 'workspace' || a.id === 'demo-notice-title') section.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section ref={section} className="demo-guide revenue-guide" aria-label="Revenue example" tabIndex={-1}>
      <div className="revenue-steps" role="group" aria-label="Revenue example steps">
        {STEPS.map((s, i) => (
          <button key={s.id} type="button" className="revenue-step" aria-pressed={s.id === step} onClick={() => onStep(s.id)}>
            <span aria-hidden="true">{i + 1}. </span>
            {s.label}
          </button>
        ))}
      </div>
      <p className="revenue-measured">{sentence}</p>
      {step === 'broken' ? (
        <p className="revenue-why">
          Some purchases have two payment rows, so summing after the join counts their values twice.{' '}
          <button type="button" className="demo-guide-open" aria-current={checksShown ? 'true' : undefined} onClick={onChecks}>See the evidence in Query Checks</button>
        </p>
      ) : null}
      <button type="button" className="st-icon-btn demo-guide-close" aria-label="Dismiss the revenue example guide" title="Dismiss" onClick={onDismiss}>
        <X size={14} aria-hidden="true" />
      </button>
    </section>
  );
}
