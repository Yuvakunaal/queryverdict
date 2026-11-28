import { useEffect, useRef } from 'react';
import type { DemoState, DemoStore } from '../../stores/demoStore';
import { Button } from '../../ui/Button';

export interface DemoNoticeProps {
  readonly state: DemoState;
  readonly demo: Pick<DemoStore, 'cancel' | 'applyExample' | 'dismiss'>;
  readonly onLoadAgain: (opener: HTMLElement) => void;
}

/**
 * The demo load's status at the top of the workspace (Codex M13): shown whatever output view is
 * selected and whether or not earlier results are on screen. Loading (with Cancel loading), what
 * did not load and why, and the explicit choice when the user's work changed during the load.
 * When the control that had focus disappears, focus moves to this notice's heading (or, after an
 * action that ends the notice, to the editor or the workspace) instead of the page.
 */
export function DemoNotice({ state, demo, onLoadAgain }: DemoNoticeProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const key = state.status === 'idle' ? 'idle' : state.status === 'loaded' ? `loaded-${state.seq}-${state.example}` : `${state.status}-${state.seq}`;
  useEffect(() => {
    const a = document.activeElement;
    if (a === null || a === document.body) heading.current?.focus();
  }, [key]);
  const focusLater = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus());

  if (state.status === 'loading' || state.status === 'cancelling') {
    return (
      <section className="recovery-notice demo-notice" data-tone="neutral" aria-labelledby="demo-notice-title">
        <h2 id="demo-notice-title" className="recovery-title" ref={heading} tabIndex={-1}>Loading the demo</h2>
        <p>Importing orders.csv and customers.csv, two small synthetic files bundled with QueryVerdict, as session tables. The example query and expectation are added once both tables are available.</p>
        <p className="recovery-actions">
          <Button className="btn-small" onClick={demo.cancel} disabled={state.status === 'cancelling'}>
            {state.status === 'cancelling' ? 'Cancelling…' : 'Cancel loading'}
          </Button>
        </p>
      </section>
    );
  }
  if (state.status === 'failed' || state.status === 'cancelled') {
    return (
      <section className="recovery-notice demo-notice" data-tone={state.status === 'failed' ? 'warning' : 'neutral'} aria-labelledby="demo-notice-title">
        <h2 id="demo-notice-title" className="recovery-title" ref={heading} tabIndex={-1}>
          {state.status === 'cancelled' ? 'Demo loading cancelled' : 'Demo not loaded'}
        </h2>
        <p>{state.message}</p>
        <p className="recovery-actions">
          <Button className="btn-small" onClick={(e) => onLoadAgain(e.currentTarget)}>Load demo again</Button>
          <Button className="btn-small" variant="quiet" onClick={() => {
            demo.dismiss();
            focusLater('workspace');
          }}>
            Dismiss
          </Button>
        </p>
      </section>
    );
  }
  if (state.status === 'loaded' && state.example === 'pending') {
    return (
      <section className="recovery-notice demo-notice" data-tone="neutral" aria-labelledby="demo-notice-title">
        <h2 id="demo-notice-title" className="recovery-title" ref={heading} tabIndex={-1}>Demo tables loaded</h2>
        <p>
          <span className="mono">{state.tables.orders}</span> and <span className="mono">{state.tables.customers}</span> are in this session. Your query or expectations changed while the demo was loading, so they were kept.
        </p>
        <p className="recovery-actions">
          <Button className="btn-small" onClick={() => {
            demo.applyExample();
            focusLater('sql-editor-input');
          }}>
            Use the example query and expectation
          </Button>
          <Button className="btn-small" variant="quiet" onClick={() => {
            demo.dismiss();
            focusLater('workspace');
          }}>
            Keep mine
          </Button>
        </p>
      </section>
    );
  }
  return null;
}
