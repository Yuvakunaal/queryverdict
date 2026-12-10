import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createEngineRuntime } from './app/bootstrap';
import { startEngineWhenNeeded } from './app/engineStart';
import { DEFAULT_PROFILE, validateProfile } from './core/profile/profile';
import { ConfigurationError } from './core/util/errors';
import { browserDarkSchemeQuery, browserThemeStorage, createUiPrefsStore } from './stores/uiPrefsStore';
import { createWorkspaceStore } from './stores/workspaceStore';
import { createNavigation } from './stores/navigation';
import { createDemoStore } from './stores/demoStore';
import { connectStudio, createStudio } from './app/studio';
import { openDemoTour } from './app/demoTour';
import { browserStorage } from './stores/worksheetStore';
import { createSettingsStore } from './stores/settingsStore';
import { connectSettings, startHash, startupOptions } from './app/connectSettings';
import './styles/tokens.css';
import './styles/base.css';
import './styles/explorer.css';
import './styles/workspace.css';
import './styles/results.css';
import './styles/verdict.css';
import './styles/landing.css';
import './styles/docs.css';
import './styles/studio.css';
import './styles/settings.css';
import './styles/cases.css';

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
  // Settings (v1.1) are read first: they choose the start view and the stores' initial values.
  const storage = browserStorage();
  const settings = createSettingsStore(storage);
  const startup = startupOptions(settings.getSnapshot());
  // Start on Workspace: an address without a view opens the workspace (an explicit hash wins).
  // replaceState adds no history entry and fires no hashchange.
  const start = startHash(window.location.hash, settings.getSnapshot());
  if (start) window.history.replaceState(window.history.state, '', start);
  const runtime = createEngineRuntime(DEFAULT_PROFILE);
  const workspace = createWorkspaceStore(startup.workspace);
  const navigation = createNavigation(window);
  // Studio (P-126): worksheets and history are kept in this browser; messages are session-only.
  const studio = createStudio(storage, startup.ui);
  const demo = createDemoStore({ datasets: runtime.datasets, workspace, expectations: runtime.expectations, announcer: runtime.announcer, tour: (tables) => openDemoTour(runtime, workspace, studio, tables) });
  // Created before the engine is ready, so a reload can restore kept datasets and the demo.
  connectStudio(runtime, workspace, studio, { demo, storage });
  connectSettings(settings, { runtime, workspace, ui: studio.ui });
  // The engine is downloaded and started when a view first needs it, not on the landing page (P-141).
  startEngineWhenNeeded(navigation, runtime);
  createRoot(root).render(
    <StrictMode>
      <App prefs={prefs} runtime={runtime} workspace={workspace} navigation={navigation} demo={demo} studio={studio} settings={settings} />
    </StrictMode>,
  );
}
