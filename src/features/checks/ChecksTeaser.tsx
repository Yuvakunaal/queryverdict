import { useSyncExternalStore } from 'react';
import type { ChecksStore } from '../../stores/checksStore';
import { historicalReason, headline } from './model';

/** One line above the Verdict: what whole-query checks measured, with the way to the Checks tab. */
export function ChecksTeaser({ store, editorSql, onOpen }: { store: ChecksStore; editorSql: string; onOpen(): void }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { run } = state;
  if (run.status === 'idle') return null;
  if (run.status === 'done' && historicalReason(run.report, state.engine, editorSql)) return null;
  const text = run.status === 'running' ? 'Whole-query checks are running…' : run.status === 'failed' ? 'Whole-query checks did not finish.' : run.report.status === 'unsupported' ? 'Whole-query checks could not read this query.' : `Whole query: ${headline(run.report)}.`;
  return (
    <p className="ck-teaser">
      <span>{text}</span>
      <button type="button" className="ck-link" onClick={onOpen}>Open Checks</button>
    </p>
  );
}
