import { useRef, type RefObject } from 'react';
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
}

/** Settings (docs/UI_SPECIFICATION.md §7). The theme is remembered in this browser (P-124); layout lasts for this tab. */
export function SettingsDialog({ open, theme, onThemeChange, onLayoutPreset, onClose, returnFocus }: SettingsDialogProps) {
  const selected = useRef<HTMLInputElement>(null);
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
      <p className="muted">Your theme choice is remembered in this browser. Layout applies to this tab only.</p>
      <div className="dialog-actions">
        <Button variant="primary" onClick={onClose}>
          Close
        </Button>
      </div>
    </Dialog>
  );
}
