import { useRef, useSyncExternalStore, type RefObject } from 'react';
import type { HistoryStore } from '../stores/historyStore';
import type { WorksheetStore } from '../stores/worksheetStore';
import type { DatasetKeeper } from '../stores/datasetKeeper';
import { formatBytes } from '../features/explorer/model';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import type { ThemeChoice } from '../stores/uiPrefsStore';
import { DEFAULTS, EDITOR_FONT_SIZES, effectiveResultRows, EXPORT_FORMATS, NULL_DISPLAYS, RESULT_ROWS, type NullDisplay, type Settings, type SettingsStore, ACCENTS, type Accent } from '../stores/settingsStore';
import { INSPECTOR_AUTO_MIN_PX } from './connectSettings';

const OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export interface SettingsDialogProps {
  open: boolean;
  theme: ThemeChoice;
  onThemeChange: (theme: ThemeChoice) => void;
  /** Applies a named panel layout (a single-pointer and keyboard alternative to dragging). */
  onLayoutPreset: (preset: 'reset' | 'editor' | 'output') => void;
  onClose: () => void;
  /** The control that opened the dialog; focus returns to it on close. */
  returnFocus: RefObject<HTMLElement | null>;
  /** Studio (P-126): query history and saved worksheets, both kept in this browser. */
  history?: HistoryStore;
  worksheets?: WorksheetStore;
  announce?: (message: string) => void;
  /** Opt-in dataset copies kept across reloads (P-129). */
  keeper?: DatasetKeeper | null;
  /** Editor, results, export and behaviour settings (v1.1); their groups are shown when given. */
  settings?: SettingsStore;
  /** The release profile's row limit (Run SQL never loads more, whatever the setting). */
  maxResultRows?: number;
}

const n = (v: number) => v.toLocaleString('en-US');
const NULL_LABELS: Record<NullDisplay, string> = { NULL: 'NULL', '∅': '∅', null: 'null', blank: 'Empty cell' };
const FORMAT_LABELS = { csv: 'CSV', tsv: 'TSV', json: 'JSON' } as const;
const FONT_SIZES = Array.from({ length: EDITOR_FONT_SIZES.max - EDITOR_FONT_SIZES.min + 1 }, (_, i) => EDITOR_FONT_SIZES.min + i);
const on = (v: boolean) => (v ? 'on' : 'off');

/** A checkbox row like "Kept in this browser": checkbox | label, the hint under the label (aria-describedby). */
function CheckRow({ id, label, hint, checked, onChange }: { id: string; label: string; hint: string; checked: boolean; onChange(checked: boolean): void }) {
  return (
    <div className="set-row">
      <input id={id} type="checkbox" checked={checked} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.currentTarget.checked)} />
      <label htmlFor={id}>{label}</label>
      <p id={`${id}-hint`} className="set-hint">{hint}</p>
    </div>
  );
}

/**
 * A select row: label | select, the label in the checkbox rows' label column and every select in
 * one column on the right (stacked under the label in narrow windows); an optional hint under it.
 */
function SelectRow<T extends string | number>({ id, label, hint, value, options, onChange }: { id: string; label: string; hint?: string; value: T; options: readonly { value: T; label: string }[]; onChange(value: T): void }) {
  return (
    <div className="set-field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="set-select" value={String(value)} aria-describedby={hint ? `${id}-hint` : undefined} onChange={(e) => {
        const chosen = options.find((o) => String(o.value) === e.currentTarget.value);
        if (chosen) onChange(chosen.value);
      }}>
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>{o.label}</option>
        ))}
      </select>
      {hint ? <p id={`${id}-hint`} className="set-hint">{hint}</p> : null}
    </div>
  );
}

const def = (label: string, isDefault: boolean) => (isDefault ? `${label} (default)` : label);

/**
 * Editor, Results, Exports and Behaviour (v1.1). Every change applies at once and is announced in
 * the one status region; Reset to defaults returns all of them (not theme, layout or what is kept
 * in this browser) to the values that reproduce the behaviour before these settings existed.
 */
function PreferenceGroups({ settings, announce, maxResultRows }: { settings: SettingsStore; announce?: (message: string) => void; maxResultRows: number }) {
  const s = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  const change = <K extends keyof Settings>(key: K, value: Settings[K], message: string) => {
    if (settings.set(key, value)) announce?.(message);
  };
  const limit = effectiveResultRows(s.resultRows, maxResultRows);
  return (
    <>
      <fieldset className="radio-group settings-group set-section">
        <legend>Editor</legend>
        <SelectRow id="set-font-size" label="Font size" value={s.editorFontSize}
          options={FONT_SIZES.map((v) => ({ value: v, label: def(`${v} px`, v === DEFAULTS.editorFontSize) }))}
          onChange={(v) => change('editorFontSize', v, `Editor font size ${v} px.`)} />
        <CheckRow id="set-line-numbers" label="Show line numbers" hint="In the editor’s gutter, which also marks the statement Run SQL runs." checked={s.lineNumbers} onChange={(v) => change('lineNumbers', v, `Line numbers ${on(v)}.`)} />
        <CheckRow id="set-wrap" label="Wrap long lines by default" hint="Also sets Wrap lines now; the toolbar button still switches it for this tab." checked={s.wrapByDefault} onChange={(v) => change('wrapByDefault', v, `Wrap long lines by default ${on(v)}.`)} />
        <CheckRow id="set-suggestions" label="Suggest tables, columns and keywords" hint="While typing. Enter accepts a suggestion; Escape closes the list." checked={s.suggestions} onChange={(v) => change('suggestions', v, `Suggestions ${on(v)}.`)} />
        <SelectRow id="set-keyword-case" label="Keyword case" hint="For suggested keywords and Format SQL. Text in quotes and comments never changes." value={s.keywordCase}
          options={[{ value: 'upper', label: def('UPPER', DEFAULTS.keywordCase === 'upper') }, { value: 'lower', label: def('lower', DEFAULTS.keywordCase === 'lower') }]}
          onChange={(v) => change('keywordCase', v, `Keywords in ${v} case.`)} />
      </fieldset>
      <fieldset className="radio-group settings-group set-section">
        <legend>Results</legend>
        <SelectRow id="set-density" label="Row density" value={s.density}
          options={[{ value: 'comfortable', label: def('Comfortable', DEFAULTS.density === 'comfortable') }, { value: 'compact', label: def('Compact', DEFAULTS.density === 'compact') }]}
          onChange={(v) => change('density', v, `${v === 'compact' ? 'Compact' : 'Comfortable'} result rows.`)} />
        <SelectRow id="set-null" label="Show NULL as" hint="An empty string is always shown as “empty”, so the two stay distinct." value={s.nullDisplay}
          options={NULL_DISPLAYS.map((v) => ({ value: v, label: def(NULL_LABELS[v], v === DEFAULTS.nullDisplay) }))}
          onChange={(v) => change('nullDisplay', v, `NULL is shown as ${v === 'blank' ? 'an empty cell' : v}.`)} />
        <CheckRow id="set-thousands" label="Group digits in numbers (1,234,567)" hint="Display only: exports and copies keep the exact values." checked={s.thousandsSeparators} onChange={(v) => change('thousandsSeparators', v, `Digit grouping ${on(v)}.`)} />
        <SelectRow id="set-rows" label="Rows to load" hint={`Applies to the next Run SQL. The release limit is ${n(maxResultRows)} rows${limit < s.resultRows ? `, so at most ${n(limit)} are loaded` : ''}.`} value={s.resultRows}
          options={RESULT_ROWS.map((v) => ({ value: v, label: def(n(v), v === DEFAULTS.resultRows) }))}
          onChange={(v) => change('resultRows', v, `Run SQL loads up to ${n(effectiveResultRows(v, maxResultRows))} rows.`)} />
      </fieldset>
      <fieldset className="radio-group settings-group set-section">
        <legend>Exports</legend>
        <SelectRow id="set-export-format" label="Default format" hint="Listed first in the Export menu." value={s.exportFormat}
          options={EXPORT_FORMATS.map((v) => ({ value: v, label: def(FORMAT_LABELS[v], v === DEFAULTS.exportFormat) }))}
          onChange={(v) => change('exportFormat', v, `Default export format ${FORMAT_LABELS[v]}.`)} />
        <CheckRow id="set-export-header" label="Include a header row in CSV and TSV" hint="Column names as the first line. JSON always names its columns." checked={s.exportHeader} onChange={(v) => change('exportHeader', v, `Header row in CSV and TSV ${on(v)}.`)} />
      </fieldset>
      <fieldset className="radio-group settings-group set-section">
        <legend>Behaviour</legend>
        <CheckRow id="set-confirm-close" label="Ask before closing unsaved worksheets" hint="When a worksheet’s text differs from its saved text." checked={s.confirmCloseUnsaved} onChange={(v) => change('confirmCloseUnsaved', v, `Ask before closing unsaved worksheets ${on(v)}.`)} />
        <SelectRow id="set-start" label="Start on" hint="When the address names no page. A link to a page always opens that page." value={s.startView}
          options={[{ value: 'landing', label: def('Home page', DEFAULTS.startView === 'landing') }, { value: 'workspace', label: def('Workspace', DEFAULTS.startView === 'workspace') }]}
          onChange={(v) => change('startView', v, `Start on the ${v === 'workspace' ? 'workspace' : 'home page'}.`)} />
        <CheckRow id="set-sidebar" label="Show the sidebar" hint="At start, and now." checked={s.showSidebar} onChange={(v) => change('showSidebar', v, `Sidebar ${v ? 'shown' : 'hidden'}, also at start.`)} />
        <SelectRow id="set-inspector" label="Inspector" hint={`At start, and now. Automatic opens it in windows ${n(INSPECTOR_AUTO_MIN_PX)} pixels wide or more; narrow windows never show it.`} value={String(s.showInspector)}
          options={[{ value: 'auto', label: def('Automatic', DEFAULTS.showInspector === 'auto') }, { value: 'true', label: 'Shown' }, { value: 'false', label: 'Hidden' }]}
          onChange={(v) => change('showInspector', v === 'auto' ? 'auto' : v === 'true', v === 'auto' ? 'Inspector shown only in wide windows.' : `Inspector ${v === 'true' ? 'shown' : 'hidden'}, also at start.`)} />
        <CheckRow id="set-tall-output" label="Taller results after Analyze" hint="Gives the Verdict more height. A split you have resized yourself is not changed." checked={s.tallOutputOnAnalyze} onChange={(v) => change('tallOutputOnAnalyze', v, `Taller results after Analyze ${on(v)}.`)} />
        <div className="set-actions">
          <Button className="btn-small" onClick={() => {
            settings.reset();
            announce?.('Editor, results, export and behaviour settings reset to their defaults.');
          }}>Reset to defaults</Button>
        </div>
      </fieldset>
    </>
  );
}

const ACCENT_LABELS: Record<Accent, string> = { cobalt: 'Cobalt', teal: 'Teal', plum: 'Plum', rust: 'Rust', graphite: 'Graphite' };

/** Accent colour (buttons, links, selection) and striped result rows. */
function AppearanceGroup({ settings, announce }: { settings: SettingsStore; announce?: (message: string) => void }) {
  const s = useSyncExternalStore(settings.subscribe, settings.getSnapshot);
  return (
    <fieldset className="radio-group settings-group set-section">
      <legend>Appearance</legend>
      <fieldset className="set-accents">
        <legend>Accent colour</legend>
        {ACCENTS.map((a) => (
          <label key={a} className="set-accent" data-swatch={a}>
            <input type="radio" name="accent" checked={s.accent === a} onChange={() => {
              if (settings.set('accent', a)) announce?.(`${ACCENT_LABELS[a]} accent colour.`);
            }} />
            <span className="set-swatch" aria-hidden="true" />
            {ACCENT_LABELS[a]}
          </label>
        ))}
      </fieldset>
      <SelectRow id="set-motion" label="Animations" hint="System follows your device’s reduced-motion setting. Off keeps everything still." value={s.motion}
        options={[{ value: 'system', label: 'Follow system (default)' }, { value: 'off', label: 'Off' }]} onChange={(v) => {
          if (settings.set('motion', v)) announce?.(v === 'off' ? 'Animations off.' : 'Animations follow the system setting.');
        }} />
      <CheckRow id="set-striped" label="Striped result rows" hint="Shades every other row of the result grid." checked={s.stripedRows} onChange={(v) => {
        if (settings.set('stripedRows', v)) announce?.(`Striped result rows ${on(v)}.`);
      }} />
    </fieldset>
  );
}

const noHistory = { subscribe: () => () => undefined, getSnapshot: () => null };

/** Settings (docs/UI_SPECIFICATION.md §7). The theme is remembered in this browser (P-124); layout lasts for this tab. */
export function SettingsDialog({ open, theme, onThemeChange, onLayoutPreset, onClose, returnFocus, history, worksheets, announce, keeper, settings, maxResultRows = DEFAULTS.resultRows }: SettingsDialogProps) {
  const selected = useRef<HTMLInputElement>(null);
  const hist = useSyncExternalStore(history?.subscribe ?? noHistory.subscribe, history?.getSnapshot ?? noHistory.getSnapshot);
  const sheets = useSyncExternalStore(worksheets?.subscribe ?? noHistory.subscribe, worksheets?.getSnapshot ?? noHistory.getSnapshot);
  const kept = useSyncExternalStore(keeper?.subscribe ?? noHistory.subscribe, keeper?.getSnapshot ?? noHistory.getSnapshot);
  return (
    <Dialog open={open} title="Settings" onClose={onClose} initialFocus={selected} returnFocus={returnFocus}>
      <fieldset className="radio-group">
        <legend>Theme</legend>
        {OPTIONS.map((o) => (
          <label key={o.value} className="radio-option">
            <input
              ref={o.value === theme ? selected : undefined}
              type="radio"
              name="theme"
              value={o.value}
              checked={o.value === theme}
              onChange={() => onThemeChange(o.value)}
            />
            {o.label}
          </label>
        ))}
      </fieldset>
      {settings ? <AppearanceGroup settings={settings} announce={announce} /> : null}
      {settings ? <PreferenceGroups settings={settings} announce={announce} maxResultRows={maxResultRows} /> : null}
      <fieldset className="radio-group settings-group">
        <legend>Layout</legend>
        <div className="preset-row">
          <Button className="btn-small" onClick={() => onLayoutPreset('reset')}>Reset layout</Button>
          <Button className="btn-small" onClick={() => onLayoutPreset('editor')}>Larger editor</Button>
          <Button className="btn-small" onClick={() => onLayoutPreset('output')}>Larger output</Button>
        </div>
        <p className="field-hint">Dividers can also be moved with the arrow keys when focused, or reset with a double-click.</p>
      </fieldset>
      {history && worksheets ? (
        <fieldset className="radio-group settings-group set-section">
          <legend>Kept in this browser</legend>
          <div className="set-row">
            <input id="set-drafts" type="checkbox" checked={sheets?.keepDrafts ?? false} aria-describedby="set-drafts-hint" onChange={(e) => {
              worksheets.setKeepDrafts(e.currentTarget.checked);
              announce?.(e.currentTarget.checked ? 'SQL drafts are kept in this browser.' : 'SQL drafts are no longer kept; only saved worksheets are.');
            }} />
            <label htmlFor="set-drafts">Keep SQL drafts</label>
            <p id="set-drafts-hint" className="set-hint">Restores what you typed in every worksheet after a reload. SQL can contain names and values.</p>
          </div>
          <div className="set-row">
            <input id="set-history" type="checkbox" checked={hist?.recording ?? false} aria-describedby="set-history-hint" onChange={(e) => {
              history.setRecording(e.currentTarget.checked);
              announce?.(e.currentTarget.checked ? 'Query history is recorded in this browser.' : 'Query history is off; recorded history was cleared.');
            }} />
            <label htmlFor="set-history">Record query history</label>
            <p id="set-history-hint" className="set-hint">Keeps the SQL text of each Run SQL and Analyze. Turning it off also clears it.</p>
          </div>
          {keeper && kept ? (
            <div className="set-row">
              <input id="set-keep" type="checkbox" checked={kept.enabled} disabled={kept.unsupported !== null} aria-describedby="keep-datasets-hint" onChange={(e) => {
                const on = e.currentTarget.checked;
                void keeper.setEnabled(on).then(() => announce?.(on ? 'Imported datasets are kept in this browser and restored after a reload.' : 'Stored dataset copies were removed from this browser.'));
              }} />
              <label htmlFor="set-keep">Keep imported datasets in this browser</label>
              <p id="keep-datasets-hint" className="set-hint">
                {kept.unsupported
                  ? `Unavailable: ${kept.unsupported}`
                  : 'Copies of the files you import stay in this browser’s private file storage (never uploaded) and are imported again after a reload. Turning this off deletes the copies.'}
                {kept.kept.length ? ` Stored now: ${kept.kept.map((k) => k.relation).join(', ')} · ${formatBytes(kept.kept.reduce((n, k) => n + k.bytes, 0))}.` : ''}
              </p>
              {kept.problem ? <p className="set-hint set-problem" role="alert">{kept.problem}</p> : null}
            </div>
          ) : null}
          <div className="set-actions">
            <Button className="btn-small" onClick={() => {
              history.clear();
              announce?.('Query history cleared.');
            }} disabled={!hist?.entries.length}>Clear history</Button>
            <Button className="btn-small" onClick={() => {
              worksheets.clearSaved();
              announce?.('Saved worksheets and drafts were removed from this browser. Open worksheets stay in this tab.');
            }}>Forget saved worksheets</Button>
            {keeper && kept?.kept.length ? (
              <Button className="btn-small" onClick={() => void keeper.clear().then(() => announce?.('Stored dataset copies were removed from this browser.'))}>Remove stored datasets</Button>
            ) : null}
          </div>
        </fieldset>
      ) : null}
      <p className="set-footnote">Kept in this browser: your theme{settings ? ', the settings above that differ from their defaults' : ''}, your folder names and which one is active, saved worksheets and SQL drafts, query history while recording is on, and, only if you turn it on, copies of imported datasets. Results and reports are never stored. Layout applies to this tab only.</p>
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
