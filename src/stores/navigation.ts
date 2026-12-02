// Landing, workspace and documentation views (M13, P-135; ARCHITECTURE §6.3, UI_SPECIFICATION §1).
// One static entry with client-side view selection. The URL hash carries only public view
// identifiers: `#/workspace`, or `#/docs` with a page and section (`#/docs/guide/limits`); anything
// else is the landing page. Never datasets, SQL, expectations or results. Nothing is stored; a
// reload starts a new session on the view named by the hash. No router dependency.
import { createStore, type Store } from './createStore';

export type View = 'landing' | 'workspace' | 'docs';

export const WORKSPACE_HASH = '#/workspace';
export const LANDING_HASH = '#/';
export const DOCS_HASH = '#/docs';

export interface Navigation extends Store<View> {
  /** Shows a view (adds one browser history entry, so Back returns to the previous view). */
  go(view: View): void;
  dispose(): void;
}

export const viewOfHash = (hash: string): View => (hash === WORKSPACE_HASH ? 'workspace' : hash === DOCS_HASH || hash.startsWith(`${DOCS_HASH}/`) ? 'docs' : 'landing');

/** The page's navigation, following `location.hash` (Back and Forward included). */
export function createNavigation(win: Pick<Window, 'location' | 'addEventListener' | 'removeEventListener'> = window): Navigation {
  const store = createStore<View>(viewOfHash(win.location.hash));
  const sync = () => {
    const v = viewOfHash(win.location.hash);
    if (v !== store.getSnapshot()) store.set(v);
  };
  win.addEventListener('hashchange', sync);
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    go(view) {
      const hash = view === 'workspace' ? WORKSPACE_HASH : view === 'docs' ? DOCS_HASH : LANDING_HASH;
      if (viewOfHash(win.location.hash) !== view) win.location.hash = hash;
      // Synchronously, so the view does not wait for the hashchange event.
      if (store.getSnapshot() !== view) store.set(view);
    },
    dispose: () => win.removeEventListener('hashchange', sync),
  };
}

/** A navigation that always shows one view (test harness views that render only the workspace). */
export function fixedNavigation(view: View): Navigation {
  const store = createStore<View>(view);
  return { getSnapshot: store.getSnapshot, subscribe: store.subscribe, go: () => undefined, dispose: () => undefined };
}
