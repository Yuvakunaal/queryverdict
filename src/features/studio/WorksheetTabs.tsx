import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { FileCode2, Plus, X } from 'lucide-react';
import type { Worksheet, WorksheetStore } from '../../stores/worksheetStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { useSettings } from '../settings/context';

export interface WorksheetTabsProps {
  readonly worksheets: WorksheetStore;
  readonly announce: (message: string) => void;
  /** Starts renaming this worksheet (set by the toolbar's Rename action). */
  readonly renameId: string | null;
  onRenameDone(): void;
}

/**
 * Worksheet tabs above the editor (P-126): one button per worksheet (the active one marked with
 * aria-current), a modified marker for text changed since the last Save, a close button, and
 * New. Double-click or F2 renames the worksheet in place; Enter saves the name, Escape cancels.
 * Closing a worksheet whose text differs from its saved text asks first while Settings → Behaviour
 * → "Ask before closing unsaved worksheets" is on (the default); Cancel keeps it open.
 */
export function WorksheetTabs({ worksheets, announce, renameId, onRenameDone }: WorksheetTabsProps) {
  const { worksheets: list, activeId } = useSyncExternalStore(worksheets.subscribe, worksheets.getSnapshot);
  const [localEditing, setEditing] = useState<string | null>(null);
  // The toolbar's Rename asks through renameId; a double-click or F2 sets it locally.
  const editing = localEditing ?? renameId;
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);
  const { confirmCloseUnsaved } = useSettings();
  // The worksheet waiting for confirmation before it is closed.
  const [confirming, setConfirming] = useState<Worksheet | null>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const confirmingId = useRef<string | null>(null);
  // Focus after the confirmation: the worksheet's close button when it stays open, otherwise the active tab.
  const confirmReturn = useMemo(() => ({
    get current(): HTMLElement | null {
      const id = confirmingId.current;
      return (id ? document.querySelector<HTMLElement>(`[data-worksheet-close="${id}"]`) : null) ?? document.querySelector<HTMLElement>('.st-tab-btn[aria-current="page"]');
    },
  }), []);
  const closeNow = (w: Worksheet) => {
    worksheets.close(w.id);
    announce(`Closed ${w.name}.sql.`);
  };
  const requestClose = (w: Worksheet) => {
    if (confirmCloseUnsaved && w.sql !== w.saved) {
      confirmingId.current = w.id;
      setConfirming(w);
    } else closeNow(w);
  };

  const finish = (id: string, value: string | null) => {
    if (value !== null) {
      const r = worksheets.rename(id, value);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      announce(`Worksheet renamed to ${worksheets.getSnapshot().worksheets.find((w) => w.id === id)?.name ?? value}.`);
    }
    setError(null);
    setEditing(null);
    if (renameId) onRenameDone();
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-worksheet="${id}"]`)?.focus());
  };

  return (
    <>
      <div className="st-tabs" role="toolbar" aria-label="Worksheets">
        <ul className="st-tab-list">
          {list.map((w) => {
            const active = w.id === activeId;
            const modified = w.sql !== w.saved;
            return (
              <li key={w.id} className="st-tab" data-active={active || undefined}>
                {editing === w.id ? (
                  <span className="st-tab-edit">
                    <FileCode2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    <input
                      ref={input}
                      className="st-tab-input mono"
                      defaultValue={w.name}
                      aria-label={`Rename worksheet ${w.name}`}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? 'st-tab-error' : undefined}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') finish(w.id, e.currentTarget.value);
                        if (e.key === 'Escape') {
                          e.preventDefault();
                          finish(w.id, null);
                        }
                      }}
                      onBlur={(e) => finish(w.id, e.currentTarget.value)}
                    />
                    {error ? <span id="st-tab-error" className="st-tab-error" role="alert">{error}</span> : null}
                  </span>
                ) : (
                  <button
                    type="button"
                    className="st-tab-btn"
                    data-worksheet={w.id}
                    aria-current={active ? 'page' : undefined}
                    aria-label={`${w.name}.sql${modified ? ', modified since last save' : ''}`}
                    title={`${w.name}.sql${modified ? ' (modified since last save)' : ''} · double-click or F2 to rename`}
                    onClick={() => worksheets.activate(w.id)}
                    onDoubleClick={() => setEditing(w.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'F2') {
                        e.preventDefault();
                        setEditing(w.id);
                      }
                    }}
                  >
                    <FileCode2 size={14} strokeWidth={1.75} aria-hidden="true" />
                    <span className="mono">{w.name}.sql</span>
                    {modified ? <span className="st-dot" aria-hidden="true" /> : null}
                  </button>
                )}
                <button type="button" className="st-tab-close" data-worksheet-close={w.id} aria-label={`Close ${w.name}.sql`} title={`Close ${w.name}.sql`} onClick={() => requestClose(w)}>
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
        <button type="button" className="st-tab-new" onClick={() => {
          worksheets.create();
          announce(`Opened ${worksheets.active().name}.sql.`);
        }}>
          <Plus size={14} aria-hidden="true" />
          New
        </button>
      </div>
      <Dialog open={confirming !== null} title="Close without saving?" onClose={() => setConfirming(null)} initialFocus={cancelButton} returnFocus={confirmReturn}>
        {confirming ? (
          <>
            <p className="dialog-text">
              <span className="mono">{confirming.name}.sql</span> has changes that are not saved. Closing it discards its text in this tab{confirming.saved === '' ? '' : ' and its saved text in this browser'}.
            </p>
            <div className="dialog-actions">
              <Button ref={cancelButton} onClick={() => setConfirming(null)}>
                Cancel
              </Button>
              <Button variant="destructive" onClick={() => {
                const w = confirming;
                confirmingId.current = null;
                setConfirming(null);
                closeNow(w);
              }}>
                Close without saving
              </Button>
            </div>
          </>
        ) : null}
      </Dialog>
    </>
  );
}
