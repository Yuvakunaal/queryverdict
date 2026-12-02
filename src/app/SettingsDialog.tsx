import { useRef, useSyncExternalStore, type RefObject } from 'react';
import type { HistoryStore } from '../stores/historyStore';
import type { WorksheetStore } from '../stores/worksheetStore';
import type { DatasetKeeper } from '../stores/datasetKeeper';
import { formatBytes } from '../features/explorer/model';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import type { ThemeChoice } from '../stores/uiPrefsStore';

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
}

const noHistory = { subscribe: () => () => undefined, getSnapshot: () => null };

/** Settings (docs/UI_SPECIFICATION.md §7). The theme is remembered in this browser (P-124); layout lasts for this tab. */
export function SettingsDialog({ open, theme, onThemeChange, onLayoutPreset, onClose, returnFocus, history, worksheets, announce, keeper }: SettingsDialogProps) {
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
      <p className="set-footnote">Kept in this browser: your theme, saved worksheets and SQL drafts, query history while recording is on, and, only if you turn it on, copies of imported datasets. Results and reports are never stored. Layout applies to this tab only.</p>
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
