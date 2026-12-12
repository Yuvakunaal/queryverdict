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
import { RevenueNotice } from '../features/demo/RevenueNotice';
import { practiceWalkthrough } from './walkthrough';
import { DocsPage, DOCS_TITLE_ID } from '../features/docs/DocsPage';
import { DemoDialog } from '../features/demo/DemoDialog';
import { DemoNotice } from '../features/demo/DemoNotice';
import { demoImpact, type DemoImpact } from '../features/demo/model';
import type { DemoStore } from '../stores/demoStore';
import { LANDING_HASH, type Navigation } from '../stores/navigation';
import { Badge } from '../ui/Badge';
import { Logo } from '../ui/Logo';
import { ThemeButton } from '../ui/ThemeButton';
import { MotionRoot } from '../ui/motion';
import { Command as CommandIcon, Keyboard, Lock, Moon, PanelLeft, PanelRight, Plus, Settings as SettingsIcon, Sun } from 'lucide-react';
import type { Activity, Studio } from './studio';
import { NARROW_QUERY, useMediaQuery } from '../features/workspace/Layout';
import { ActivityBar } from '../features/studio/ActivityBar';
import { Inspector } from '../features/studio/Inspector';
import { CommandPalette } from '../features/studio/CommandPalette';
import { buildCommands } from '../features/studio/commands';
import { useStudioViews } from '../features/studio/useStudioViews';
import { formatBytes } from '../features/explorer/model';
import { elapsedText } from '../features/results/ResultsPanel';
import { SettingsContext } from '../features/settings/context';
import { useCaseLink } from '../features/cases/useCaseLink';
import { CASE_TITLE_ID } from '../features/cases/CaseViewer';
import { createSettingsStore, effectiveResultRows, type SettingsStore } from '../stores/settingsStore';

const TITLES = { landing: 'QueryVerdict · Your query passed. Did your data?', workspace: 'SQL workspace · QueryVerdict', docs: 'Documentation · QueryVerdict', case: 'Shared case · QueryVerdict' } as const;

export interface AppProps {
  readonly prefs: UiPrefsStore;
  readonly runtime: EngineRuntime;
  readonly workspace: WorkspaceStore;
  /** Landing or workspace view (M13). */
  readonly navigation: Navigation;
  /** The bundled demo's load (M13). */
  readonly demo: DemoStore;
  /** Worksheets, history, messages and the Studio's view state (P-126). */
  readonly studio: Studio;
  /** Editor, results, export and behaviour settings (v1.1); the defaults when not given. */
  readonly settings?: SettingsStore;
}

/**
 * Application shell (M01, workspace from M05, landing from M13): the landing page, or the
 * workspace with its skip link, header with Shortcuts and Settings, the SQL workspace
 * (UI_SPECIFICATION §4) and the status strip with the one persistent status region. The workspace
 * is mounted on first entry and then only hidden while the landing page is shown, so going back
 * and forth keeps the editor (and its undo history), selections and dialogs' state; the engine
 * session, datasets, results and reports live outside React in any case.
 */
export function App({ prefs, runtime, workspace, navigation, demo, studio, settings: given }: AppProps) {
  const [ownSettings] = useState(() => given ?? createSettingsStore(null));
  const settings = given ?? ownSettings;
  const { resultRows, motion } = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  // The row limit Run SQL uses now (Settings → Results), shown wherever the limit is stated.
  const rowLimit = effectiveResultRows(resultRows, runtime.profile.results.maxRows);
  const shownProfile = useMemo(
    () => (rowLimit === runtime.profile.results.maxRows ? runtime.profile : { ...runtime.profile, results: { ...runtime.profile.results, maxRows: rowLimit } }),
    [rowLimit, runtime.profile],
  );
  const ui = useSyncExternalStore(studio.ui.subscribe, studio.ui.getSnapshot);
  const wsState = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const views = useStudioViews(runtime, workspace, studio);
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
  const caseLink = useCaseLink(runtime, studio, workspace, navigation, view);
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
    if (!kept) document.getElementById(view === 'workspace' ? 'workspace' : view === 'docs' ? DOCS_TITLE_ID : view === 'case' ? CASE_TITLE_ID : LANDING_TITLE_ID)?.focus();
  }, [view]);

  // Demo (M13): one action loads the tables and then the example query and expectation. When the
  // workspace has anything the demo would replace, or anything worth saying (datasets that stay, a
  // taken name, running work), the user confirms first; Cancel changes nothing.
  const [impact, setImpact] = useState<(DemoImpact & { readonly tour: boolean }) | null>(null);
  const demoOpener = useRef<HTMLElement | null>(null);
  // The landing page's demo goes on to run and analyze the example (P-141).
  const demoTour = useRef(false);
  const demoReturnFocus = useMemo(() => ({
    get current(): HTMLElement | null {
      const o = demoOpener.current;
      return o && o.isConnected && o.getClientRects().length > 0 ? o : null;
    },
  }), []);
  const demoLoading = demoState.status === 'loading' || demoState.status === 'cancelling';
  // The broken-revenue walkthrough (P-145): the split-payment practice trap, from the landing page.
  const [walkthrough] = useState(() => practiceWalkthrough(runtime, studio, workspace));
  const walk = useSyncExternalStore(walkthrough.subscribe, walkthrough.getSnapshot);
  const openRevenue = useCallback(() => {
    workspace.setVerdictDetail(false);
    workspace.setOutput('results');
    navigation.go('workspace');
    walkthrough.open('broken');
  }, [navigation, walkthrough, workspace]);
  const startDemo = useCallback(() => {
    setImpact(null);
    workspace.setVerdictDetail(false);
    workspace.setOutput('results');
    navigation.go('workspace');
    // Asking for the demo again after the engine failed to start retries the engine too.
    if (runtime.engine.getSnapshot().state.kind === 'failed') runtime.start();
    demo.load({ tour: demoTour.current });
  }, [demo, navigation, runtime, workspace]);
  const requestDemo = useCallback((opener: HTMLElement, tour = false) => {
    demoOpener.current = opener;
    demoTour.current = tour;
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
      tour,
    });
    if (next.needsConfirmation) setImpact({ ...next, tour });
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

  // Studio (P-126): activity bar, inspector, command palette and global shortcuts.
  const narrow = useMediaQuery(NARROW_QUERY);
  const expectationCount = useSyncExternalStore(runtime.expectations.subscribe, runtime.expectations.getSnapshot).length;
  const paletteButton = useRef<HTMLButtonElement>(null);
  const paletteOpener = useRef<HTMLElement | null>(null);
  const paletteReturn = useMemo(() => ({
    get current(): HTMLElement | null {
      const o = paletteOpener.current;
      return o && o.isConnected && o.getClientRects().length > 0 ? o : paletteButton.current;
    },
  }), []);
  const closePalette = useCallback(() => studio.ui.setPalette(false), [studio.ui]);
  const isActivityActive = useCallback((id: Activity) => {
    if (id === 'verdict') return ui.activity !== 'profiler' && ui.activity !== 'rules' && wsState.output === 'verdict';
    if (id === 'flow') return ui.activity !== 'profiler' && ui.activity !== 'rules' && wsState.output === 'flow';
    if (id === 'profiler' || id === 'rules') return ui.activity === id;
    return ui.activity === id && ui.sidebar;
  }, [ui, wsState.output]);
  const onActivity = useCallback((id: Activity) => {
    if (id === 'verdict' || id === 'flow') {
      // Open that output tab, with the editor area back in view.
      if (ui.activity === 'profiler' || ui.activity === 'rules') studio.ui.setActivity('explorer');
      workspace.setVerdictDetail(false);
      workspace.setOutput(id);
      return;
    }
    studio.ui.setActivity(id);
  }, [studio.ui, ui.activity, workspace]);
  const focusEditorNow = useCallback(() => focusEditor.current?.(), []);
  const requestDemoFromPalette = useCallback(() => requestDemo(paletteButton.current ?? document.body), [requestDemo]);
  const commandsFor = useCallback(() => buildCommands({
    runtime, workspace, studio, entries, platform,
    openSettings: () => setSettingsOpen(true),
    openShortcuts: () => setShortcutsOpen(true),
    toggleTheme: () => prefs.setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'),
    focusEditor: focusEditorNow,
    onActivity,
    requestDemo: requestDemoFromPalette,
    goLanding: () => navigation.go('landing'),
  }), [runtime, workspace, studio, entries, platform, prefs, resolvedTheme, onActivity, requestDemoFromPalette, focusEditorNow, navigation]);
  useEffect(() => {
    if (view !== 'workspace') return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'k' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        paletteOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        studio.ui.setPalette(!studio.ui.getSnapshot().palette);
      } else if (k === 'b' && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        studio.ui.toggleSidebar();
      } else if ((k === 'i' || e.code === 'KeyI') && e.altKey) {
        e.preventDefault();
        studio.ui.toggleInspector();
      } else if (k === 's' && !e.shiftKey && !e.altKey) {
        // Save the active worksheet in this browser (never the browser's "save page").
        e.preventDefault();
        const r = studio.worksheets.save();
        runtime.announcer.announce(r.ok ? `Saved ${studio.worksheets.active().name}.sql in this browser.` : `Not saved: ${r.error}`);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, studio, runtime.announcer]);

  return (
    <MotionRoot still={motion === 'off'}>
    {caseLink.viewer}
    {view === 'docs' ? <DocsPage theme={resolvedTheme} onThemeChange={prefs.setTheme} onOpenWorkspace={() => navigation.go('workspace')} /> : null}
    {view === 'landing' ? <Landing onTryDemo={(opener) => requestDemo(opener, true)} onTryRevenue={openRevenue} onOpenWorkspace={() => navigation.go('workspace')} demoLoading={demoLoading} theme={resolvedTheme} onThemeChange={prefs.setTheme} /> : null}
    {entered ? (
    <SettingsContext.Provider value={settings}>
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
      <header className="app-header st-header">
        <div className="header-brand">
          <a className="wordmark" href={LANDING_HASH} onClick={(e) => {
            e.preventDefault();
            navigation.go('landing');
          }}>
            <Logo />
            QueryVerdict
          </a>
          <span className="st-slash" aria-hidden="true">/</span>
          <span className="header-context">Local workspace</span>
          <span className="st-engine" data-tone={engine.state.kind === 'failed' ? 'failed' : engine.state.kind === 'ready' || engine.state.kind === 'busy' ? 'ready' : 'working'} aria-hidden="true">
            <span className="st-engine-dot" />
            {engine.state.kind === 'ready' || engine.state.kind === 'busy' ? 'Engine ready' : engine.state.kind === 'failed' ? 'Engine failed' : engine.state.kind === 'recovering' ? 'Recovering' : engine.download === undefined || engine.download >= 100 ? 'Starting DuckDB' : `Downloading ${engine.download}%`}
          </span>
          {illustrative ? <Badge>Illustrative data</Badge> : null}
        </div>
        <div className="header-actions">
          {caseLink.headerActions}
          <button ref={paletteButton} type="button" className="st-commands" onClick={() => studio.ui.setPalette(true)} aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K">
            <CommandIcon size={14} aria-hidden="true" />
            <span className="st-share-label">Commands</span>
            <kbd aria-hidden="true">{platform === 'apple' ? '⌘ K' : 'Ctrl K'}</kbd>
          </button>
          <span className="st-local" title="Files are read in this tab and never uploaded">
            <Lock size={12} aria-hidden="true" />
            Local processing
          </span>
          <button type="button" className="st-icon-btn" aria-label="New worksheet" title="New worksheet" onClick={() => {
            studio.worksheets.create();
            runtime.announcer.announce(`Opened ${studio.worksheets.active().name}.sql.`);
            focusEditor.current?.();
          }}>
            <Plus size={16} aria-hidden="true" />
          </button>
          <button ref={shortcutsButton} type="button" className="st-icon-btn" aria-label="Shortcuts" title="Keyboard shortcuts" onClick={() => setShortcutsOpen(true)} aria-haspopup="dialog">
            <Keyboard size={16} aria-hidden="true" />
          </button>
          <ThemeButton className="st-icon-btn" theme={resolvedTheme} onChange={prefs.setTheme} icon={(t) => (t === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />)} />
          <button ref={settingsButton} type="button" className="st-icon-btn" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)} aria-haspopup="dialog">
            <SettingsIcon size={16} aria-hidden="true" />
          </button>
        </div>
      </header>
      <RecoveryNotice view={recovery} engine={engine.state} entries={entries} registry={runtime.datasets.registry} recovery={runtime.recovery} announcer={runtime.announcer} onRetry={() => runtime.start()} />
      <DemoNotice state={demoState} engine={engine} demo={demo} onLoadAgain={(opener) => requestDemo(opener, demoState.status !== 'idle' && demoState.tour === true)} />
      <RevenueNotice state={walk} engine={engine} onRetry={walkthrough.open} onDismiss={walkthrough.dismiss} />
      {caseLink.banner}
      <div className="st-body">
        <ActivityBar isActive={isActivityActive} onActivity={onActivity} />
        <main id="workspace" tabIndex={-1} className="app-main">
          <ErrorBoundary label="Workspace content">
            <h1 className="visually-hidden">SQL workspace</h1>
            <Workspace runtime={runtime} workspace={workspace} focusEditorRef={focusEditor} demo={demo} walkthrough={walkthrough} onLoadDemo={requestDemo} studio={studio} views={views.views} onShareInvestigation={caseLink.shareInvestigation} />
          </ErrorBoundary>
        </main>
        {ui.inspector && !narrow ? (
          <ErrorBoundary label="Inspector">
            <Inspector
              detail={views.inspectorDetail}
              onClearDetail={() => studio.ui.select(null)}
              onClose={() => studio.ui.toggleInspector(false)}
              query={query.state}
              report={reportView}
              engine={engine}
              profile={shownProfile}
              datasets={entries.length}
              importedBytes={runtime.datasets.registry.importedBytes()}
              declaredExpectations={expectationCount}
              rulesSummary={views.rulesSummary}
              busy={pending}
              onCancel={() => {
                const active = ops.find((o) => o.phase === 'active') ?? ops.find((o) => o.phase !== 'settled');
                if (active) cancelOperation(active.id);
              }}
              onOperationDetails={() => setDetailsOpen(true)}
              onOpenRules={() => studio.ui.setActivity('rules')}
            />
          </ErrorBoundary>
        ) : null}
      </div>
      <StatusStrip
        engine={engine}
        message={status}
        ops={ops}
        now={now}
        onCancel={cancelOperation}
        transactionMayBeOpen={query.transactionMayBeOpen}
        onDetails={() => setDetailsOpen(true)}
        detailsRef={detailsButton}
        start={
          <button type="button" className="st-icon-btn st-strip-toggle" aria-label={ui.sidebar ? 'Hide sidebar' : 'Show sidebar'} aria-pressed={ui.sidebar} title="Toggle sidebar (Ctrl B)" onClick={() => studio.ui.toggleSidebar()}>
            <PanelLeft size={14} aria-hidden="true" />
          </button>
        }
        end={
          <button type="button" className="st-icon-btn st-strip-toggle" aria-label={ui.inspector ? 'Hide inspector' : 'Show inspector'} aria-pressed={ui.inspector} title="Toggle inspector (Ctrl Alt I)" onClick={() => studio.ui.toggleInspector()}>
            <PanelRight size={14} aria-hidden="true" />
          </button>
        }
        facts={[
          `${entries.length} dataset${entries.length === 1 ? '' : 's'} · ${formatBytes(runtime.datasets.registry.importedBytes())}`,
          `Last query ${query.state.status === 'done' || query.state.status === 'error' ? elapsedText(query.state.elapsedMs) : '–'}`,
          `Limit ${rowLimit.toLocaleString('en-US')} rows`,
        ]}
      />
      <Dialog open={detailsOpen} title="Operation details" onClose={() => setDetailsOpen(false)} returnFocus={detailsButton} wide focusTitle>
        <OperationDetails
          ops={ops}
          engine={engine.state}
          info={engine.info}
          profile={shownProfile}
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
      {caseLink.dialog}
      <SettingsDialog
        open={settingsOpen}
        theme={theme}
        onThemeChange={prefs.setTheme}
        onLayoutPreset={(p) => workspace.setLayout(LAYOUT_PRESETS[p])}
        onClose={closeSettings}
        returnFocus={settingsButton}
        history={studio.history}
        worksheets={studio.worksheets}
        announce={runtime.announcer.announce}
        keeper={studio.keeper}
        settings={settings}
        maxResultRows={runtime.profile.results.maxRows}
      />
      <ShortcutsDialog open={shortcutsOpen} onClose={closeShortcuts} returnFocus={shortcutsButton} platform={platform} />
      <CommandPalette open={ui.palette} commandsFor={commandsFor} onClose={closePalette} returnFocus={paletteReturn} />
    </div>
    </DialogSuspendContext.Provider>
    </SettingsContext.Provider>
    ) : null}
    <DemoDialog impact={impact} tour={impact?.tour ?? false} onCancel={cancelDemo} onConfirm={startDemo} returnFocus={demoReturnFocus} />
    </MotionRoot>
  );
}
