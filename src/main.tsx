import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createEngineRuntime } from './app/bootstrap';
import { DEFAULT_PROFILE, validateProfile } from './core/profile/profile';
import { ConfigurationError } from './core/util/errors';
import { browserDarkSchemeQuery, browserThemeStorage, createUiPrefsStore } from './stores/uiPrefsStore';
import { createWorkspaceStore } from './stores/workspaceStore';
import { createNavigation } from './stores/navigation';
import { createDemoStore } from './stores/demoStore';
import { connectStudio, createStudio } from './app/studio';
import { browserStorage } from './stores/worksheetStore';
import './styles/tokens.css';
import './styles/base.css';
import './styles/explorer.css';
import './styles/workspace.css';
import './styles/results.css';
import './styles/verdict.css';
import './styles/landing.css';
import './styles/docs.css';
import './styles/studio.css';

// Singletons are created once per page, outside React, so StrictMode's double mount cannot
// create duplicates (docs/ARCHITECTURE.md §6.2).
const root = document.getElementById('root');
if (!root) throw new ConfigurationError('Missing #root element');

const problems = validateProfile(DEFAULT_PROFILE);
if (problems.length) {
  // Developer misconfiguration: fail visibly instead of running with unsafe limits.
  createRoot(root).render(
    <div role="alert" className="error-panel">
      <p>QueryVerdict cannot start: the release profile is invalid.</p>
      <ul>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
    </div>,
  );
} else {
  const prefs = createUiPrefsStore(browserDarkSchemeQuery(), browserThemeStorage());
  // Apply a saved theme before the first render (the CSP allows no inline script in index.html).
  document.documentElement.dataset.theme = prefs.getSnapshot().resolvedTheme;
  const runtime = createEngineRuntime(DEFAULT_PROFILE);
  const workspace = createWorkspaceStore();
  const navigation = createNavigation(window);
  const demo = createDemoStore({ datasets: runtime.datasets, workspace, expectations: runtime.expectations, announcer: runtime.announcer });
  // Studio (P-126): worksheets and history are kept in this browser; messages are session-only.
  const storage = browserStorage();
  const studio = createStudio(storage);
  // Created before the engine is ready, so a reload can restore kept datasets and the demo.
  connectStudio(runtime, workspace, studio, { demo, storage });
  // The engine starts with the page, on the landing view too, so Try the demo is ready sooner
  // (P-118; the first-load budget is measured in M15, AM-015).
  runtime.start();
  createRoot(root).render(
    <StrictMode>
      <App prefs={prefs} runtime={runtime} workspace={workspace} navigation={navigation} demo={demo} studio={studio} />
    </StrictMode>,
  );
}
