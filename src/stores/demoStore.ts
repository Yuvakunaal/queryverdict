// The demo load as the workspace sees it (M13; UI_SPECIFICATION §2 "Getting started, demo").
// One action loads the demo tables and then, only once both are loaded and available, puts the
// example query in the editor and declares the example expectation. The replacement the user
// approved (or that needed no approval) covers the query text and expectations as they were when
// the load was requested: if either changed while loading, the newer work is kept and the example
// is offered as an explicit action instead (Codex M13). Run SQL and Analyze stay separate, explicit
// actions: nothing here runs a query or an analysis. The one exception is the landing page's
// demo (P-141, `tour`): the example is handed to `deps.tour`, which opens it in a worksheet of
// its own and runs and analyses it. A repeated request while a load is in progress is ignored
// (one load at a time).
import { DEMO_EXPECTATION, demoQuery, loadDemo, type DemoFileOutcome, type DemoLoad, type DemoTables } from '../demo/demo';
import type { Datasets } from '../core/datasets/registry';
import type { OperationHandle } from '../core/engine/types';
import type { Announcer } from './announcer';
import { createStore, type Store } from './createStore';
import type { ExpectationStore } from './expectationStore';
import type { WorkspaceStore } from './workspaceStore';

export type DemoState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' | 'cancelling'; readonly seq: number; readonly tour?: boolean }
  /** example: applied to the editor; pending (the user's work changed while loading, so it was kept); kept (the user declined it). */
  | { readonly status: 'loaded'; readonly seq: number; readonly tables: DemoTables; readonly example: 'applied' | 'pending' | 'kept'; readonly tour?: boolean }
  | { readonly status: 'failed' | 'cancelled'; readonly seq: number; readonly message: string; readonly files: readonly DemoFileOutcome[]; readonly tour?: boolean };

export interface DemoStore extends Store<DemoState> {
  /**
   * Starts a demo load unless one is already in progress (then does nothing and returns false).
   * `tour` (the landing page's demo) opens, runs and analyses the example once the tables are in.
   */
  load(options?: { readonly tour?: boolean }): boolean;
  /** Cancels the load in progress, if any. */
  cancel(): void;
  /**
   * After a reload when the demo had been loaded (P-129): loads the demo's tables again, never the
   * example query or expectation (the restored worksheets stay as they are).
   */
  restoreTables(): void;
  /** Puts the example query and expectation in place (the explicit action offered when the example is pending). */
  applyExample(): void;
  /** Dismisses a failure or cancellation notice, or declines a pending example. */
  dismiss(): void;
}

export interface DemoDeps {
  readonly datasets: Pick<Datasets, 'importer' | 'registry'>;
  readonly workspace: Pick<WorkspaceStore, 'setSql' | 'getSnapshot'>;
  /** Opens, runs and analyses the example (P-141); without it a tour only fills the editor. */
  readonly tour?: (tables: DemoTables) => void;
  readonly expectations: Pick<ExpectationStore, 'replace' | 'values'>;
  readonly announcer: Pick<Announcer, 'announce'>;
  /** The loader (tests substitute it). */
  readonly load?: (datasets: Pick<Datasets, 'importer' | 'registry'>) => OperationHandle<DemoLoad>;
}

const loadedNames = (files: readonly DemoFileOutcome[]) => files.filter((f) => f.relation).map((f) => f.relation as string);

/** What the user is told about a load that did not complete: what was loaded, what was not, and why. */
export function demoFailureText(status: 'failed' | 'cancelled', files: readonly DemoFileOutcome[], reason: string): string {
  const loaded = loadedNames(files);
  const head = status === 'cancelled' ? 'Demo loading was cancelled.' : 'The demo was not loaded.';
  const kept = loaded.length ? ` Loaded before it stopped: ${loaded.join(', ')} (kept as a session table).` : ' No demo table was loaded.';
  const detail = status === 'failed' ? ` ${reason}` : '';
  return `${head}${detail}${kept} The example query and expectation were not added.`;
}

export function createDemoStore(deps: DemoDeps): DemoStore {
  const store = createStore<DemoState>({ status: 'idle' });
  const loader = deps.load ?? loadDemo;
  let seq = 0;
  let handle: OperationHandle<DemoLoad> | null = null;
  // What the user is working on. A tour also notices a Run SQL or Analyze started meanwhile.
  const workText = (tour: boolean) => {
    const w = deps.workspace.getSnapshot();
    return JSON.stringify([w.sql, deps.expectations.values(), ...(tour ? [w.lastRun?.seq ?? 0, w.lastAnalyze?.seq ?? 0] : [])]);
  };
  const apply = (tables: DemoTables, tour: boolean) => {
    if (tour && deps.tour) {
      deps.tour(tables);
      return;
    }
    deps.workspace.setSql(demoQuery(tables));
    deps.expectations.replace([DEMO_EXPECTATION]);
  };
  // After a partial load, the dataset list is re-read before the outcome is published, so the
  // message ("Loaded before it stopped: orders") and the list agree from the first moment.
  const settle = async (files: readonly DemoFileOutcome[]) => {
    if (!loadedNames(files).length) return;
    try {
      await deps.datasets.registry.reconcile();
    } catch {
      // The list corrects itself on the next catalog read; the outcome is still reported.
    }
  };
  const busy = () => {
    const s = store.getSnapshot().status;
    return s === 'loading' || s === 'cancelling';
  };
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    load(options) {
      if (busy()) return false;
      const mine = ++seq;
      const tour = options?.tour === true;
      // What the approval covered: the query text and expectations at this moment.
      const approved = workText(tour);
      store.set({ status: 'loading', seq: mine, tour });
      deps.announcer.announce('Loading the demo tables…');
      const h = loader(deps.datasets);
      handle = h;
      void h.result.then(async (r) => {
        if (handle === h) handle = null;
        const files = r.value?.files ?? [];
        const tables = r.value?.tables;
        if (r.terminal.status === 'ok' && tables) {
          if (workText(tour) === approved) {
            store.set({ status: 'loaded', seq: mine, tables, example: 'applied', tour });
            deps.announcer.announce(`Demo loaded: session tables ${tables.orders} and ${tables.customers}, the example query and the example expectation.${tour ? ' Running and analyzing the example.' : ' Run SQL and Analyze when you are ready.'}`);
            apply(tables, tour);
          } else {
            store.set({ status: 'loaded', seq: mine, tables, example: 'pending', tour });
            deps.announcer.announce(`Demo tables loaded: ${tables.orders} and ${tables.customers}. Your query or expectations changed while the demo was loading, so they were kept. Choose Use the example query to replace them.`);
          }
          return;
        }
        await settle(files);
        const status = r.terminal.status === 'cancelled' ? 'cancelled' : 'failed';
        const reason = r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : '';
        const message = demoFailureText(status, files, reason);
        store.set({ status, seq: mine, message, files, tour });
        deps.announcer.announce(message);
      });
      return true;
    },
    cancel() {
      const s = store.getSnapshot();
      if (s.status !== 'loading' || !handle) return;
      store.set({ ...s, status: 'cancelling' });
      handle.cancel();
    },
    restoreTables() {
      if (busy()) return;
      const mine = ++seq;
      store.set({ status: 'loading', seq: mine });
      const h = loader(deps.datasets);
      handle = h;
      void h.result.then(async (r) => {
        if (handle === h) handle = null;
        const tables = r.value?.tables;
        if (r.terminal.status === 'ok' && tables) {
          store.set({ status: 'loaded', seq: mine, tables, example: 'kept' });
          deps.announcer.announce(`Demo tables restored: ${tables.orders} and ${tables.customers}.`);
        } else {
          await settle(r.value?.files ?? []);
          const status = r.terminal.status === 'cancelled' ? 'cancelled' : 'failed';
          const reason = r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : '';
          const message = demoFailureText(status, r.value?.files ?? [], reason);
          store.set({ status, seq: mine, message, files: r.value?.files ?? [] });
          deps.announcer.announce(message);
        }
      });
    },
    applyExample() {
      const s = store.getSnapshot();
      if (s.status !== 'loaded' || s.example === 'applied') return;
      store.set({ ...s, example: 'applied' });
      deps.announcer.announce(s.tour ? 'The example opened in its own worksheet; the example expectation replaced yours.' : 'The example query and the example expectation replaced your query and expectations.');
      apply(s.tables, s.tour === true);
    },
    dismiss() {
      const s = store.getSnapshot();
      if (s.status === 'failed' || s.status === 'cancelled') store.set({ status: 'idle' });
      else if (s.status === 'loaded' && s.example === 'pending') store.set({ ...s, example: 'kept' });
    },
  };
}
