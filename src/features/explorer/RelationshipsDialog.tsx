import { ArrowRight } from 'lucide-react';
import { lazy, useEffect, useRef, useState, type RefObject } from 'react';
import type { EngineRuntime } from '../../app/bootstrap';
import { findRelationships, type Relationship, type RelationshipReport } from '../../core/insight/relationships';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { LazyDiagram } from '../../ui/graph/Lazy';

const RelationshipsMap = lazy(() => import('./RelationshipsMap'));

type State = { readonly status: 'running' } | { readonly status: 'done'; readonly report: RelationshipReport } | { readonly status: 'failed'; readonly message: string };

const group = (t: string) => t.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const share = (matched: string, distinct: string) => (distinct === '0' ? 0 : Number((BigInt(matched) * 1000n) / BigInt(distinct)) / 10);

function warnings(r: Relationship): string[] {
  const out: string[] = [];
  if (r.cardinality === 'many-to-many') out.push('Neither column is unique, so joining them multiplies rows.');
  if (r.typesDiffer) out.push(`Types differ (${r.left.type} and ${r.right.type}); the join casts both to text.`);
  for (const [a, b] of [[r.left, r.right], [r.right, r.left]] as const) {
    if (a.matched !== a.distinct) out.push(`${share((BigInt(a.distinct) - BigInt(a.matched)).toString(), a.distinct)}% of distinct ${a.table}.${a.column} values do not appear in ${b.table}.${b.column}.`);
  }
  return out;
}

/**
 * Likely relationships between the active folder's tables, measured when the dialog opens. Mount
 * it only while open (each opening measures again).
 */
export function RelationshipsDialog({ runtime, returnFocus, onClose, onWriteJoin }: { runtime: EngineRuntime; returnFocus: RefObject<HTMLElement | null>; onClose(): void; onWriteJoin(sql: string, name: string): void }) {
  const [state, setState] = useState<State>({ status: 'running' });
  const close = useRef<HTMLButtonElement>(null);
  const session = runtime.session;
  useEffect(() => {
    if (!session) return;
    const handle = findRelationships(session, runtime.profile);
    let alive = true;
    void handle.result.then((r) => {
      if (!alive) return;
      if (r.terminal.status === 'ok' && r.value) setState({ status: 'done', report: r.value });
      else setState({ status: 'failed', message: r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : 'The search did not finish.' });
    });
    return () => {
      alive = false;
      handle.cancel();
    };
  }, [session, runtime.profile]);
  return (
    <Dialog open title="Likely relationships" onClose={onClose} returnFocus={returnFocus} size="xl">
      <p className="muted">Columns of the active folder’s tables that look like they link, measured exactly. These are suggestions, not declared keys.</p>
      {state.status === 'done' && state.report.relationships.length ? (
        <LazyDiagram>
          <RelationshipsMap relationships={state.report.relationships} />
        </LazyDiagram>
      ) : null}
      {state.status === 'running' ? <p aria-busy="true">Comparing identifier columns…</p> : state.status === 'failed' ? <p>{state.message}</p> : state.report.relationships.length ? (
        <ul className="rel-list">
          {state.report.relationships.map((r) => (
            <li key={`${r.left.table}.${r.left.column}-${r.right.table}.${r.right.column}`} className="rel-item">
              <div className="rel-main">
                <p className="rel-pair">
                  <span className="mono">{r.left.table}.{r.left.column}</span> <ArrowRight size={14} aria-hidden="true" /> <span className="mono">{r.right.table}.{r.right.column}</span>
                  <Badge tone={r.cardinality === 'many-to-many' ? 'warning' : 'info'}>{r.cardinality}</Badge>
                </p>
                <p className="muted">
                  {group(r.left.matched)} of {group(r.left.distinct)} distinct {r.left.table} values match; {group(r.right.matched)} of {group(r.right.distinct)} distinct {r.right.table} values are used.
                </p>
                {warnings(r).length ? <ul className="rel-warnings">{warnings(r).map((w) => <li key={w}>{w}</li>)}</ul> : <p className="muted">Every value matches in both directions.</p>}
              </div>
              <Button className="btn-small" onClick={() => onWriteJoin(r.sql, `${r.left.table}_${r.right.table}`)} aria-label={`Write join of ${r.left.table} and ${r.right.table}`}>Write join</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No likely relationships: no pair of identifier-like columns shares at least 30% of its values ({state.report.pairs} pair{state.report.pairs === 1 ? '' : 's'} measured across {state.report.tables} tables).</p>
      )}
      {state.status === 'done' ? state.report.notes.map((n) => <p key={n} className="muted">{n}</p>) : null}
      <div className="dialog-actions">
        <Button ref={close} onClick={onClose}>Close</Button>
      </div>
    </Dialog>
  );
}
