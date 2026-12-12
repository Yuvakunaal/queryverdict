// The broken-revenue walkthrough (P-145). It reuses the practice shop (its own folder; only missing
// tables are created), the worksheets, Run SQL and Query checks. Each step opens its statement in a
// worksheet of its own (reused only while its text is unchanged), so the user's worksheets are
// never overwritten.
import { REVENUE_STEPS, type RevenueStep } from '../demo/revenue';
import { splitStatements } from '../core/query/sqlText';
import { createStore, type Store } from '../stores/createStore';
import type { WorkspaceStore } from '../stores/workspaceStore';
import type { EngineRuntime } from './bootstrap';
import { loadPractice } from './practice';
import type { Studio } from './studio';

export type WalkthroughState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly step: RevenueStep }
  | { readonly status: 'failed'; readonly step: RevenueStep; readonly message: string }
  | { readonly status: 'open'; readonly step: RevenueStep; readonly seq: number };

export interface Walkthrough extends Store<WalkthroughState> {
  /** Loads the practice shop if needed (once the engine is ready) and runs the step. */
  open(step: RevenueStep): void;
  dismiss(): void;
}

export interface WalkthroughDeps {
  readonly runtime: Pick<EngineRuntime, 'engine' | 'queries' | 'announcer' | 'start'>;
  readonly workspace: WorkspaceStore;
  readonly studio: Pick<Studio, 'worksheets' | 'ui' | 'checks'>;
  /** Loads the practice tables. */
  readonly load: () => Promise<void>;
}

/** Resolves once the engine can take work; rejects if it failed to start. */
function engineReady(engine: EngineRuntime['engine']): Promise<void> {
  return new Promise((resolve, reject) => {
    let off = () => {};
    const look = () => {
      const { state } = engine.getSnapshot();
      if (state.kind === 'ready' || state.kind === 'busy') resolve();
      else if (state.kind === 'failed') reject(new Error('The SQL engine could not start.'));
      else return false;
      off();
      return true;
    };
    if (!look()) off = engine.subscribe(look);
  });
}

export function createWalkthrough({ runtime, workspace, studio, load }: WalkthroughDeps): Walkthrough {
  const store = createStore<WalkthroughState>({ status: 'idle' });
  let seq = 0;

  const show = (step: RevenueStep) => {
    const { worksheet, sql } = REVENUE_STEPS[step];
    const { worksheets, ui } = studio;
    const existing = worksheets.getSnapshot().worksheets.find((w) => w.sql === sql);
    if (existing) worksheets.activate(existing.id);
    else worksheets.create(worksheet, sql);
    workspace.setSql(sql);
    workspace.setSelection(null);
    const { activity } = ui.getSnapshot();
    if (activity === 'profiler' || activity === 'rules') ui.setActivity('explorer');
    workspace.setVerdictDetail(false);
    workspace.setOutput('results');
    workspace.request('run', sql);
    runtime.queries.run(splitStatements(sql).map((s) => s.text), sql);
    // Query checks hold the join evidence for both queries; the list of purchases needs none.
    if (step !== 'duplicates') studio.checks?.check(sql.replace(/;\s*$/, ''));
  };

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    open(step) {
      // The latest choice wins: an earlier one still being prepared is discarded (loading is idempotent).
      const mine = ++seq;
      // Once open, the guide stays while the next step is prepared, so focus stays on its button.
      if (store.getSnapshot().status !== 'open') store.set({ status: 'loading', step });
      const kind = runtime.engine.getSnapshot().state.kind;
      if (kind === 'idle' || kind === 'failed') runtime.start();
      engineReady(runtime.engine)
        .then(load)
        .then(
          () => {
            if (mine !== seq) return;
            show(step);
            store.set({ status: 'open', step, seq: mine });
          },
          (e: unknown) => {
            if (mine !== seq) return;
            const message = e instanceof Error ? e.message : String(e);
            store.set({ status: 'failed', step, message });
            runtime.announcer.announce(`The revenue example was not opened. ${message}`);
          },
        );
    },
    dismiss() {
      seq++;
      store.set({ status: 'idle' });
    },
  };
}

export const practiceWalkthrough = (runtime: EngineRuntime, studio: Studio, workspace: WorkspaceStore) =>
  createWalkthrough({ runtime, studio, workspace, load: () => loadPractice(runtime, studio) });
