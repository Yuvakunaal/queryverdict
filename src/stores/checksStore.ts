// Query checks and row tracing for the UI (P-140). One run at a time; a newer run cancels the one
// before it. A report is outdated once the data or the engine changed, or its SQL left the editor.
// Nothing here is stored in the browser.
import type { EngineSession } from '../core/engine/session';
import type { DataEpoch, Generation, OperationHandle } from '../core/engine/types';
import { checkQuery } from '../core/insight/service';
import { traceResultRow, type RowValues, type Trace } from '../core/insight/trace';
import type { ChecksReport } from '../core/insight/types';
import type { ReleaseProfile } from '../core/profile/profile';
import { createStore, type Store } from './createStore';

export type ChecksRun =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly sql: string }
  | { readonly status: 'done'; readonly report: ChecksReport }
  | { readonly status: 'failed'; readonly sql: string; readonly message: string };

export type TraceState =
  | { readonly status: 'closed' }
  | { readonly status: 'running'; readonly row: number }
  | { readonly status: 'done'; readonly row: number; readonly trace: Trace }
  | { readonly status: 'failed'; readonly row: number; readonly message: string };

export interface ChecksState {
  readonly run: ChecksRun;
  readonly trace: TraceState;
  readonly engine: { readonly generation: Generation | null; readonly epoch: DataEpoch };
}

export interface ChecksStore extends Store<ChecksState> {
  check(sql: string): void;
  cancel(): void;
  /** Stops a running check because the user asked for something else. */
  supersede(): void;
  trace(sql: string, row: number, values: RowValues): void;
  closeTrace(): void;
  dispose(): void;
}

const reason = (t: { status: string; message?: string; reason?: string; by?: string }) =>
  t.status === 'error' ? (t.message ?? 'The engine reported an error.')
  : t.status === 'refused' ? (t.reason ?? 'Refused.')
  : t.status === 'cancelled' ? (t.by === 'deadline' ? 'Stopped at the time limit.' : 'Cancelled.')
  : 'The engine restarted. Run it again.';

export function createChecksStore(session: EngineSession, profile: ReleaseProfile): ChecksStore {
  const engineNow = () => ({ generation: session.generation, epoch: session.epoch });
  const store = createStore<ChecksState>({ run: { status: 'idle' }, trace: { status: 'closed' }, engine: engineNow() });
  const patch = (p: Partial<ChecksState>) => store.set({ ...store.getSnapshot(), ...p });
  let running: OperationHandle<unknown> | null = null;
  let tracing: OperationHandle<Trace> | null = null;
  let checkSeq = 0;
  let traceSeq = 0;
  const off = session.subscribe((e) => {
    if (e.type !== 'epoch' && e.type !== 'ready' && e.type !== 'state') return;
    const now = engineNow();
    const s = store.getSnapshot().engine;
    if (s.generation !== now.generation || s.epoch !== now.epoch) patch({ engine: now });
  });
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    check(sql) {
      running?.cancel();
      const mine = ++checkSeq;
      patch({ run: { status: 'running', sql } });
      const handle = checkQuery(session, profile, sql);
      running = handle;
      void handle.result.then((r) => {
        if (mine !== checkSeq) return;
        running = null;
        if (r.terminal.status === 'ok' && r.value) patch({ run: { status: 'done', report: r.value }, engine: engineNow() });
        else patch({ run: { status: 'failed', sql, message: reason(r.terminal) } });
      });
    },
    cancel() {
      running?.cancel();
    },
    supersede() {
      const run = store.getSnapshot().run;
      if (!running || run.status !== 'running') return;
      checkSeq++;
      running.cancel();
      running = null;
      patch({ run: { status: 'failed', sql: run.sql, message: 'Stopped so your next action did not have to wait. Check again when you like.' } });
    },
    trace(sql, row, values) {
      tracing?.cancel();
      const mine = ++traceSeq;
      patch({ trace: { status: 'running', row } });
      const handle = traceResultRow(session, profile, sql, values);
      tracing = handle;
      void handle.result.then((r) => {
        if (mine !== traceSeq) return;
        tracing = null;
        if (r.terminal.status === 'ok' && r.value) patch({ trace: { status: 'done', row, trace: r.value } });
        else patch({ trace: { status: 'failed', row, message: reason(r.terminal) } });
      });
    },
    closeTrace() {
      traceSeq++;
      tracing?.cancel();
      tracing = null;
      patch({ trace: { status: 'closed' } });
    },
    dispose() {
      off();
      running?.cancel();
      tracing?.cancel();
    },
  };
}
