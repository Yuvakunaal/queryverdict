// Applies settings that live outside React (v1.1): Run SQL's row limit on the runtime, and, when
// changed in Settings, the wrap default and the sidebar and inspector start-up choices on the open
// workspace too, so every change is visible at once. Start-up values themselves are passed where
// the stores are created (main.tsx, harness/main.tsx): see startupOptions().
import type { EngineRuntime } from './bootstrap';
import type { StudioUi, StudioUiStore } from './studio';
import type { Settings, SettingsStore } from '../stores/settingsStore';
import type { WorkspaceStore } from '../stores/workspaceStore';
import { WORKSPACE_HASH } from '../stores/navigation';

/** Narrower windows start without the inspector, so the editor and results get its width (P-141). */
export const INSPECTOR_AUTO_MIN_PX = 1440;

const windowWidth = () => (typeof window === 'undefined' ? Number.POSITIVE_INFINITY : window.innerWidth);

/** Whether the inspector is open under this choice in a window of this width. */
export const inspectorShown = (choice: Settings['showInspector'], width = windowWidth()): boolean => (choice === 'auto' ? width >= INSPECTOR_AUTO_MIN_PX : choice);

/** Initial values for the stores created at page start. */
export function startupOptions(s: Settings, width = windowWidth()): { workspace: { wrap: boolean; tallOutput: boolean }; ui: Partial<StudioUi> } {
  return { workspace: { wrap: s.wrapByDefault, tallOutput: s.tallOutputOnAnalyze }, ui: { sidebar: s.showSidebar, inspector: inspectorShown(s.showInspector, width) } };
}

/**
 * The hash to open when the address names no view: the workspace when Start on is Workspace.
 * An explicit hash (#/, #/docs, #/workspace) always wins, so this returns null for it.
 */
export function startHash(hash: string, s: Settings): string | null {
  return (hash === '' || hash === '#') && s.startView === 'workspace' ? WORKSPACE_HASH : null;
}

/** Accent colour and animations off are root attributes the stylesheet reads (cobalt and motion are the stylesheet's own). */
export function applyAppearance(s: Pick<Settings, 'accent' | 'motion'>, root: { dataset: DOMStringMap } | null = typeof document === 'undefined' ? null : document.documentElement): void {
  if (!root) return;
  if (s.accent === 'cobalt') delete root.dataset.accent;
  else root.dataset.accent = s.accent;
  if (s.motion === 'off') root.dataset.motion = 'off';
  else delete root.dataset.motion;
}

/** Connects the settings to the runtime and the open workspace; returns a function that disconnects. */
export function connectSettings(settings: SettingsStore, targets: { runtime: Pick<EngineRuntime, 'setResultRows'>; workspace?: Pick<WorkspaceStore, 'setWrap' | 'setTallOutput'>; ui?: Pick<StudioUiStore, 'toggleSidebar' | 'toggleInspector'> }): () => void {
  let prev = settings.getSnapshot();
  targets.runtime.setResultRows(prev.resultRows);
  applyAppearance(prev);
  return settings.subscribe(() => {
    const s = settings.getSnapshot();
    if (s.resultRows !== prev.resultRows) targets.runtime.setResultRows(s.resultRows);
    if (s.accent !== prev.accent || s.motion !== prev.motion) applyAppearance(s);
    if (s.wrapByDefault !== prev.wrapByDefault) targets.workspace?.setWrap(s.wrapByDefault);
    if (s.showSidebar !== prev.showSidebar) targets.ui?.toggleSidebar(s.showSidebar);
    if (s.showInspector !== prev.showInspector) targets.ui?.toggleInspector(inspectorShown(s.showInspector));
    if (s.tallOutputOnAnalyze !== prev.tallOutputOnAnalyze) targets.workspace?.setTallOutput(s.tallOutputOnAnalyze);
    prev = s;
  });
}
