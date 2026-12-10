// When the engine starts (P-141, revising P-118). The DuckDB engine is a large download, so the
// landing and documentation pages do not fetch it. It starts the first time a view that uses it
// is shown: the workspace (Open workspace, Try the demo, a #/workspace address or Start on
// Workspace) or a shared case. It starts once; retries after a failure stay the user's action.
import type { Store } from '../stores/createStore';
import type { View } from '../stores/navigation';

export const usesEngine = (view: View): boolean => view === 'workspace' || view === 'case';

/** Starts the engine now or on the first view that uses it; returns a function that stops waiting. */
export function startEngineWhenNeeded(navigation: Store<View>, runtime: { start(): void }): () => void {
  if (usesEngine(navigation.getSnapshot())) {
    runtime.start();
    return () => undefined;
  }
  const off = navigation.subscribe(() => {
    if (!usesEngine(navigation.getSnapshot())) return;
    off();
    runtime.start();
  });
  return off;
}
