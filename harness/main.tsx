// TEST-ONLY entry (P-022). Exposes fault-injection fixtures for browser tests. This file and
// everything it imports are excluded from the production artifact (scripts/check-artifact.mjs).
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '../src/app/App';
import { ErrorBoundary } from '../src/app/ErrorBoundary';
import { browserDarkSchemeQuery, createUiPrefsStore } from '../src/stores/uiPrefsStore';
import { createWorkspaceStore } from '../src/stores/workspaceStore';
import { createNavigation, fixedNavigation } from '../src/stores/navigation';
import { createDemoStore } from '../src/stores/demoStore';
import { connectStudio, createStudio } from '../src/app/studio';
import { openDemoTour } from '../src/app/demoTour';
import { createSettingsStore } from '../src/stores/settingsStore';
import { connectSettings, startupOptions } from '../src/app/connectSettings';
import { EditorFixture } from './editor';
import { engineHarness, faults, FaultyDriver } from './engine';
import './datasets';
import './verdict';
import './query';
import '../src/styles/tokens.css';
import '../src/styles/base.css';
import '../src/styles/explorer.css';
import '../src/styles/workspace.css';
import '../src/styles/results.css';
import '../src/styles/verdict.css';
import '../src/styles/landing.css';
import '../src/styles/docs.css';
import '../src/styles/studio.css';
import '../src/styles/settings.css';
import '../src/styles/cases.css';

/** Module-level fault switch, flipped by the fixture buttons (test-only). */
const fault = { broken: false };

/** Throws during render while the fault is on, then renders normally. */
function Flaky({ version }: { version: number }) {
  if (fault.broken) throw new Error('injected render failure');
  return <p>Fixture content rendered ({version})</p>;
}

function ErrorBoundaryFixture() {
  const [version, setVersion] = useState(0);
  return (
    <section aria-label="Error boundary fixture">
      <button type="button" onClick={() => { fault.broken = true; setVersion((n) => n + 1); }}>Break view</button>
      <button type="button" onClick={() => { fault.broken = false; }}>Heal view</button>
      <ErrorBoundary label="Fixture region">
        <Flaky version={version} />
      </ErrorBoundary>
      <p>Surrounding content</p>
    </section>
  );
}

const root = document.getElementById('root');
const view = new URLSearchParams(location.search).get('view');
if (root && view === 'app-faulty') {
  // The production App on a runtime whose first boot fails a lockdown statement (Retry test).
  faults.failStatement = 'SET enable_external_access = false';
  const runtime = engineHarness.createEngineRuntime(engineHarness.DEFAULT_PROFILE, new FaultyDriver());
  runtime.start();
  const workspace = createWorkspaceStore();
  const demo = createDemoStore({ datasets: runtime.datasets, workspace, expectations: runtime.expectations, announcer: runtime.announcer });
  const studio = createStudio(null);
  connectStudio(runtime, workspace, studio);
  // Settings without storage: the harness starts from the defaults.
  const settings = createSettingsStore(null);
  connectSettings(settings, { runtime, workspace, ui: studio.ui });
  createRoot(root).render(
    <StrictMode>
      <App prefs={createUiPrefsStore(browserDarkSchemeQuery())} runtime={runtime} workspace={workspace} navigation={fixedNavigation('workspace')} demo={demo} studio={studio} settings={settings} />
    </StrictMode>,
  );
} else if (root && view === 'app') {
  // The production App on a real engine, with its runtime exposed so tests can restart the engine
  // or run SQL (Run SQL is not connected until M06), and its workspace store exposed so tests can
  // read the query buffer. Optional import limits for admission tests.
  const params = new URLSearchParams(location.search);
  const base = engineHarness.DEFAULT_PROFILE;
  const maxFile = Number(params.get('maxFileBytes') ?? base.imports.maxFileBytes);
  const maxCombined = Number(params.get('maxCombinedBytes') ?? base.imports.maxCombinedBytes);
  const maxArrow = Number(params.get('maxArrowBytes') ?? base.results.maxArrowBytes);
  // Verdict pair-row budget override for budget-refusal tests (M09).
  const pairRows = params.get('executionPairRows');
  // Time-limit overrides for operation and recovery tests (M10): queue wait, Verdict and import deadlines.
  const ms = (k: string) => (params.get(k) ? { [k]: Number(params.get(k)) } : {});
  const profile = {
    ...base,
    bounds: { ...base.bounds, ...ms('queueWaitMs'), ...ms('verdictMs'), ...ms('importMs') },
    results: { ...base.results, maxArrowBytes: maxArrow },
    imports: { ...base.imports, maxFileBytes: maxFile, maxCombinedBytes: maxCombined },
    verdict: { ...base.verdict, ...(pairRows ? { executionPairRows: BigInt(pairRows) } : {}) },
  };
  const runtime = engineHarness.createEngineRuntime(profile, new FaultyDriver());
  runtime.start();
  // Settings: no browser storage in the harness (defaults) unless `&storage=1`, like the Studio.
  const settings = createSettingsStore(params.get('storage') === '1' ? window.localStorage : null);
  const startup = startupOptions(settings.getSnapshot());
  const workspace = createWorkspaceStore(startup.workspace);
  // Studio: no browser storage in the harness (tests start clean); `&storage=1` opts in.
  const studio = createStudio(params.get('storage') === '1' ? window.localStorage : null, startup.ui);
  const demo = createDemoStore({ datasets: runtime.datasets, workspace, expectations: runtime.expectations, announcer: runtime.announcer, tour: (tables) => openDemoTour(runtime, workspace, studio, tables) });
  // `&landing=1`: the page follows the URL hash like production (landing first); otherwise the
  // workspace only, as before M13.
  const navigation = params.get('landing') === '1' ? createNavigation(window) : fixedNavigation('workspace');
  (window as unknown as { __qvApp: typeof runtime }).__qvApp = runtime;
  (window as unknown as { __qvWorkspace: typeof workspace }).__qvWorkspace = workspace;
  (window as unknown as { __qvDemo: typeof demo }).__qvDemo = demo;
  connectStudio(runtime, workspace, studio);
  connectSettings(settings, { runtime, workspace, ui: studio.ui });
  (window as unknown as { __qvStudio: typeof studio }).__qvStudio = studio;
  (window as unknown as { __qvSettings: typeof settings }).__qvSettings = settings;
  createRoot(root).render(
    <StrictMode>
      <App prefs={createUiPrefsStore(browserDarkSchemeQuery())} runtime={runtime} workspace={workspace} navigation={navigation} demo={demo} studio={studio} settings={settings} />
    </StrictMode>,
  );
} else if (root && view === 'editor') {
  createRoot(root).render(
    <StrictMode>
      <EditorFixture />
    </StrictMode>,
  );
} else if (root) {
  createRoot(root).render(
    <StrictMode>
      <ErrorBoundaryFixture />
    </StrictMode>,
  );
}
document.body.dataset.harnessReady = 'true';
