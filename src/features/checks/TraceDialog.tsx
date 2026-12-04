import { useRef, useSyncExternalStore } from 'react';
import type { ChecksStore } from '../../stores/checksStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { DataTable } from './DataTable';
import { group } from './model';

/** "Where did row N come from?": the source rows behind one result row, repeats marked. */
export function TraceDialog({ store, returnFocus }: { store: ChecksStore; returnFocus: { readonly current: HTMLElement | null } }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot).trace;
  const close = useRef<HTMLButtonElement>(null);
  const open = state.status !== 'closed';
  return (
    <Dialog open={open} title={open ? `Where result row ${state.row + 1} came from` : 'Row source'} onClose={() => store.closeTrace()} returnFocus={returnFocus} size="xl">
      {state.status === 'running' ? <p aria-busy="true">Reading the source rows…</p> : null}
      {state.status === 'failed' ? <p>{state.message}</p> : null}
      {state.status === 'done' ? (() => {
        const t = state.trace;
        const marks = t.rows.map((r) => {
          const parts = Object.entries(r.repeated).map(([a, n]) => `${a} ×${n}`);
          return parts.length ? parts.join(', ') : null;
        });
        const repeats = marks.some(Boolean);
        return (
          <>
            <p>
              {t.ambiguous ? (
                <>
                  <strong>{group(t.total)}</strong> candidate source {t.total === '1' ? 'row' : 'rows'}. More than one result row could show these values, so the data cannot say which of these built this one.
                </>
              ) : (
                <>
                  <strong>{group(t.total)}</strong> source {t.total === '1' ? 'row' : 'rows'} {t.grouped ? 'were combined into this result row' : 'built this result row'}.
                </>
              )}
              {repeats ? ' Highlighted rows contain a source row that appears more than once among them, so a total over it counts that row again.' : ' No source row appears more than once among them.'}
            </p>
            <DataTable caption="Source rows" columns={t.columns.map((c) => (c.source ? `${c.source}.${c.name}` : c.name))} rows={t.rows.map((r) => r.values)} marks={repeats ? marks : undefined} />
            {t.notes.map((n) => <p key={n} className="muted">{n}</p>)}
          </>
        );
      })() : null}
      <div className="dialog-actions">
        <Button ref={close} onClick={() => store.closeTrace()}>Close</Button>
      </div>
    </Dialog>
  );
}
