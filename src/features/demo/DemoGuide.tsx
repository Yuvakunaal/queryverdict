import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { JoinEvidence } from '../../core/verdict/types';
import type { OutputView } from '../../stores/workspaceStore';
import { count } from '../verdict/model';
import { Tally } from '../../ui/motion';

export interface DemoGuideProps {
  /** The current Verdict's measurements of the example join. */
  readonly join: JoinEvidence;
  readonly view: OutputView;
  onOpen(view: 'verdict' | 'checks'): void;
  onDismiss(): void;
}

const VIEWS = [
  { id: 'verdict', label: 'Join Verdict', text: 'What the one join did to each table: rows copied or dropped, the keys behind it, and whether your rule held.' },
  { id: 'checks', label: 'Query Checks', text: 'Row counts at every step of the whole query, filters and totals included, with patterns worth a second look.' },
] as const;

/**
 * Beside the landing page's demo (P-141): the four numbers that answer "Did your data?", read from
 * the Verdict just measured, and what each of the two analyses is for.
 */
export function DemoGuide({ join, view, onOpen, onDismiss }: DemoGuideProps) {
  const section = useRef<HTMLElement>(null);
  // Keyboard and screen reader users arrive here with the evidence. Focus is only taken when nothing
  // else holds it: the page, the workspace itself, or a demo heading that is about to go away.
  useEffect(() => {
    const a = document.activeElement;
    if (a === null || a === document.body || a.id === 'workspace' || a.id === 'demo-panel-title' || a.id === 'demo-notice-title') section.current?.focus({ preventScroll: true });
  }, []);
  const stats = join.stats;
  const derived = join.derived;
  if (!stats || !derived) return null;
  const left = join.left.name;
  const tally = [
    { label: `${left} rows in`, value: stats.leftRows },
    { label: 'result rows out', value: derived.outputRows },
    { label: `${left} rows duplicated`, value: stats.leftRowsMultiplied, tone: 'warning' },
    { label: `${left} rows dropped`, value: derived.leftRowsDropped, tone: 'violation' },
  ];
  return (
    <section ref={section} className="demo-guide" aria-label="About this example" tabIndex={-1}>
      <dl className="demo-guide-tally">
        {tally.map((t) => (
          <div key={t.label} data-tone={t.value === '0' ? undefined : t.tone}>
            <dt>{t.label}</dt>
            <dd>{Number.isSafeInteger(Number(t.value)) ? <Tally value={String(t.value)} /> : count(t.value)}</dd>
          </div>
        ))}
      </dl>
      <ul className="demo-guide-views">
        {VIEWS.map((v) => (
          <li key={v.id}>
            <button type="button" className="demo-guide-open" aria-current={view === v.id ? 'true' : undefined} onClick={() => onOpen(v.id)}>
              {v.label}
            </button>
            <span>{v.text}</span>
          </li>
        ))}
      </ul>
      <button type="button" className="st-icon-btn demo-guide-close" aria-label="Dismiss the example guide" title="Dismiss" onClick={onDismiss}>
        <X size={14} aria-hidden="true" />
      </button>
    </section>
  );
}
