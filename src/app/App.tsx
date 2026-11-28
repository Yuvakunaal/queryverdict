import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { StatusStrip } from '../features/workspace/StatusStrip';
import { OperationDetails } from '../features/workspace/OperationDetails';
import { RecoveryNotice } from '../features/workspace/RecoveryNotice';
import { useNow } from '../features/workspace/useNow';
import { verdictOutcome } from '../features/workspace/operationModel';
import type { OperationEntry } from '../stores/operationStore';
import { Dialog, DialogSuspendContext } from '../ui/Dialog';
import type { OperationId } from '../core/engine/types';
import { ShortcutsDialog } from '../features/workspace/ShortcutsDialog';
import { detectPlatform } from '../features/workspace/shortcuts';
import { Workspace } from '../features/workspace/Workspace';
import { Button } from '../ui/Button';
import type { UiPrefsStore } from '../stores/uiPrefsStore';
import { statusText } from '../stores/engineStore';
import { LAYOUT_PRESETS, type WorkspaceStore } from '../stores/workspaceStore';
import type { EngineRuntime } from './bootstrap';
import { ErrorBoundary } from './ErrorBoundary';
import { SettingsDialog } from './SettingsDialog';
import { Landing, LANDING_TITLE_ID } from '../features/landing/Landing';
import { DemoDialog } from '../features/demo/DemoDialog';
import { DemoNotice } from '../features/demo/DemoNotice';
import { demoImpact, type DemoImpact } from '../features/demo/model';
import type { DemoStore } from '../stores/demoStore';
import { LANDING_HASH, type Navigation } from '../stores/navigation';
import { Badge } from '../ui/Badge';
import { Logo } from '../ui/Logo';

const TITLES = { landing: 'QueryVerdict · Your query passed. Did your data?', workspace: 'SQL workspace · QueryVerdict' } as const;

export interface AppProps {
  readonly prefs: UiPrefsStore;
  readonly runtime: EngineRuntime;
  readonly workspace: WorkspaceStore;
  /** Landing or workspace view (M13). */
  readonly navigation: Navigation;
  /** The bundled demo's load (M13). */
  readonly demo: DemoStore;
}

/**
 * Application shell (M01, workspace from M05, landing from M13): the landing page, or the
 * workspace with its skip link, header with Shortcuts and Settings, the SQL workspace
 * (UI_SPECIFICATION §4) and the status strip with the one persistent status region. The workspace
 * is mounted on first entry and then only hidden while the landing page is shown, so going back
 * and forth keeps the editor (and its undo history), selections and dialogs' state; the engine
 * session, datasets, results and reports live outside React in any case.
 */
export function App({ prefs, runtime, workspace, navigation, demo }: AppProps) {
  const view = useSyncExternalStore(navigation.subscribe, navigation.getSnapshot);
  const demoState = useSyncExternalStore(demo.subscribe, demo.getSnapshot);
  const [entered, setEntered] = useState(view === 'workspace');
  if (view === 'workspace' && !entered) setEntered(true);
  const { theme, resolvedTheme } = useSyncExternalStore(prefs.subscribe, prefs.getSnapshot);
  const engine = useSyncExternalStore(runtime.engine.subscribe, runtime.engine.getSnapshot);
  const query = useSyncExternalStore(runtime.queries.subscribe, runtime.queries.getSnapshot);
  const ops = useSyncExternalStore(runtime.operations.subscribe, runtime.operations.getSnapshot);
  const recovery = useSyncExternalStore(runtime.recovery.subscribe, runtime.recovery.getSnapshot);
  const entries = useSyncExternalStore(runtime.datasets.registry.subscribe, runtime.datasets.registry.getSnapshot);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const pending = ops.some((o) => o.phase !== 'settled');
  const analysis = useSyncExternalStore(runtime.analyses.subscribe, runtime.analyses.getSnapshot);
  const reportView = useSyncExternalStore(runtime.reports.subscribe, runtime.reports.getSnapshot);
  // The latest analysis's operation shows the outcome the user got (its report), not only the engine terminal.
  const outcomeOf = useCallback(
    (o: OperationEntry) => (o.kind === 'verdict' && analysis.status === 'settled' && analysis.opId === o.id && reportView.report?.id === analysis.reportId && reportView.report ? verdictOutcome(reportView.report.status) : undefined),
    [analysis, reportView],
  );
  const now = useNow(pending || detailsOpen);
  // One cancellation path for every operation: the session's own (same as the handle's cancel).
  const cancelOperation = useCallback((id: OperationId) => void runtime.session.cancel(id), [runtime.session]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const shortcutsButton = useRef<HTMLButtonElement>(null);
  const focusEditor = useRef<(() => void) | null>(null);
  const platform = useMemo(() => detectPlatform(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = resolvedTheme;
  }, [resolvedTheme]);

  // Each view has its own document title. On a view change (not on page load) the new view starts
  // at the top and focus moves to it: the workspace, or the landing headline. A control in the new
  // view that already took focus (the demo panel's heading) keeps it.
  const shownView = useRef(view);
  useEffect(() => {
    document.title = TITLES[view];
    if (shownView.current === view) return;
    shownView.current = view;
    window.scrollTo(0, 0);
    const a = document.activeElement;
    const kept = a instanceof HTMLElement && a !== document.body && a.isConnected && a.getClientRects().length > 0;
    if (!kept) document.getElementById(view === 'workspace' ? 'workspace' : LANDING_TITLE_ID)?.focus();
  }, [view]);

  // Demo (M13): one action loads the tables and then the example query and expectation. When the
  // workspace has anything the demo would replace, or anything worth saying (datasets that stay, a
  // taken name, running work), the user confirms first; Cancel changes nothing.
  const [impact, setImpact] = useState<DemoImpact | null>(null);
  const demoOpener = useRef<HTMLElement | null>(null);
  const demoReturnFocus = useMemo(() => ({
    get current(): HTMLElement | null {
      const o = demoOpener.current;
      return o && o.isConnected && o.getClientRects().length > 0 ? o : null;
    },
  }), []);
  const demoLoading = demoState.status === 'loading' || demoState.status === 'cancelling';
  const startDemo = useCallback(() => {
    setImpact(null);
    workspace.setVerdictDetail(false);
    workspace.setOutput('results');
    navigation.go('workspace');
    demo.load();
  }, [demo, navigation, workspace]);
  const requestDemo = useCallback((opener: HTMLElement) => {
    demoOpener.current = opener;
    const s = demo.getSnapshot().status;
    if (s === 'loading' || s === 'cancelling') {
      // One load at a time: a repeated request only shows the load in progress.
      navigation.go('workspace');
      return;
    }
    const next = demoImpact({
      entries: runtime.datasets.registry.getSnapshot(),
      sql: workspace.getSnapshot().sql,
      expectations: runtime.expectations.values(),
      hasResult: runtime.queries.getSnapshot().state.status !== 'idle',
      hasReport: runtime.reports.getSnapshot().report !== null,
      pendingWork: runtime.operations.getSnapshot().filter((o) => o.phase !== 'settled' && o.kind !== 'catalog').length,
    });
    if (next.needsConfirmation) setImpact(next);
    else startDemo();
  }, [demo, navigation, runtime, startDemo, workspace]);
  const cancelDemo = useCallback(() => setImpact(null), []);
  const illustrative = entries.some((e) => e.origin === 'demo' && e.state === 'ready');
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);

  // One status region: it shows whichever happened last, an engine status change or an
  // announcement (import finished, table removed, name copied …).
  const announcement = useSyncExternalStore(runtime.announcer.subscribe, runtime.announcer.getSnapshot);
  const status = announcement?.message ?? statusText(engine);

  return (
    <>
    {view === 'landing' ? <Landing onTryDemo={requestDemo} onOpenWorkspace={() => navigation.go('workspace')} demoLoading={demoLoading} theme={resolvedTheme} onThemeChange={prefs.setTheme} /> : null}
    {entered ? (
    <DialogSuspendContext.Provider value={view !== 'workspace'}>
    <div className="app" hidden={view !== 'workspace'}>
      <a
        className="skip-link"
        href="#sql-editor-input"
        onClick={(e) => {
          e.preventDefault();
          focusEditor.current?.();
        }}
      >
        Skip to SQL editor
      </a>
      <header className="app-header">
        <div className="header-brand">
          <a className="wordmark" href={LANDING_HASH} onClick={(e) => {
            e.preventDefault();
            navigation.go('landing');
          }}>
            <Logo />
            QueryVerdict
          </a>
          <span className="header-context">Local workspace</span>
          {illustrative ? <Badge>Illustrative data</Badge> : null}
        </div>
        <div className="header-actions">
          <Button ref={shortcutsButton} className="btn-small" variant="quiet" onClick={() => setShortcutsOpen(true)} aria-haspopup="dialog">
            Shortcuts
          </Button>
          <Button ref={settingsButton} className="btn-small" variant="quiet" onClick={() => setSettingsOpen(true)} aria-haspopup="dialog">
            Settings
          </Button>
        </div>
      </header>
      <RecoveryNotice view={recovery} engine={engine.state} entries={entries} registry={runtime.datasets.registry} recovery={runtime.recovery} announcer={runtime.announcer} onRetry={() => runtime.start()} />
      <DemoNotice state={demoState} demo={demo} onLoadAgain={requestDemo} />
      <main id="workspace" tabIndex={-1} className="app-main">
        <ErrorBoundary label="Workspace content">
          <h1 className="visually-hidden">SQL workspace</h1>
          <Workspace runtime={runtime} workspace={workspace} focusEditorRef={focusEditor} demo={demo} onLoadDemo={requestDemo} />
        </ErrorBoundary>
      </main>
      <StatusStrip
        engine={engine}
        message={status}
        ops={ops}
        now={now}
        onCancel={cancelOperation}
        transactionMayBeOpen={query.transactionMayBeOpen}
        onDetails={() => setDetailsOpen(true)}
        detailsRef={detailsButton}
      />
      <Dialog open={detailsOpen} title="Operation details" onClose={() => setDetailsOpen(false)} returnFocus={detailsButton} wide focusTitle>
        <OperationDetails
          ops={ops}
          engine={engine.state}
          info={engine.info}
          profile={runtime.profile}
          now={now}
          importedBytes={runtime.datasets.registry.importedBytes()}
          transactionMayBeOpen={query.transactionMayBeOpen}
          onCancel={cancelOperation}
          focusFallback={() => document.getElementById('opd-ops')}
          outcomeOf={outcomeOf}
        />
        <div className="dialog-actions">
          <Button variant="primary" onClick={() => setDetailsOpen(false)}>
            Close
          </Button>
        </div>
      </Dialog>
      <SettingsDialog
        open={settingsOpen}
        theme={theme}
        onThemeChange={prefs.setTheme}
        onLayoutPreset={(p) => workspace.setLayout(LAYOUT_PRESETS[p])}
        onClose={closeSettings}
        returnFocus={settingsButton}
      />
      <ShortcutsDialog open={shortcutsOpen} onClose={closeShortcuts} returnFocus={shortcutsButton} platform={platform} />
    </div>
    </DialogSuspendContext.Provider>
    ) : null}
    <DemoDialog impact={impact} onCancel={cancelDemo} onConfirm={startDemo} returnFocus={demoReturnFocus} />
    </>
  );
}
