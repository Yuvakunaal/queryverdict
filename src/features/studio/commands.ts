// The command palette's commands (P-126). Each runs exactly what its visible control does: query
// actions press the toolbar's own buttons, so the palette can never take a path the UI does not.
import type { EngineRuntime } from '../../app/bootstrap';
import type { Activity, Studio } from '../../app/studio';
import type { DatasetEntry } from '../../core/datasets/types';
import { quoteIdent } from '../../core/datasets/naming';
import type { OutputView, WorkspaceStore } from '../../stores/workspaceStore';
import type { Platform } from '../workspace/shortcuts';
import type { Command } from './CommandPalette';

export interface CommandDeps {
  readonly runtime: EngineRuntime;
  readonly workspace: WorkspaceStore;
  readonly studio: Studio;
  readonly entries: readonly DatasetEntry[];
  readonly platform: Platform;
  openSettings(): void;
  openShortcuts(): void;
  toggleTheme(): void;
  focusEditor(): void;
  onActivity(a: Activity): void;
  requestDemo(): void;
  goLanding(): void;
}

/** Presses a visible control (after the palette has closed); does nothing if it is not on screen. */
export function press(selector: string): boolean {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el || el.getClientRects().length === 0 || (el as HTMLButtonElement).disabled) return false;
  el.click();
  return true;
}

export function buildCommands(d: CommandDeps): Command[] {
  const mod = d.platform === 'apple' ? '⌘' : 'Ctrl';
  const engineDown = (() => {
    const k = d.runtime.engine.getSnapshot().state.kind;
    return k === 'failed' || k === 'disposed' ? 'The engine is not running' : undefined;
  })();
  const output = (v: OutputView) => () => {
    if (d.studio.ui.getSnapshot().activity === 'profiler' || d.studio.ui.getSnapshot().activity === 'rules') d.studio.ui.setActivity('explorer');
    d.workspace.setVerdictDetail(false);
    d.workspace.setOutput(v);
  };
  const toEditor = () => {
    const a = d.studio.ui.getSnapshot().activity;
    if (a === 'profiler' || a === 'rules') d.studio.ui.setActivity('explorer');
  };
  const list: Command[] = [
    { id: 'run', group: 'Query', label: 'Run SQL (statement at the cursor, or the selection)', keys: `${mod} Enter`, ...(engineDown ? { disabled: engineDown } : {}), run: () => { toEditor(); requestAnimationFrame(() => press('.st-run')); } },
    { id: 'analyze', group: 'Query', label: 'Analyze the query', keys: `${mod} Shift Enter`, ...(engineDown ? { disabled: engineDown } : {}), run: () => { toEditor(); requestAnimationFrame(() => press('.st-analyze')); } },
    { id: 'format', group: 'Query', label: 'Format SQL', run: () => { toEditor(); requestAnimationFrame(() => press('[aria-label="Format SQL"]')); } },
    { id: 'save', group: 'Query', label: 'Save worksheet in this browser', keys: `${mod} S`, run: () => {
      const r = d.studio.worksheets.save();
      d.runtime.announcer.announce(r.ok ? `Saved ${d.studio.worksheets.active().name}.sql in this browser.` : `Not saved: ${r.error}`);
    } },
    { id: 'new', group: 'Query', label: 'New worksheet', run: () => {
      toEditor();
      d.studio.worksheets.create();
      d.runtime.announcer.announce(`Opened ${d.studio.worksheets.active().name}.sql.`);
      d.focusEditor();
    } },
    { id: 'focus-editor', group: 'Query', label: 'Go to the SQL editor', run: () => { toEditor(); d.focusEditor(); } },
    { id: 'v-explorer', group: 'Navigate', label: 'Open Explorer', keys: `${mod} B`, run: () => d.onActivity('explorer') },
    { id: 'v-worksheets', group: 'Navigate', label: 'Open Worksheets', run: () => d.onActivity('worksheets') },
    { id: 'v-history', group: 'Navigate', label: 'Open History', run: () => d.onActivity('history') },
    { id: 'v-profiler', group: 'Navigate', label: 'Open Profiler', run: () => d.onActivity('profiler') },
    { id: 'v-rules', group: 'Navigate', label: 'Open Data quality rules', run: () => d.onActivity('rules') },
    { id: 'o-results', group: 'Navigate', label: 'Show Results', run: output('results') },
    { id: 'o-chart', group: 'Navigate', label: 'Show Chart', run: output('chart') },
    { id: 'o-verdict', group: 'Navigate', label: 'Show Verdict', run: output('verdict') },
    { id: 'o-checks', group: 'Navigate', label: 'Show Query Checks', run: output('checks') },
    { id: 'o-flow', group: 'Navigate', label: 'Show Query Flow', run: output('flow') },
    { id: 'o-details', group: 'Navigate', label: 'Show Execution Details', run: output('details') },
    { id: 'o-messages', group: 'Navigate', label: 'Show Messages', run: output('messages') },
    { id: 'sidebar', group: 'Navigate', label: 'Toggle sidebar', keys: `${mod} B`, run: () => d.studio.ui.toggleSidebar() },
    { id: 'inspector', group: 'Navigate', label: 'Toggle inspector', keys: `${mod} Alt I`, run: () => d.studio.ui.toggleInspector() },
    { id: 'landing', group: 'Navigate', label: 'Go to the QueryVerdict home page', run: d.goLanding },
    { id: 'import', group: 'Data', label: 'Import CSV, TSV, JSON, NDJSON or Parquet files', ...(engineDown ? { disabled: engineDown } : {}), run: () => {
      d.onActivity('explorer');
      if (!d.studio.ui.getSnapshot().sidebar) d.studio.ui.toggleSidebar(true);
      requestAnimationFrame(() => press('#datasets-panel .sidebar-head button'));
    } },
    { id: 'demo', group: 'Data', label: 'Load the demo (orders and customers)', run: d.requestDemo },
    { id: 'practice', group: 'Data', label: 'Open practice traps (common mistakes on sample data)', run: () => d.studio.ui.setPractice(true) },
    ...d.entries.filter((e) => e.state === 'ready' || e.state === 'changed').map((e): Command => ({
      id: `preview-${e.origin}-${e.relation}`,
      group: 'Data',
      label: `Query ${e.relation} (first 100 rows) in a new worksheet`,
      ...(engineDown ? { disabled: engineDown } : {}),
      run: () => {
        toEditor();
        d.studio.worksheets.create(`preview_${e.relation}`, `SELECT * FROM ${quoteIdent(e.relation)} LIMIT 100;`);
        requestAnimationFrame(() => requestAnimationFrame(() => press('.st-run')));
      },
    })),
    { id: 'theme', group: 'Workspace', label: 'Toggle light and dark theme', run: d.toggleTheme },
    { id: 'settings', group: 'Workspace', label: 'Open settings', run: d.openSettings },
    { id: 'shortcuts', group: 'Workspace', label: 'Show keyboard shortcuts', run: d.openShortcuts },
  ];
  return list;
}
