// Query Flow: a logical graph of the analysed join (Left and Right inputs → Join → Output), built
// only from the report's validated, authoritative evidence (flowModel.ts). Not the DuckDB physical
// plan. The canvas (QueryFlowGraph.tsx, React Flow, P-143) loads when there is a graph to draw; the
// same flow is repeated as text in a disclosure.
import { lazy, useId, useMemo } from 'react';
import type { ReportView } from '../../stores/reportStore';
import { Button } from '../../ui/Button';
import { LazyDiagram } from '../../ui/graph/Lazy';
import { buildFlow, type FlowBanner } from './flowModel';

const QueryFlowGraph = lazy(() => import('./QueryFlowGraph'));

export interface QueryFlowProps {
  readonly view: ReportView;
  /** The selected node id ('left' | 'right' | 'join' | 'output'), or null. */
  readonly selected: string | null;
  onSelect(id: string | null): void;
  /** Shown as an Analyze button in the empty and unavailable states when provided. */
  onAnalyze?(): void;
}

function Banner({ banner, onAnalyze }: { banner: FlowBanner; onAnalyze?: () => void }) {
  return (
    <div className="fl-banner" data-kind={banner.kind}>
      {banner.status ? <span className="fl-banner-status">{banner.status}</span> : null}
      <p className="fl-banner-title">{banner.title}</p>
      {banner.construct ? (
        <p className="fl-banner-construct">
          Construct: <strong>{banner.construct}</strong>
        </p>
      ) : null}
      {banner.body.map((b) => (
        <p key={b}>{b}</p>
      ))}
      {banner.kind !== 'historical' && banner.next.length ? (
        <ul className="fl-banner-next">
          {banner.next.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      ) : null}
      {onAnalyze ? (
        <Button variant={banner.kind === 'empty' ? 'primary' : 'secondary'} onClick={onAnalyze}>
          {banner.kind === 'empty' ? 'Analyze' : 'Analyze again'}
        </Button>
      ) : null}
    </div>
  );
}

export function QueryFlow({ view, selected, onSelect, onAnalyze }: QueryFlowProps) {
  const flow = useMemo(() => buildFlow(view), [view]);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  if (!flow.nodes.length) {
    return (
      <section className="fl" aria-labelledby={`${uid}-h`} data-state={flow.banner?.kind}>
        <h2 id={`${uid}-h`} className="visually-hidden">
          Query Flow
        </h2>
        <p className="fl-label">Logical analysis graph · not the DuckDB physical plan</p>
        {flow.historical ? (
          <p className="fl-historical">
            <strong>{flow.historical}</strong>
          </p>
        ) : null}
        <div className="fl-empty">{flow.banner ? <Banner banner={flow.banner} {...(onAnalyze ? { onAnalyze } : {})} /> : null}</div>
      </section>
    );
  }

  return (
    <section className="fl" aria-labelledby={`${uid}-h`} data-state={flow.historical ? 'historical' : 'current'}>
      <h2 id={`${uid}-h`} className="visually-hidden">
        Query Flow
      </h2>
      {flow.historical ? (
        <div className="fl-historical" role="note">
          <strong>{flow.historical}</strong>
          {flow.banner?.body.map((b) => (
            <span key={b}> {b}</span>
          ))}
          {onAnalyze ? (
            <Button variant="secondary" onClick={onAnalyze}>
              Analyze again
            </Button>
          ) : null}
        </div>
      ) : null}
      <LazyDiagram>
        <QueryFlowGraph flow={flow} selected={selected} onSelect={onSelect} labelledBy={uid} />
      </LazyDiagram>
      <details className="fl-summary">
        <summary>Flow as text</summary>
        <ol>
          {flow.summary.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </details>
    </section>
  );
}
