// Settings (v1.1): defaults that reproduce the earlier behaviour, persistence of changed values
// only, validation of every stored and written value, blocked or failing storage, the row-limit
// clamp, the start view, and the wiring that applies settings outside React.
import { describe, expect, it, vi } from 'vitest';
import { applyAppearance, connectSettings, startHash, startupOptions, INSPECTOR_AUTO_MIN_PX, inspectorShown } from '../../../src/app/connectSettings';
import { createSettingsStore, DEFAULTS, effectiveResultRows, isValidSetting, readSettings, sanitizeSettings, SETTINGS_STORAGE_KEY, type Settings } from '../../../src/stores/settingsStore';
import type { WorksheetStorage } from '../../../src/stores/worksheetStore';

function memory(initial: Record<string, string> = {}): WorksheetStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}
const blocked: WorksheetStorage = {
  getItem: () => { throw new Error('SecurityError'); },
  setItem: () => { throw new Error('QuotaExceededError'); },
  removeItem: () => { throw new Error('SecurityError'); },
};

describe('settings defaults', () => {
  it('reproduce the behaviour before settings existed', () => {
    expect(DEFAULTS).toEqual({
      editorFontSize: 14,
      lineNumbers: true,
      wrapByDefault: false,
      suggestions: true,
      keywordCase: 'upper',
      density: 'comfortable',
      nullDisplay: 'NULL',
      thousandsSeparators: false,
      resultRows: 1000,
      exportFormat: 'csv',
      exportHeader: true,
      confirmCloseUnsaved: true,
      startView: 'landing',
      showSidebar: true,
      showInspector: 'auto',
      tallOutputOnAnalyze: true,
      accent: 'cobalt',
      stripedRows: false,
      motion: 'system',
    });
    expect(Object.isFrozen(DEFAULTS)).toBe(true);
  });
  it('are used without storage, with an empty storage, and nothing is written until a change', () => {
    expect(createSettingsStore(null).getSnapshot()).toEqual(DEFAULTS);
    const storage = memory();
    expect(createSettingsStore(storage).getSnapshot()).toEqual(DEFAULTS);
    expect(storage.data.size).toBe(0);
  });
});

describe('settings persistence', () => {
  it('stores only the values that differ from the defaults, as { version: 1, … }', () => {
    const storage = memory();
    const s = createSettingsStore(storage);
    expect(s.set('editorFontSize', 16)).toBe(true);
    expect(s.set('exportFormat', 'tsv')).toBe(true);
    expect(JSON.parse(storage.data.get(SETTINGS_STORAGE_KEY) ?? '{}')).toEqual({ version: 1, editorFontSize: 16, exportFormat: 'tsv' });
    expect(createSettingsStore(storage).getSnapshot()).toEqual({ ...DEFAULTS, editorFontSize: 16, exportFormat: 'tsv' });
  });
  it('removes the key when every value is back to its default (set or reset)', () => {
    const storage = memory();
    const s = createSettingsStore(storage);
    s.set('lineNumbers', false);
    s.set('lineNumbers', true);
    expect(storage.data.has(SETTINGS_STORAGE_KEY)).toBe(false);
    s.set('density', 'compact');
    s.set('startView', 'workspace');
    s.reset();
    expect(s.getSnapshot()).toEqual(DEFAULTS);
    expect(storage.data.has(SETTINGS_STORAGE_KEY)).toBe(false);
  });
  it('notifies subscribers only on a real change', () => {
    const s = createSettingsStore(null);
    const l = vi.fn();
    s.subscribe(l);
    s.set('nullDisplay', 'NULL');
    expect(l).not.toHaveBeenCalled();
    s.set('nullDisplay', '∅');
    expect(l).toHaveBeenCalledTimes(1);
  });
});

describe('settings validation', () => {
  it('ignores invalid values on write', () => {
    const s = createSettingsStore(null);
    const bad: [keyof Settings, unknown][] = [
      ['editorFontSize', 11], ['editorFontSize', 21], ['editorFontSize', 14.5], ['editorFontSize', '16'],
      ['lineNumbers', 'yes'], ['keywordCase', 'UPPER'], ['density', 'cosy'], ['nullDisplay', 'NIL'],
      ['resultRows', 2000], ['resultRows', '100'], ['exportFormat', 'xlsx'], ['startView', 'docs'], ['showSidebar', 1],
      ['showInspector', 'yes'], ['showInspector', 1], ['tallOutputOnAnalyze', 'auto'],
    ];
    for (const [k, v] of bad) {
      expect(isValidSetting(k, v)).toBe(false);
      expect(s.set(k, v as never)).toBe(false);
    }
    expect(s.getSnapshot()).toEqual(DEFAULTS);
    expect(s.set('editorFontSize', 12)).toBe(true);
    expect(s.set('editorFontSize', 20)).toBe(true);
  });
  it('falls back to the default for each bad stored value, keeping the good ones', () => {
    const storage = memory({ [SETTINGS_STORAGE_KEY]: JSON.stringify({ version: 1, editorFontSize: 99, keywordCase: 'lower', nullDisplay: '<b>', resultRows: 500, exportHeader: 'no', extra: 'ignored' }) });
    expect(readSettings(storage)).toEqual({ ...DEFAULTS, keywordCase: 'lower', resultRows: 500 });
    expect(sanitizeSettings(null)).toEqual(DEFAULTS);
    expect(sanitizeSettings([1, 2])).toEqual(DEFAULTS);
  });
  it('gives the defaults for malformed JSON, another version or a non-object', () => {
    for (const raw of ['{', 'null', '42', '"x"', JSON.stringify({ version: 2, editorFontSize: 16 }), JSON.stringify({ editorFontSize: 16 })]) {
      expect(readSettings(memory({ [SETTINGS_STORAGE_KEY]: raw }))).toEqual(DEFAULTS);
    }
  });
});

describe('settings with blocked storage', () => {
  it('starts from the defaults and keeps changes for this tab without throwing', () => {
    const s = createSettingsStore(blocked);
    expect(s.getSnapshot()).toEqual(DEFAULTS);
    expect(s.set('suggestions', false)).toBe(true);
    expect(s.getSnapshot().suggestions).toBe(false);
    expect(() => s.reset()).not.toThrow();
    expect(s.getSnapshot()).toEqual(DEFAULTS);
  });
});

describe('result rows', () => {
  it('is never more than the release profile allows', () => {
    expect(effectiveResultRows(100, 1000)).toBe(100);
    expect(effectiveResultRows(500, 1000)).toBe(500);
    expect(effectiveResultRows(1000, 1000)).toBe(1000);
    expect(effectiveResultRows(1000, 250)).toBe(250);
    expect(effectiveResultRows(500, 250)).toBe(250);
    // An invalid value is the default, still clamped.
    expect(effectiveResultRows(5, 1000)).toBe(1000);
    expect(effectiveResultRows(5, 300)).toBe(300);
  });
});

describe('start view and start-up values', () => {
  const ws = { ...DEFAULTS, startView: 'workspace' as const };
  it('opens the workspace only when the address names no view', () => {
    expect(startHash('', ws)).toBe('#/workspace');
    expect(startHash('#', ws)).toBe('#/workspace');
    expect(startHash('#/', ws)).toBeNull();
    expect(startHash('#/docs', ws)).toBeNull();
    expect(startHash('#/docs/guide/limits', ws)).toBeNull();
    expect(startHash('#/workspace', ws)).toBeNull();
    expect(startHash('', DEFAULTS)).toBeNull();
  });
  it('passes wrap, sidebar and inspector to the stores created at start', () => {
    expect(startupOptions(DEFAULTS, 1920)).toEqual({ workspace: { wrap: false, tallOutput: true }, ui: { sidebar: true, inspector: true } });
    expect(startupOptions({ ...DEFAULTS, wrapByDefault: true, showSidebar: false, showInspector: false, tallOutputOnAnalyze: false }, 1920)).toEqual({ workspace: { wrap: true, tallOutput: false }, ui: { sidebar: false, inspector: false } });
  });
  it('opens the inspector automatically only from 1440 px, and an explicit choice wins at any width', () => {
    expect(inspectorShown('auto', INSPECTOR_AUTO_MIN_PX - 1)).toBe(false);
    expect(inspectorShown('auto', INSPECTOR_AUTO_MIN_PX)).toBe(true);
    expect(startupOptions(DEFAULTS, 1280).ui.inspector).toBe(false);
    expect(startupOptions({ ...DEFAULTS, showInspector: true }, 1280).ui.inspector).toBe(true);
    expect(startupOptions({ ...DEFAULTS, showInspector: false }, 2560).ui.inspector).toBe(false);
  });
  it('keeps a choice stored by an earlier version, and stores "always shown", which is no longer the default', () => {
    const old = memory();
    old.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, showInspector: false }));
    expect(createSettingsStore(old).getSnapshot().showInspector).toBe(false);
    const storage = memory();
    createSettingsStore(storage).set('showInspector', true);
    expect(createSettingsStore(storage).getSnapshot().showInspector).toBe(true);
  });
});

describe('connectSettings', () => {
  it('applies the row limit at once and each later change to its target only', () => {
    const settings = createSettingsStore(null);
    const runtime = { setResultRows: vi.fn((n: number) => n) };
    const workspace = { setWrap: vi.fn(), setTallOutput: vi.fn() };
    const ui = { toggleSidebar: vi.fn(), toggleInspector: vi.fn() };
    const off = connectSettings(settings, { runtime, workspace, ui });
    expect(runtime.setResultRows).toHaveBeenCalledWith(1000);
    settings.set('resultRows', 100);
    expect(runtime.setResultRows).toHaveBeenLastCalledWith(100);
    settings.set('wrapByDefault', true);
    expect(workspace.setWrap).toHaveBeenCalledWith(true);
    settings.set('showSidebar', false);
    settings.set('showInspector', false);
    expect(ui.toggleSidebar).toHaveBeenCalledWith(false);
    expect(ui.toggleInspector).toHaveBeenCalledWith(false);
    settings.set('tallOutputOnAnalyze', false);
    expect(workspace.setTallOutput).toHaveBeenCalledWith(false);
    settings.set('density', 'compact');
    expect(runtime.setResultRows).toHaveBeenCalledTimes(2);
    expect(workspace.setWrap).toHaveBeenCalledTimes(1);
    off();
    settings.set('resultRows', 500);
    expect(runtime.setResultRows).toHaveBeenCalledTimes(2);
  });
});

describe('animations setting (P-142)', () => {
  it('only “off” marks the root, and choosing the system again removes the mark', () => {
    const root = { dataset: {} as DOMStringMap };
    applyAppearance({ accent: 'cobalt', motion: 'off' }, root);
    expect(root.dataset.motion).toBe('off');
    applyAppearance({ accent: 'cobalt', motion: 'system' }, root);
    expect(root.dataset.motion).toBeUndefined();
    expect(isValidSetting('motion', 'reduced')).toBe(false);
  });
});
