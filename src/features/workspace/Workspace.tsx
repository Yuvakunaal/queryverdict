import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MutableRefObject, type ReactNode } from 'react';
import { FolderPicker } from '../studio/FolderPicker';
import { Eraser, Save, Square, Stethoscope, Wand2 } from 'lucide-react';
import type { EngineRuntime } from '../../app/bootstrap';
import type { OutputView, QueryRequest, WorkspaceStore } from '../../stores/workspaceStore';
import { Button } from '../../ui/Button';
import { TabList } from '../../ui/Tabs';
import { useExplorer } from '../explorer/Explorer';
import { LANGUAGE_LABEL } from '../editor/editorTheme';
import { SqlEditor, type CursorPosition } from '../editor/SqlEditor';
import { EDITOR_PANEL_ID, EDITOR_TITLE_ID, Layout, NARROW_QUERY, OUTPUT_PANEL_ID, useMediaQuery } from './Layout';
import { detectPlatform, keyLabel, shortcutFor } from './shortcuts';
import { ResultsPanel } from '../results/ResultsPanel';
import { isActive, type QueryState } from '../../stores/queryStore';
import { splitStatements, targetOf } from '../../core/query/sqlText';
import { isAnalysisActive, type AnalysisState } from '../../stores/analysisStore';
import { VerdictPanel } from '../verdict/VerdictPanel';
import { answerFor } from '../verdict/answer';
import type { DemoStore } from '../../stores/demoStore';
import { DemoPanel } from '../demo/DemoPanel';
import { DemoGuide } from '../demo/DemoGuide';
import { RevenueGuide } from '../demo/RevenueGuide';
import { REVENUE_STEPS } from '../../demo/revenue';
import type { Walkthrough } from '../../app/walkthrough';
import { demoQuery } from '../../demo/demo';
import type { Studio } from '../../app/studio';
import { WorksheetTabs } from '../studio/WorksheetTabs';
import { EditorMenu } from '../studio/EditorMenu';
import { HistoryPanel, MessagesView, WorksheetsPanel } from '../studio/Panels';
import { ExecutionDetails } from '../studio/ExecutionDetails';
import { formatSql } from '../editor/formatSql';
import { useSettingsStore } from '../settings/context';
import { ChecksView } from '../checks/ChecksView';
import { ChecksTeaser } from '../checks/ChecksTeaser';
import { TraceDialog } from '../checks/TraceDialog';
import { measuredQuery } from '../../app/checksHandoff';
import type { ChecksStore } from '../../stores/checksStore';
import { TrapGallery } from '../practice/TrapGallery';
import { relocateData } from '../../app/relocate';
import type { Relocation } from '../../core/datasets/relocate';
import type { RowValues } from '../../core/insight/trace';
import '../../styles/checks.css';
import { Busy } from '../../ui/motion';

export const EDITOR_INPUT_ID = 'sql-editor-input';
const OUTPUT_VIEW_ID = 'ws-output-view';
const HINT_ID = 'sql-editor-hint';

type NarrowView = 'editor' | OutputView;

const OUTPUT_TABS: readonly { id: OutputView; label: string }[] = [
  { id: 'results', label: 'Results' },
  { id: 'chart', label: 'Chart' },
  { id: 'verdict', label: 'Verdict' },
  { id: 'checks', label: 'Checks' },
  { id: 'flow', label: 'Query Flow' },
  { id: 'dataset', label: 'Dataset' },
  { id: 'details', label: 'Execution Details' },
  { id: 'messages', label: 'Messages' },
];

/** Views supplied by the Studio's modules (chart, query flow, profiler, data quality rules). */
export interface StudioViews {
  chart?(state: QueryState): ReactNode;
  flow?(): ReactNode;
  profiler?(): ReactNode;
  rules?(): ReactNode;
  /** Controls at the end of the output tab bar (Export). */
  outputActions?(): ReactNode;
}

/**
 * Analyze (M09, P-132): the statement at the cursor, or the selection (the same SQL Run SQL
 * acts on), with the declared expectations, as one Verdict operation on the shared session queue
 * (UI_SPECIFICATION §4). Nothing is run. Used by the toolbar, the keyboard and Query Flow.
 */
export function analyzeTarget(runtime: Pick<EngineRuntime, 'analyses' | 'expectations' | 'announcer'>, workspace: WorkspaceStore): void {
  const sql = workspace.getSnapshot().sql;
  const target = targetOf(sql, workspace.selection());
  if (target.text === '') return runtime.announcer.announce(sql.trim() === '' ? NOT_CONNECTED.empty : NOT_CONNECTED.noStatement);
  workspace.request('analyze', target.text);
  runtime.analyses.analyze(target.text, runtime.expectations.values());
}

export const NOT_CONNECTED = {
  empty: 'The editor is empty. Write a query first.',
  noStatement: 'There is no statement at the cursor or in the selection (only comments or blank space). Put the cursor in a query, then analyze.',
} as const;

/**
 * Run SQL and Analyze chords belong to the editor only. On a focused button, Firefox treats
 * Cmd/Ctrl+Enter as activation, so a focused Analyze would run on "Run SQL" and vice versa.
 * Outside the editor these chords do nothing; plain Enter and Space still activate buttons.
 */
function blockActionChords(e: KeyboardEvent) {
  if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey)) return;
  if (e.target instanceof Element && e.target.closest('.cm-editor')) return; // the editor's own keymap
  e.preventDefault();
}

const visible = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && el.isConnected && el.getClientRects().length > 0;

export interface WorkspaceProps {
  readonly runtime: EngineRuntime;
  readonly workspace: WorkspaceStore;
  /** Set to a function that shows and focuses the editor (used by the skip link). */
  readonly focusEditorRef?: MutableRefObject<(() => void) | null>;
  /** The bundled demo (M13): its load state and the request to load it (which may ask first). */
  readonly demo: DemoStore;
  /** The revenue walkthrough (P-145). */
  readonly walkthrough: Walkthrough;
  readonly onLoadDemo: (opener: HTMLElement) => void;
  /** Worksheets, history, messages and the Studio's view state (P-126). */
  readonly studio: Studio;
  readonly views?: StudioViews;
  /** Shares the current report as a reproducible investigation (CaseLink, P-139). */
  readonly onShareInvestigation?: (opener: HTMLElement) => void;
}

export function Workspace({ runtime, workspace, focusEditorRef, demo, walkthrough, onLoadDemo, studio, views = {}, onShareInvestigation }: WorkspaceProps) {
  const ui = useSyncExternalStore(studio.ui.subscribe, studio.ui.getSnapshot);
  const sheets = useSyncExternalStore(studio.worksheets.subscribe, studio.worksheets.getSnapshot);
  const [renameId, setRenameId] = useState<string | null>(null);
  const clearRename = useCallback(() => setRenameId(null), []);
  const demoState = useSyncExternalStore(demo.subscribe, demo.getSnapshot);
  const datasetEntries = useSyncExternalStore(runtime.datasets.registry.subscribe, runtime.datasets.registry.getSnapshot);
  const demoPresent = datasetEntries.filter((e) => e.origin === 'demo' && e.state === 'ready').length >= 2;
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const query = useSyncExternalStore(runtime.queries.subscribe, runtime.queries.getSnapshot);
  const running = isActive(query.state);
  const analysis = useSyncExternalStore(runtime.analyses.subscribe, runtime.analyses.getSnapshot);
  const reportView = useSyncExternalStore(runtime.reports.subscribe, runtime.reports.getSnapshot);
  const engine = useSyncExternalStore(runtime.engine.subscribe, runtime.engine.getSnapshot);
  const analyzing = isAnalysisActive(analysis);
  // A failed or stopped engine refuses work; its actions are disabled and the recovery notice says why (PRD §5).
  const engineDown = engine.state.kind === 'failed' || engine.state.kind === 'disposed';
  const analyzeButton = useRef<HTMLButtonElement>(null);
  const verdictHeading = useRef<HTMLHeadingElement>(null);
  const wasAnalyzing = useRef(analyzing);
  // When an analysis ends its Cancel disappears; if it had focus, focus goes to Analyze when that is
  // on screen, otherwise (full view, narrow Verdict view) to the Verdict heading.
  useEffect(() => {
    if (wasAnalyzing.current && !analyzing && (document.activeElement === document.body || document.activeElement === null)) {
      const a = analyzeButton.current;
      if (a && a.getClientRects().length > 0) a.focus();
      else verdictHeading.current?.focus();
    }
    wasAnalyzing.current = analyzing;
  }, [analyzing]);
  // The report's currency follows the editor text and the declared expectations synchronously
  // (store subscriptions, before any render), so an edited query never shows a current report.
  useEffect(() => {
    const { reports, expectations } = runtime;
    const sync = () => {
      reports.setQueryText(workspace.getSnapshot().sql);
      reports.setExpectations(expectations.values());
    };
    sync();
    const offSql = workspace.subscribe(sync);
    const offExp = expectations.subscribe(sync);
    return () => {
      offSql();
      offExp();
    };
  }, [runtime, workspace]);
  // When a run ends, Cancel disappears; if it had focus, focus moves to Run SQL instead of the page.
  const runButton = useRef<HTMLButtonElement>(null);
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && (document.activeElement === document.body || document.activeElement === null)) {
      // The landing demo runs by itself (P-141): focus waits for its guide instead of an action the visitor did not use.
      const d = demo.getSnapshot();
      const touring = d.status === 'loaded' && d.tour === true && workspace.getSnapshot().sql === demoQuery(d.tables) && !document.querySelector('.demo-guide');
      if (touring) document.getElementById('workspace')?.focus();
      else runButton.current?.focus();
    }
    wasRunning.current = running;
  }, [running, demo, workspace]);
  // A shown result becomes historical once the editor text no longer matches its SQL.
  useEffect(() => runtime.queries.noteEditorText(state.sql), [runtime.queries, state.sql]);
  const narrow = useMediaQuery(NARROW_QUERY);
  const [narrowView, setNarrowView] = useState<NarrowView>('editor');
  const [cursor, setCursor] = useState<CursorPosition>({ line: 1, column: 1, selected: 0, from: 0, to: 0, head: 0 });
  // The editor's selection is kept on the store for Run SQL and Analyze (read in the action).
  const onCursor = useCallback((c: CursorPosition) => {
    workspace.setSelection(c);
    setCursor(c);
  }, [workspace]);
  const platform = useMemo(() => detectPlatform(), []);
  const runKeys = shortcutFor(platform, 'Run SQL');
  const analyzeKeys = shortcutFor(platform, 'Analyze');
  const narrowBase = useId();
  const outputBase = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const stackRef = useRef<HTMLDivElement>(null);
  const { announcer } = runtime;

  // Selecting a dataset shows the Dataset view (it reads the catalog only; no SQL runs).
  const onSelect = useCallback(() => {
    workspace.setOutput('dataset');
    setNarrowView('dataset');
  }, [workspace]);
  const openSql = useCallback((sql: string, name: string) => {
    studio.worksheets.create(name, sql);
    runtime.announcer.announce(`Opened the join in ${studio.worksheets.active().name}.sql. Run SQL when you are ready.`);
  }, [studio.worksheets, runtime.announcer]);
  const openPractice = useCallback(() => studio.ui.setPractice(true), [studio.ui]);
  const relocate = useCallback((r: Relocation) => relocateData(runtime, studio, r), [runtime, studio]);
  const explorer = useExplorer(runtime, { onSelect, onLoadDemo, folders: studio.folders, onOpenSql: openSql, onPractice: openPractice, onRelocate: relocate });
  // While nothing has been run, the Results view shows the demo's next steps once it is loaded,
  // or else the getting-started block.
  const demoPanel = <DemoPanel state={demoState} present={demoPresent} />;
  // Loading and failures are in the always-visible DemoNotice; this panel only lists next steps.
  const showDemoPanel = demoState.status === 'loaded' && demoState.example === 'applied' && demoPresent;

  const submit = useCallback(
    (kind: 'run' | 'analyze') => {
      const sql = workspace.getSnapshot().sql;
      // Run SQL and Analyze act on the same SQL (Snowflake-style, P-097, P-132): a selection's
      // statements, otherwise the statement at the cursor. Narrow screens keep the editor (and
      // focus) where it is; the status region reports the outcome.
      const target = targetOf(sql, workspace.selection());
      if (kind === 'run') {
        workspace.request(kind, sql);
        // An empty editor is reported as such (the runner refuses it with nothing run).
        const statements = target.statements.length || sql.trim() !== '' ? target.statements : [sql];
        return runtime.queries.run(statements, sql);
      }
      // Analyze (M09, P-132): that statement and the declared expectations.
      analyzeTarget(runtime, workspace);
    },
    [workspace, runtime],
  );
  // Query checks on the statement at the cursor (or the selection), like Analyze (P-140).
  const runChecks = useCallback(() => {
    const sql = workspace.getSnapshot().sql;
    const target = targetOf(sql, workspace.selection());
    if (target.text === '') return runtime.announcer.announce(sql.trim() === '' ? NOT_CONNECTED.empty : NOT_CONNECTED.noStatement);
    studio.checks?.check(target.text);
  }, [workspace, runtime.announcer, studio]);
  const traceOpener = useRef<HTMLElement | null>(null);
  const traceRow = useCallback((sql: string, row: number, values: RowValues, opener: HTMLElement) => {
    traceOpener.current = opener;
    studio.checks?.trace(sql, row, values);
  }, [studio]);
  const run = useCallback(() => submit('run'), [submit]);
  const analyze = useCallback(() => submit('analyze'), [submit]);

  useEffect(() => {
    if (!focusEditorRef) return;
    focusEditorRef.current = () => {
      setNarrowView('editor');
      // The editor panel may have been hidden on narrow screens; focus after it is shown.
      requestAnimationFrame(() => document.getElementById(EDITOR_INPUT_ID)?.focus());
    };
    return () => {
      focusEditorRef.current = null;
    };
  }, [focusEditorRef]);

  // Focus continuity across the 900 px breakpoint (Codex M05): the narrow view follows the pane
  // that held focus, and a focused control that disappears hands focus to its visible equivalent.
  const lastFocus = useRef<Element | null>(null);
  useEffect(() => {
    const track = (e: FocusEvent) => {
      lastFocus.current = e.target as Element;
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  const wasNarrow = useRef(narrow);
  useLayoutEffect(() => {
    if (wasNarrow.current === narrow) return;
    wasNarrow.current = narrow;
    const prev = lastFocus.current;
    const inOutput = !!prev?.closest(`#${OUTPUT_PANEL_ID}`) || !!prev?.closest('.output-bar');
    let view: NarrowView = narrowView;
    if (narrow) {
      view = inOutput ? workspace.getSnapshot().output : 'editor';
      setNarrowView(view);
    }
    const frame = requestAnimationFrame(() => {
      if (visible(document.activeElement) && document.activeElement !== document.body) return;
      const byId = (id: string) => document.getElementById(id);
      let target: Element | null = null;
      if (prev && visible(prev)) target = prev;
      else if (prev?.closest('.view-tabs')) target = view === 'editor' ? byId(EDITOR_INPUT_ID) : byId(`${outputBase}-tab-${workspace.getSnapshot().output}`);
      else if (prev?.closest('.output-bar')) target = byId(`${narrowBase}-tab-${workspace.getSnapshot().output}`);
      else if (prev?.closest('.drawer-toggle')) target = byId('datasets-heading');
      else if (prev?.closest('#datasets-panel')) target = document.querySelector('.drawer-toggle');
      else if (prev?.closest(`#${EDITOR_PANEL_ID}`)) target = byId(EDITOR_INPUT_ID);
      if (visible(target)) target.focus();
    });
    return () => cancelAnimationFrame(frame);
    // Runs on breakpoint changes only; the other values are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow]);

  // The landing page's demo (P-141): one view at a time on narrow screens, so show its evidence.
  const tourSeq = demoState.status === 'loaded' && demoState.tour && demoState.example === 'applied' ? demoState.seq : null;
  const [shownTour, setShownTour] = useState<number | null>(null);
  if (tourSeq !== null && tourSeq !== shownTour) {
    setShownTour(tourSeq);
    setNarrowView('verdict');
  }
  const [dismissedTour, setDismissedTour] = useState<number | null>(null);
  // The revenue walkthrough (P-145): each step opens on its result, on narrow screens too.
  const walk = useSyncExternalStore(walkthrough.subscribe, walkthrough.getSnapshot);
  const walkSeq = walk.status === 'open' ? walk.seq : null;
  const [shownWalk, setShownWalk] = useState<number | null>(null);
  if (walkSeq !== null && walkSeq !== shownWalk) {
    setShownWalk(walkSeq);
    setNarrowView('results');
  }
  const outputView: OutputView = narrow && narrowView !== 'editor' ? narrowView : state.output;
  // Narrow screens keep the editor and its trigger in view, so the latest action's notice is shown
  // beside the actions instead of in a hidden output view.
  const latest = [state.lastRun, state.lastAnalyze].filter((r): r is QueryRequest => r !== null).sort((a, b) => b.seq - a.seq)[0];
  const selectOutput = (v: OutputView) => {
    studio.handoff?.hold();
    workspace.setOutput(v);
    setNarrowView(v);
  };
  const selectNarrow = (v: NarrowView) => {
    studio.handoff?.hold();
    setNarrowView(v);
    if (v !== 'editor') workspace.setOutput(v);
  };

  // Full-width Verdict (UI_SPECIFICATION §5): wide screens only; narrow screens already show one
  // view at a time. Back to SQL returns to the editor with its selection kept (it stays mounted).
  const detailOpen = state.verdictDetail && !narrow;
  const openDetail = useCallback(() => {
    workspace.setVerdictDetail(true);
    requestAnimationFrame(() => verdictHeading.current?.focus());
  }, [workspace]);
  const backToSql = useCallback(() => {
    workspace.setVerdictDetail(false);
    requestAnimationFrame(() => document.getElementById(EDITOR_INPUT_ID)?.focus());
  }, [workspace]);
  const verdictPanel = (detail: boolean) => (
    <VerdictPanel
      view={reportView}
      analysis={analysis}
      engine={engine}
      expectations={runtime.expectations}
      analyzeKeys={keyLabel(analyzeKeys)}
      detail={detail}
      cancelHere={detail || narrow}
      {...(narrow ? {} : { onOpenDetail: openDetail })}
      onBack={backToSql}
      onCancel={() => runtime.analyses.cancel()}
      {...(onShareInvestigation ? { onShareInvestigation } : {})}
      announce={announcer.announce}
      headingRef={verdictHeading}
      execution={executionSummary(query.state)}
    />
  );

  // Shown above Query checks when the current Verdict could not measure that query's join.
  const unsupportedVerdict = () =>
    reportView.report && reportView.current && reportView.report.status === 'unsupported'
      ? { sql: reportView.report.identity.sqlText, headline: answerFor(reportView.report, true).headline, onOpen: () => selectOutput('verdict') }
      : null;

  const activeSheet = studio.worksheets.active();
  // Suggestions: every table in the session and its columns (from the catalog-reconciled registry).
  const schema = useMemo(
    () => datasetEntries.filter((e) => (e.state === 'ready' || e.state === 'changed') && e.columns?.length).map((e) => ({ relation: e.relation, ...(e.rowCount !== undefined && e.state === 'ready' ? { rows: e.rowCount } : {}), columns: e.columns ?? [] })),
    [datasetEntries],
  );
  const save = useCallback(() => {
    const r = studio.worksheets.save();
    announcer.announce(r.ok ? `Saved ${studio.worksheets.active().name}.sql in this browser.` : `Not saved: ${r.error}`);
  }, [studio.worksheets, announcer]);
  // Format SQL uses the keyword case chosen in Settings → Editor (v1.1).
  const settings = useSettingsStore();
  const format = useCallback(() => {
    const sql = workspace.getSnapshot().sql;
    if (sql.trim() === '') return announcer.announce(NOT_CONNECTED.empty);
    workspace.setSql(formatSql(sql, { keywordCase: settings.getSnapshot().keywordCase }));
    announcer.announce('SQL formatted. Undo in the editor restores the previous layout.');
  }, [workspace, announcer, settings]);
  const runAll = useCallback(() => {
    const sql = workspace.getSnapshot().sql;
    workspace.request('run', sql);
    const all = splitStatements(sql).map((x) => x.text);
    runtime.queries.run(all.length ? all : [sql], sql);
  }, [workspace, runtime.queries]);
  const execLabel =
    running ? (query.state.status === 'queued' ? 'Queued' : query.state.status === 'cancelling' ? 'Cancelling' : 'Running')
    : analyzing ? 'Analyzing'
    : query.state.status === 'done' ? 'Completed'
    : query.state.status === 'error' ? 'Error'
    : query.state.status === 'cancelled' ? 'Cancelled'
    : 'Ready';

  const editor = (
    <section className="panel editor-panel" aria-labelledby={EDITOR_TITLE_ID} onKeyDownCapture={blockActionChords}>
      <WorksheetTabs worksheets={studio.worksheets} announce={announcer.announce} renameId={renameId} onRenameDone={clearRename} />
      <div className="panel-bar st-toolbar">
        <h2 id={EDITOR_TITLE_ID} className="visually-hidden">
          Query
        </h2>
        <Button ref={runButton} className="btn-compact st-run" variant="primary" onClick={run} disabled={engineDown} aria-keyshortcuts={runKeys.aria} title={engineDown ? 'Unavailable: the engine is not running' : `Run SQL: the statement at the cursor, or the selection (${keyLabel(runKeys)})`}>
          <svg className="run-glyph" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
            <path d="M5.25 3.4c0-.86.94-1.39 1.67-.94l6.06 3.77c.69.43.69 1.43 0 1.86L6.92 11.86c-.73.45-1.67-.08-1.67-.94z" fill="currentColor" />
          </svg>
          Run SQL
        </Button>
        <Button ref={analyzeButton} className="btn-compact st-analyze" onClick={analyze} disabled={engineDown} aria-keyshortcuts={analyzeKeys.aria} title={engineDown ? 'Unavailable: the engine is not running' : `Analyze (${keyLabel(analyzeKeys)})`}>
          <Stethoscope size={14} aria-hidden="true" />
          Analyze
        </Button>
        {analyzing ? (
          <Button className="btn-compact" variant="destructive" onClick={() => runtime.analyses.cancel()} disabled={analysis.status === 'cancelling'}>
            {analysis.status === 'cancelling' ? 'Cancelling analysis…' : 'Cancel analysis'}
          </Button>
        ) : null}
        {running ? (
          <Button className="btn-compact" variant="destructive" onClick={() => runtime.queries.cancel()} disabled={query.state.status === 'cancelling'}>
            <Square size={12} aria-hidden="true" />
            {query.state.status === 'cancelling' ? 'Cancelling…' : 'Cancel'}
          </Button>
        ) : null}
        <span className="st-sep" aria-hidden="true" />
        <button type="button" className="st-icon-btn" aria-label="Format SQL" title="Format SQL" onClick={format}>
          <Wand2 size={16} aria-hidden="true" />
        </button>
        <button type="button" className="st-icon-btn" aria-label="Save worksheet" title="Save worksheet in this browser (Ctrl S)" aria-keyshortcuts="Control+S Meta+S" onClick={save}>
          <Save size={16} aria-hidden="true" />
        </button>
        <button type="button" className="st-icon-btn" aria-label="Clear editor" title="Clear editor (undo restores it)" onClick={() => {
          workspace.setSql('');
          announcer.announce('Editor cleared. Undo in the editor restores the text.');
        }}>
          <Eraser size={16} aria-hidden="true" />
        </button>
        <EditorMenu
          sql={state.sql}
          name={activeSheet.name}
          onRunAll={runAll}
          onRename={() => setRenameId(activeSheet.id)}
          announce={announcer.announce}
          disabled={engineDown}
        />
        <span className="st-spacer" />
        {studio.folders ? <FolderPicker folders={studio.folders} announce={announcer.announce} /> : null}
        <span className="st-exec" data-state={execLabel.toLowerCase()} aria-hidden="true">{execLabel}</span>
        <span className="lang-label">{LANGUAGE_LABEL}</span>
        <Button className="btn-small" variant="quiet" aria-pressed={state.wrap} onClick={() => workspace.setWrap(!state.wrap)}>
          Wrap lines
        </Button>
      </div>
      {narrow && latest ? (latest.kind === 'run' ? <QueryLine state={query.state} /> : latest.sql.trim() === '' ? <EmptyNote /> : <AnalysisLine state={analysis} view={reportView} checks={studio.checks} />) : null}
      <div className="editor-host">
        <SqlEditor
          key={sheets.activeId}
          value={state.sql}
          onChange={workspace.setSql}
          onRun={run}
          onAnalyze={analyze}
          ariaLabel={`SQL editor, ${activeSheet.name}.sql`}
          contentId={EDITOR_INPUT_ID}
          describedBy={HINT_ID}
          wrap={state.wrap}
          placeholderText="Write a SQL query"
          onCursor={onCursor}
          schema={schema}
        />
      </div>
      <div className="panel-foot">
        {/* Not shown (maintainer request, M13); kept as the editor's accessible description so screen
            readers still hear how to leave the editor and run. The Shortcuts dialog lists the same keys. */}
        <p id={HINT_ID} className="editor-hint visually-hidden">
          Tab leaves the editor · <kbd>{keyLabel(runKeys)}</kbd> runs the statement at the cursor, or the selection · <kbd>{keyLabel(analyzeKeys)}</kbd> Analyze
        </p>
        {/* The engine is downloaded when the workspace opens (P-141): show that something is happening. */}
        {engine.state.kind === 'starting' ? <Busy text="Starting the SQL engine in this tab…" /> : null}
        <p className="cursor-pos" aria-hidden="true">
          Ln {cursor.line}, Col {cursor.column}
          {cursor.selected ? ` (${cursor.selected} selected)` : ''}
        </p>
      </div>
    </section>
  );

  // Beside the revenue walkthrough while one of its statements is in the editor.
  const revenueGuide =
    walk.status === 'open' && state.sql === REVENUE_STEPS[walk.step].sql && (outputView === 'results' || outputView === 'checks')
      ? <RevenueGuide step={walk.step} query={query.state} checksShown={outputView === 'checks'} onStep={walkthrough.open} announce={runtime.announcer.announce} onChecks={() => selectOutput('checks')} onDismiss={() => {
          walkthrough.dismiss();
          requestAnimationFrame(() => document.getElementById(OUTPUT_VIEW_ID)?.focus());
        }} />
      : null;

  // Beside the example while its current Verdict is on screen; editing the query removes it.
  const guide =
    tourSeq !== null && tourSeq !== dismissedTour && demoPresent && demoState.status === 'loaded' && state.sql === demoQuery(demoState.tables) && reportView.current && reportView.report?.join?.stats && (outputView === 'results' || outputView === 'verdict' || outputView === 'checks')
      ? <DemoGuide join={reportView.report.join} view={outputView} onOpen={selectOutput} onDismiss={() => {
          setDismissedTour(tourSeq);
          requestAnimationFrame(() => document.getElementById(OUTPUT_VIEW_ID)?.focus());
        }} />
      : null;

  const labelTab = narrow ? `${narrowBase}-tab-${outputView}` : `${outputBase}-tab-${outputView}`;
  const output = (
    <section className="panel output-panel" aria-labelledby="output-heading" onKeyDownCapture={blockActionChords}>
      <h2 id="output-heading" className="visually-hidden">
        Output
      </h2>
      {narrow ? null : (
        <div className="panel-bar output-bar">
          <TabList
            label="Output"
            idBase={outputBase}
            tabs={OUTPUT_TABS.map((t) => ({ ...t, controls: OUTPUT_VIEW_ID }))}
            selected={state.output}
            onSelect={selectOutput}
          />
          {views.outputActions ? <div className="st-output-actions">{views.outputActions()}</div> : null}
        </div>
      )}
      {/* Focusable, so keyboard users can always move from the tab into its panel (APG Tabs). */}
      {/* Using the output (reading, scrolling, typing in it) keeps the view where it is (P-141). */}
      <div role="tabpanel" id={OUTPUT_VIEW_ID} aria-labelledby={labelTab} className="output-body" tabIndex={0} onPointerDownCapture={() => studio.handoff?.hold()} onKeyDownCapture={() => studio.handoff?.hold()} onWheelCapture={() => studio.handoff?.hold()}>
        {revenueGuide}
        {guide}
        {outputView === 'results' ? (
          <ResultsPanel state={query.state} getStarted={showDemoPanel ? demoPanel : explorer.getStarted} {...(studio.checks ? { onTrace: traceRow } : {})} />
        ) : outputView === 'verdict' ? (
          detailOpen ? null : (
            <>
              {studio.checks && !guide ? <ChecksTeaser store={studio.checks} editorSql={state.sql} onOpen={() => selectOutput('checks')} /> : null}
              {verdictPanel(false)}
            </>
          )
        ) : outputView === 'checks' ? (
          studio.checks ? <ChecksView store={studio.checks} editorSql={state.sql} engineReady={!engineDown} onCheck={runChecks} unsupportedVerdict={unsupportedVerdict()} /> : null
        ) : outputView === 'chart' ? (
          views.chart?.(query.state) ?? null
        ) : outputView === 'flow' ? (
          views.flow?.() ?? null
        ) : outputView === 'details' ? (
          <ExecutionDetails state={query.state} engine={engine} report={reportView} profile={runtime.profile} />
        ) : outputView === 'messages' ? (
          <MessagesView messages={studio.messages} />
        ) : (
          explorer.detail
        )}
      </div>
    </section>
  );

  const narrowBar = (
    <>
      {explorer.drawerToggle}
      <TabList
        label="Workspace view"
        idBase={narrowBase}
        className="view-tabs"
        tabs={[
          { id: 'editor' as NarrowView, label: 'Editor', controls: EDITOR_PANEL_ID },
          ...OUTPUT_TABS.map((t) => ({ id: t.id as NarrowView, label: t.label, controls: OUTPUT_VIEW_ID })),
        ]}
        selected={narrowView}
        onSelect={selectNarrow}
      />
    </>
  );

  // The sidebar shows the Explorer, Worksheets or History (or nothing: Ctrl B); narrow screens keep
  // the datasets drawer. Profiler and Data quality rules replace the editor area (it stays mounted).
  const sidebarActivity = ui.activity === 'worksheets' || ui.activity === 'history' ? ui.activity : 'explorer';
  const sidebar = narrow
    ? explorer.sidebar
    : !ui.sidebar
      ? null
      : sidebarActivity === 'worksheets'
        ? <WorksheetsPanel worksheets={studio.worksheets} announce={announcer.announce} />
        : sidebarActivity === 'history'
          ? <HistoryPanel history={studio.history} onOpen={(sql, name) => {
              studio.worksheets.create(name, sql);
              announcer.announce(`Opened the query in ${studio.worksheets.active().name}.sql.`);
            }} />
          : explorer.sidebar;
  const centerView = ui.activity === 'profiler' ? (views.profiler?.() ?? null) : ui.activity === 'rules' ? (views.rules?.() ?? null) : null;

  return (
    <>
      <Layout
        narrow={narrow}
        sidebar={sidebar}
        narrowBar={narrowBar}
        editor={editor}
        output={output}
        showEditor={narrowView === 'editor'}
        editorTabId={`${narrowBase}-tab-editor`}
        layout={state.layout}
        onLayout={workspace.setLayout}
        rootRef={rootRef}
        stackRef={stackRef}
        {...(centerView ? { detail: centerView, detailOnNarrow: true } : detailOpen ? { detail: <section className="panel verdict-detail" aria-label="Verdict detail">{verdictPanel(true)}</section> } : {})}
      />
      {explorer.dialog}
      {studio.checks ? <TraceDialog store={studio.checks} returnFocus={traceOpener} /> : null}
      <TrapGallery runtime={runtime} studio={studio} workspace={workspace} />
    </>
  );
}

/** The Verdict's Execution cell: what Run SQL last did (never an answer about correctness). */
function executionSummary(s: QueryState): { state: string; detail?: string } {
  switch (s.status) {
    case 'idle': return { state: 'Not run', detail: 'Analyze does not run the query. Run SQL shows its rows.' };
    case 'queued': case 'running': case 'cancelling': return { state: 'Running…' };
    case 'done': return { state: `${s.run.statement === 'select' ? 'SQL executed' : 'Statement executed'}${s.run.result ? ` · ${s.run.result.rows.length.toLocaleString('en-US')} rows` : ''}${s.historical ? ' · earlier result' : ''}` };
    case 'error': return { state: 'Query failed', detail: s.message.split('\n')[0] ?? '' };
    default: return { state: s.status === 'cancelled' ? 'Cancelled' : s.status === 'refused' ? 'Not run' : 'Stale', detail: s.message };
  }
}

function EmptyNote() {
  return (
    <div className="output-note inline-note" data-tone="neutral">
      <p className="output-note-title">Nothing to analyze</p>
      <p>{NOT_CONNECTED.empty}</p>
    </div>
  );
}

const NO_SUBSCRIPTION = () => () => undefined;

/** Narrow screens: the latest Analyze outcome in one line beside the actions (the report is in Verdict). */
function AnalysisLine({ state, view, checks }: { state: AnalysisState; view: import('../../stores/reportStore').ReportView; checks: ChecksStore | null }) {
  const run = useSyncExternalStore(checks?.subscribe ?? NO_SUBSCRIPTION, () => checks?.getSnapshot().run ?? null);
  const counted = view.report?.status === 'unsupported' && view.current && run?.status === 'done' && run.report.sqlText === view.report.identity.sqlText && measuredQuery(run.report);
  const text =
    state.status === 'idle' ? null
    : state.status === 'queued' ? 'Queued for analysis'
    : state.status === 'analyzing' ? 'Analyzing…'
    : state.status === 'cancelling' ? 'Cancelling analysis…'
    : view.report && view.report.id === state.reportId
      ? `Verdict: ${answerFor(view.report, view.current, view.historicalReason).headline} ${counted ? 'Query checks counted the whole query: open Checks.' : 'Open Verdict for details.'}`
    : 'Analysis finished · open Verdict to see it';
  if (!text) return null;
  return (
    <div className="output-note inline-note" data-tone="neutral">
      <p>{text}</p>
    </div>
  );
}

/** Narrow screens: the latest Run SQL outcome in one line beside the actions (the grid is in Results). */
function QueryLine({ state }: { state: QueryState }) {
  const text =
    state.status === 'idle' ? null
    : state.status === 'queued' ? 'Queued'
    : state.status === 'running' ? 'Running SQL…'
    : state.status === 'cancelling' ? 'Cancelling…'
    : state.status === 'done' ? `${state.run.statement === 'select' ? 'SQL executed' : 'Statement executed'} · ${state.run.result ? `${state.run.result.rows.length.toLocaleString('en-US')} rows` : state.run.affectedRows !== undefined ? `${state.run.affectedRows} rows affected` : 'no result set'} · open Results to see it`
    : state.message;
  if (!text) return null;
  return (
    <div className="output-note inline-note" data-tone="neutral">
      <p>{text}</p>
    </div>
  );
}
