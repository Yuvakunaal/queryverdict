import { useEffect, useRef } from 'react';
import type { DemoState } from '../../stores/demoStore';
import { Badge } from '../../ui/Badge';

export interface DemoPanelProps {
  readonly state: DemoState;
  /** Both demo tables are in the session now (the registry, not the load's memory, decides). */
  readonly present: boolean;
}

/**
 * The demo's next steps in the Results view while nothing has been run (UI_SPECIFICATION §2
 * "Getting started, demo"). Loading, failures and the choice about a pending example are in the
 * workspace's DemoNotice, which is always visible. Returns null when there is nothing to say. When the control that had focus disappears (Load demo, Cancel),
 * focus moves to this panel's heading instead of the page.
 */
export function DemoPanel({ state, present }: DemoPanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const key = state.status === 'idle' ? 'idle' : `${state.status}-${state.seq}`;
  useEffect(() => {
    const a = document.activeElement;
    if (a === null || a === document.body) heading.current?.focus();
  }, [key]);

  if (state.status === 'loaded' && present) {
    return (
      <section className="empty-state demo-panel" aria-labelledby="demo-panel-title">
        <h2 id="demo-panel-title" className="demo-panel-title" ref={heading} tabIndex={-1}>
          Demo loaded <Badge>Illustrative data</Badge>
        </h2>
        <p>
          The synthetic tables <span className="mono">{state.tables.orders}</span> and <span className="mono">{state.tables.customers}</span> are in this session. The example query is in the editor, and the example expectation (no left fan-out) is declared in Verdict.
        </p>
        <ol className="next-steps">
          <li>Run SQL to see the joined rows.</li>
          <li>Analyze to measure what the join did to each table.</li>
          <li>Change or remove the example expectation in Verdict, then Analyze again.</li>
        </ol>
      </section>
    );
  }
  return null;
}
