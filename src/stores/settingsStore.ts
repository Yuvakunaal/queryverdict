// Settings (v1.1): editor, results, export and behaviour preferences chosen in the Settings
// dialog. Kept in this browser (localStorage key `queryverdict.settings`) as `{ version: 1, … }`
// holding only the values that differ from the defaults; when every value is the default the key
// is removed, so a browser that never changed a setting stores nothing. Every value is validated
// on read and on write: a bad stored value falls back to its default. Storage failures (blocked
// or full storage) are tolerated: the choice then lasts for this tab only. The defaults reproduce
// the behaviour before these settings existed.
import { createStore, type Store } from './createStore';
import type { WorksheetStorage } from './worksheetStore';

export type KeywordCase = 'upper' | 'lower';
export type Density = 'comfortable' | 'compact';
/** How SQL NULL is shown in the result grid ('blank' is an empty-looking cell). */
export type NullDisplay = 'NULL' | '∅' | 'null' | 'blank';
export type ResultRows = 100 | 500 | 1000;
export type ExportFormat = 'csv' | 'tsv' | 'json';
export type StartView = 'landing' | 'workspace';
export type Accent = 'cobalt' | 'teal' | 'plum' | 'rust' | 'graphite';
/** 'off' draws the interface still; 'system' follows the operating system's reduced-motion setting (P-142). */
export type Motion = 'system' | 'off';
/** Whether the inspector is open at start: 'auto' opens it only in wide windows (P-141). */
export type InspectorChoice = boolean | 'auto';

export interface Settings {
  // Editor
  readonly editorFontSize: number;
  readonly lineNumbers: boolean;
  readonly wrapByDefault: boolean;
  readonly suggestions: boolean;
  readonly keywordCase: KeywordCase;
  // Results
  readonly density: Density;
  readonly nullDisplay: NullDisplay;
  readonly thousandsSeparators: boolean;
  readonly resultRows: ResultRows;
  // Exports
  readonly exportFormat: ExportFormat;
  readonly exportHeader: boolean;
  // Behaviour
  readonly confirmCloseUnsaved: boolean;
  readonly startView: StartView;
  readonly showSidebar: boolean;
  readonly showInspector: InspectorChoice;
  /** Analyze gives the output pane more height, until the split is resized by hand (P-141). */
  readonly tallOutputOnAnalyze: boolean;
  // Appearance
  readonly accent: Accent;
  readonly stripedRows: boolean;
  readonly motion: Motion;
}

export const SETTINGS_STORAGE_KEY = 'queryverdict.settings';
/** Editor font size bounds, in CSS pixels at 100 % zoom. */
export const EDITOR_FONT_SIZES = { min: 12, max: 20 } as const;
export const NULL_DISPLAYS: readonly NullDisplay[] = ['NULL', '∅', 'null', 'blank'];
export const RESULT_ROWS: readonly ResultRows[] = [100, 500, 1000];
export const ACCENTS: readonly Accent[] = ['cobalt', 'teal', 'plum', 'rust', 'graphite'];
export const EXPORT_FORMATS: readonly ExportFormat[] = ['csv', 'tsv', 'json'];

/** Today's behaviour: 14 px editor text (--text-ui), NULL shown as "NULL", up to 1,000 rows, and so on. */
export const DEFAULTS: Settings = Object.freeze({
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

const oneOf = <T>(values: readonly T[]) => (v: unknown): v is T => values.includes(v as T);
const bool = (v: unknown): v is boolean => typeof v === 'boolean';

/** One validator per setting: a value that fails it is never stored or applied. */
const VALID: { readonly [K in keyof Settings]: (v: unknown) => v is Settings[K] } = {
  editorFontSize: (v): v is number => Number.isInteger(v) && (v as number) >= EDITOR_FONT_SIZES.min && (v as number) <= EDITOR_FONT_SIZES.max,
  lineNumbers: bool,
  wrapByDefault: bool,
  suggestions: bool,
  keywordCase: oneOf<KeywordCase>(['upper', 'lower']),
  density: oneOf<Density>(['comfortable', 'compact']),
  nullDisplay: oneOf(NULL_DISPLAYS),
  thousandsSeparators: bool,
  resultRows: oneOf(RESULT_ROWS),
  exportFormat: oneOf(EXPORT_FORMATS),
  exportHeader: bool,
  confirmCloseUnsaved: bool,
  startView: oneOf<StartView>(['landing', 'workspace']),
  showSidebar: bool,
  showInspector: oneOf<InspectorChoice>(['auto', true, false]),
  tallOutputOnAnalyze: bool,
  accent: oneOf(ACCENTS),
  stripedRows: bool,
  motion: oneOf<Motion>(['system', 'off']),
};

const KEYS = Object.keys(DEFAULTS) as (keyof Settings)[];

/** True when `value` is a valid value for `key`. */
export function isValidSetting<K extends keyof Settings>(key: K, value: unknown): value is Settings[K] {
  return VALID[key](value);
}

/** Settings from any object: each valid value is taken, anything else is its default. */
export function sanitizeSettings(v: unknown): Settings {
  const src = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  const out: Record<string, unknown> = {};
  for (const k of KEYS) out[k] = VALID[k](src[k]) ? src[k] : DEFAULTS[k];
  return out as unknown as Settings;
}

/** Reads stored settings; missing, malformed or unknown-version data gives the defaults (never throws). */
export function readSettings(storage: WorksheetStorage | null): Settings {
  try {
    const raw = storage?.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as { version?: unknown };
    if (!v || typeof v !== 'object' || v.version !== 1) return DEFAULTS;
    return sanitizeSettings(v);
  } catch {
    return DEFAULTS;
  }
}

/** Rows Run SQL loads: the chosen number, never more than the release profile allows. */
export function effectiveResultRows(rows: number, profileMaxRows: number): number {
  return Math.max(1, Math.min(VALID.resultRows(rows) ? rows : DEFAULTS.resultRows, profileMaxRows));
}

export interface SettingsStore extends Store<Settings> {
  /** Changes one setting; an invalid value is ignored. Returns whether the value was applied. */
  set<K extends keyof Settings>(key: K, value: Settings[K]): boolean;
  /** Every setting back to its default (and the stored key removed). */
  reset(): void;
}

/** `storage` null (the test harness, or blocked storage) keeps settings for this tab only. */
export function createSettingsStore(storage: WorksheetStorage | null = null): SettingsStore {
  const store = createStore<Settings>(readSettings(storage));
  const persist = () => {
    const s = store.getSnapshot();
    const changed: Record<string, unknown> = {};
    for (const k of KEYS) if (s[k] !== DEFAULTS[k]) changed[k] = s[k];
    try {
      if (Object.keys(changed).length) storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ version: 1, ...changed }));
      else storage?.removeItem(SETTINGS_STORAGE_KEY);
    } catch {
      // Storage blocked or full: the setting applies to this tab only.
    }
  };
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    set(key, value) {
      if (!VALID[key](value)) return false;
      if (store.getSnapshot()[key] === value) return true;
      store.set({ ...store.getSnapshot(), [key]: value });
      persist();
      return true;
    },
    reset() {
      store.set(DEFAULTS);
      persist();
    },
  };
}
