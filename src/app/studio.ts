// The Studio layer (P-126): worksheets, query history, the message log and the Studio's own view
// state (activity, sidebar, inspector, selection), created once per page beside the engine
// runtime, plus the wiring that connects them to the existing stores. Nothing here runs SQL.
import type { EngineRuntime } from './bootstrap';
import { createCaseStore, type CaseStore } from '../stores/caseStore';
import { DEFAULT_SCHEMA, folderLabel } from '../core/query/folderGuard';
import { createFolderStore, type FolderStore } from '../stores/folderStore';
import { answerFor } from '../features/verdict/answer';
import { createStore, type Store } from '../stores/createStore';
import { createHistoryStore, type HistoryStatus, type HistoryStore } from '../stores/historyStore';
import { createMessageStore, levelOf, type MessageStore } from '../stores/messageStore';
import { createWorksheetStore, type WorksheetStorage, type WorksheetStore } from '../stores/worksheetStore';
import type { WorkspaceStore } from '../stores/workspaceStore';
import { createProfilerStore, type ProfilerStore } from '../stores/profilerStore';
import { createChecksStore, type ChecksStore } from '../stores/checksStore';
import { createChecksHandoff, type ChecksHandoff } from './checksHandoff';
import { createQualityStore, type QualityStore } from '../stores/qualityStore';
import { createDatasetKeeper, type DatasetKeeper } from '../stores/datasetKeeper';
import type { DemoStore } from '../stores/demoStore';

export type Activity = 'explorer' | 'worksheets' | 'profiler' | 'verdict' | 'flow' | 'rules' | 'history';

export type Selection =
  | { readonly kind: 'column'; readonly dataset: string; readonly column: string }
  | { readonly kind: 'node'; readonly id: string }
  | null;

export interface StudioUi {
  readonly activity: Activity;
  readonly sidebar: boolean;
  readonly inspector: boolean;
  readonly selection: Selection;
  readonly palette: boolean;
  /** The dataset shown in the Profiler (choosing one starts no work). */
  readonly profilerDataset: string | null;
  /** The practice trap gallery is open (P-140). */
  readonly practice: boolean;
}

export interface StudioUiStore extends Store<StudioUi> {
  setActivity(a: Activity): void;
  toggleSidebar(on?: boolean): void;
  toggleInspector(on?: boolean): void;
  select(s: Selection): void;
  setPalette(open: boolean): void;
  setProfilerDataset(relation: string | null): void;
  setPractice(open: boolean): void;
}

export function createStudioUi(initial: Partial<StudioUi> = {}): StudioUiStore {
  const store = createStore<StudioUi>({ activity: 'explorer', sidebar: true, inspector: true, selection: null, palette: false, profilerDataset: null, practice: false, ...initial });
  const patch = (p: Partial<StudioUi>) => store.set({ ...store.getSnapshot(), ...p });
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setActivity(activity) {
      const s = store.getSnapshot();
      // The sidebar views toggle the sidebar when chosen again (as in an editor's activity bar).
      const sidebarView = activity === 'explorer' || activity === 'worksheets' || activity === 'history';
      if (sidebarView && s.activity === activity) patch({ sidebar: !s.sidebar });
      else patch({ activity, ...(sidebarView ? { sidebar: true } : {}) });
    },
    toggleSidebar: (on) => patch({ sidebar: on ?? !store.getSnapshot().sidebar }),
    toggleInspector: (on) => patch({ inspector: on ?? !store.getSnapshot().inspector }),
    select: (selection) => patch({ selection, ...(selection ? { inspector: true } : {}) }),
    setPalette: (palette) => patch({ palette }),
    setProfilerDataset: (profilerDataset) => patch({ profilerDataset }),
    setPractice: (practice) => patch({ practice }),
  };
}

export interface Studio {
  readonly worksheets: WorksheetStore;
  readonly history: HistoryStore;
  readonly messages: MessageStore;
  readonly ui: StudioUiStore;
  /** Column profiler and data quality rules, created by connectStudio (they need the engine session). */
  profiler: ProfilerStore | null;
  quality: QualityStore | null;
  /** Query checks and row tracing (P-140). */
  checks: ChecksStore | null;
  /** Moves to the Checks tab when Verdict measured no join and the checks did (P-141). */
  handoff: ChecksHandoff | null;
  /** Opt-in copies of imported datasets kept across reloads (P-129); null without storage. */
  keeper: DatasetKeeper | null;
  /** Folders and the active one (P-136), created by connectStudio before the engine starts work. */
  folders: FolderStore | null;
  /** CaseLink: the incoming case (viewer) and the opened one (P-139). */
  readonly cases: CaseStore;
}

export function createStudio(storage: WorksheetStorage | null, ui: Partial<StudioUi> = {}): Studio {
  return { worksheets: createWorksheetStore(storage), history: createHistoryStore(storage), messages: createMessageStore(), ui: createStudioUi(ui), profiler: null, quality: null, checks: null, handoff: null, keeper: null, folders: null, cases: createCaseStore() };
}

/**
 * Connects the Studio to the runtime and the workspace buffer:
 * - the active worksheet's text IS the workspace query buffer (both directions);
 * - each settled Run SQL and Analyze is recorded in the history and the message log;
 * - every status announcement is also written to the message log.
 * Returns a function that removes every subscription.
 */
export function connectStudio(runtime: EngineRuntime, workspace: WorkspaceStore, studio: Studio, keep?: { demo: DemoStore; storage: WorksheetStorage | null }): () => void {
  const { worksheets, history, messages } = studio;
  // One profiler and one rules store per session (each run or check is an operation on its queue).
  if (runtime.session) {
    // Folders first: the session applies them before its first operation (P-136).
    studio.folders ??= createFolderStore(runtime.session, keep?.storage ?? null);
    studio.profiler ??= createProfilerStore(runtime.session, runtime.profile);
    studio.checks ??= createChecksStore(runtime.session, runtime.profile);
    studio.handoff ??= createChecksHandoff({ workspace, checks: studio.checks, announce: runtime.announcer.announce });
    studio.quality ??= createQualityStore({
      session: runtime.session, profile: runtime.profile, datasets: () => runtime.datasets.registry.getSnapshot(),
      folder: () => ({ active: runtime.session?.activeFolder ?? DEFAULT_SCHEMA, label: (n: string) => folderLabel(n) }),
    });
    if (keep) {
      studio.keeper ??= createDatasetKeeper({
        registry: runtime.datasets.registry,
        importer: runtime.datasets.importer,
        session: runtime.session,
        announce: runtime.announcer.announce,
        restoreDemo: () => keep.demo.restoreTables(),
        storage: keep.storage,
      });
    }
  }
  let activeId = worksheets.getSnapshot().activeId;
  if (workspace.getSnapshot().sql !== worksheets.active().sql) workspace.setSql(worksheets.active().sql);
  const offWorkspace = workspace.subscribe(() => worksheets.setActiveSql(workspace.getSnapshot().sql));
  const offWorksheets = worksheets.subscribe(() => {
    const s = worksheets.getSnapshot();
    if (s.activeId !== activeId) {
      activeId = s.activeId;
      workspace.setSql(worksheets.active().sql);
    }
  });

  // A new Run SQL or Analyze never waits behind background checks: they are stopped (the Checks
  // tab says so and offers to check again).
  let lastRequest = Math.max(workspace.getSnapshot().lastAnalyze?.seq ?? -1, workspace.getSnapshot().lastRun?.seq ?? -1);
  const offChecks = workspace.subscribe(() => {
    const s = workspace.getSnapshot();
    const seq = Math.max(s.lastAnalyze?.seq ?? -1, s.lastRun?.seq ?? -1);
    if (seq === lastRequest) return;
    lastRequest = seq;
    studio.checks?.supersede();
  });

  // Profile outcomes go to the one status region (P-082), like every other operation.
  const seenProfile = new Map<string, string>();
  const offProfiler = studio.profiler
    ? studio.profiler.subscribe(() => {
        const slots = studio.profiler?.getSnapshot().slots;
        if (!slots) return;
        for (const [relation, slot] of slots) {
          const key = slot.run.status === 'idle' ? `done:${slot.profile?.profiledAt ?? ''}` : slot.run.status === 'running' ? '' : `${slot.run.status}:${slot.run.message}`;
          if (!key || seenProfile.get(relation) === key) continue;
          seenProfile.set(relation, key);
          if (slot.run.status === 'idle' && slot.profile) {
            const p = slot.profile;
            runtime.announcer.announce(`Profiled ${relation}: ${p.rows} rows, ${p.columnCount} columns.`);
          } else if (slot.run.status === 'error' || slot.run.status === 'cancelled') {
            runtime.announcer.announce(`Profile of ${relation} ${slot.run.status === 'cancelled' ? 'cancelled' : 'failed'}: ${slot.run.message}`);
          }
        }
      })
    : () => undefined;

  // Run SQL outcomes.
  let lastRun = -1;
  const offQueries = runtime.queries.subscribe(() => {
    const s = runtime.queries.getSnapshot().state;
    if (s.status === 'idle' || s.status === 'queued' || s.status === 'running' || s.status === 'cancelling' || s.seq === lastRun) return;
    lastRun = s.seq;
    const worksheet = worksheets.active().name;
    const status: HistoryStatus = s.status === 'done' ? 'completed' : s.status;
    const rows = s.status === 'done' ? (s.run.result ? String(s.run.result.rows.length) : s.run.affectedRows) : undefined;
    const summary = s.status === 'done' ? undefined : s.message;
    const elapsedMs = s.status === 'done' || s.status === 'error' ? s.elapsedMs : undefined;
    history.add({ kind: 'run', sql: s.sql, status, worksheet, ...(rows !== undefined ? { rows } : {}), ...(summary ? { summary } : {}), ...(elapsedMs !== undefined ? { elapsedMs } : {}) });
  });

  // Analyze outcomes (the report's headline).
  let lastAnalysis = -1;
  const offAnalyses = runtime.analyses.subscribe(() => {
    const s = runtime.analyses.getSnapshot();
    if (s.status !== 'settled' || s.seq === lastAnalysis) return;
    lastAnalysis = s.seq;
    const view = runtime.reports.getSnapshot();
    const report = view.report && view.report.id === s.reportId ? view.report : null;
    const status: HistoryStatus = s.terminal.status === 'ok' ? 'completed' : s.terminal.status === 'error' ? 'error' : s.terminal.status === 'cancelled' ? 'cancelled' : s.terminal.status === 'refused' ? 'refused' : 'stale';
    const summary = report ? answerFor(report, view.current, view.historicalReason).headline : s.terminal.status === 'error' ? s.terminal.message : s.terminal.status === 'refused' ? s.terminal.reason : undefined;
    history.add({ kind: 'analyze', sql: s.sql, status, worksheet: worksheets.active().name, ...(summary ? { summary } : {}) });
    // A finished Verdict is followed by Query checks on the same SQL (P-140). Nothing more runs
    // after a cancelled, stale, failed or limit-stopped analysis; an unsupported join still gets the
    // whole-query checks, and their results are brought forward (P-141). Otherwise they are not
    // announced, so the Verdict's outcome stays in the status.
    if (s.terminal.status === 'ok' && report && !['cancelled', 'stale', 'budget-exhausted', 'query-failed'].includes(report.status)) {
      if (report.status === 'unsupported') studio.handoff?.expect(s.sql, answerFor(report, view.current, view.historicalReason).headline);
      studio.checks?.check(s.sql);
    }
  });

  // The status region's announcements, with a time and a level.
  let lastSeq = runtime.announcer.getSnapshot()?.seq ?? -1;
  const first = runtime.announcer.getSnapshot();
  if (first) messages.log(levelOf(first.message), first.message);
  const offAnnouncer = runtime.announcer.subscribe(() => {
    const a = runtime.announcer.getSnapshot();
    if (!a || a.seq === lastSeq) return;
    lastSeq = a.seq;
    messages.log(levelOf(a.message), a.message);
  });

  return () => {
    offProfiler();
    offChecks();
    studio.handoff?.dispose();
    studio.checks?.dispose();
    studio.profiler?.dispose();
    studio.quality?.dispose();
    studio.keeper?.dispose();
    offWorkspace();
    offWorksheets();
    offQueries();
    offAnalyses();
    offAnnouncer();
  };
}
