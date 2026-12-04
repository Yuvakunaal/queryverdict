import { useId, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { DEFAULT_FOLDER } from '../../stores/folderStore';
import { Folder, FolderOpen, Pencil, Trash2 } from 'lucide-react';
import { RenameFolderDialog, type RelocateResult } from './RelocateDialogs';
import type { DatasetRegistry } from '../../core/datasets/types';
import type { FolderStore } from '../../stores/folderStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';

export interface FolderPanelProps {
  readonly folders: FolderStore;
  readonly registry: DatasetRegistry;
  readonly engineReady: boolean;
  announce(message: string): void;
  /** Renames a folder (P-140); absent where renaming is unavailable. */
  onRename?(from: string, to: string): RelocateResult;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Folders (P-136): the active folder is chosen with a radio group; every query, import, analysis
 * and suggestion works in it only. Each folder lists its tables (greyed when not active, since
 * they cannot be queried until it is). Delete opens a dialog; Default stays. New folder is in the Import menu (NewFolderDialog).
 */
export function FolderPanel({ folders, registry, engineReady, announce, onRename }: FolderPanelProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const renameOpener = useRef<HTMLElement | null>(null);
  const state = useSyncExternalStore(folders.subscribe, folders.getSnapshot);
  useSyncExternalStore(registry.subscribe, registry.getSnapshot); // re-render when the catalog changes
  const summary = registry.folders();
  const tablesOf = (schema: string) => summary.find((f) => f.schema === schema)?.tables ?? [];
  const all = [DEFAULT_FOLDER, ...state.folders];
  const id = useId();

  const [deleting, setDeleting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const deleteOpener = useRef<HTMLElement | null>(null);

  const activate = (f: string) => {
    if (f === state.active) return;
    folders.activate(f);
    announce(`Active folder: ${folders.label(f)}. Queries, imports and suggestions now use its tables only.`);
  };

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    const target = deleting;
    const r = await registry.dropFolder(target).result;
    setBusy(false);
    if (r.terminal.status === 'ok') {
      folders.forget(target);
      setDeleting(null);
      announce(`Deleted folder ${target} and its tables.`);
    } else {
      const why = r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : r.terminal.status;
      announce(`Folder ${target} was not deleted: ${why}`);
    }
  };

  const deletingTables = deleting ? tablesOf(deleting).length : 0;

  return (
    <div className="fd-panel">
      <div className="fd-head">
        <h3 id={`${id}-title`} className="fd-title">Folders</h3>
      </div>
      <fieldset className="fd-list" aria-labelledby={`${id}-title`} aria-describedby={`${id}-hint`}>
        <p id={`${id}-hint`} className="visually-hidden">The active folder is the only one queries can read.</p>
        {all.map((f) => {
          const tables = tablesOf(f);
          const active = f === state.active;
          const Icon = active ? FolderOpen : Folder;
          return (
            <div key={f} className="fd-row" data-active={active || undefined}>
              <input id={`${id}-${f}`} type="radio" name={`${id}-active`} checked={active} onChange={() => activate(f)} />
              <label htmlFor={`${id}-${f}`} className="fd-label">
                <Icon size={15} aria-hidden="true" className="fd-icon" />
                <span className="fd-name" title={folders.label(f)}>{folders.label(f)}</span>
                {active ? <span className="fd-badge">Active</span> : null}
                <span className="fd-meta">
                  {plural(tables.length, 'table')}
                  {!active && tables.length ? <span className="fd-tables" title="Activate this folder to query these tables"> · {tables.slice(0, 6).map((t) => t.name).join(', ')}{tables.length > 6 ? ` and ${tables.length - 6} more` : ''}</span> : null}
                </span>
              </label>
              {f !== DEFAULT_FOLDER && onRename && !state.transient.includes(f) ? (
                <button type="button" className="fd-delete fd-rename" aria-label={`Rename folder ${f}`} title={`Rename folder ${f}`} disabled={!engineReady} onClick={(e) => {
                  renameOpener.current = e.currentTarget;
                  setRenaming(f);
                }}>
                  <Pencil size={14} aria-hidden="true" />
                </button>
              ) : null}
              {f !== DEFAULT_FOLDER ? (
                <button type="button" className="fd-delete" aria-label={`Delete folder ${f}`} title={`Delete folder ${f}`} disabled={!engineReady} onClick={(e) => {
                  deleteOpener.current = e.currentTarget;
                  setDeleting(f);
                }}>
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          );
        })}
      </fieldset>

      {renaming && onRename ? <RenameFolderDialog folder={renaming} folders={state.folders} returnFocus={renameOpener} onClose={() => setRenaming(null)} onRename={onRename} announce={announce} /> : null}

      <Dialog open={deleting !== null} title={`Delete folder ${deleting ?? ''}?`} onClose={() => (busy ? undefined : setDeleting(null))} returnFocus={deleteOpener}>
        <p>
          {deletingTables
            ? `This removes the folder, its ${plural(deletingTables, 'table')} and anything else in it (views, macros) from this session. It cannot be undone; your original files are not touched.`
            : 'The folder is empty. Deleting it cannot be undone.'}
          {deleting === state.active ? ' Default becomes the active folder.' : ''}
        </p>
        <div className="dialog-actions">
          <Button onClick={() => setDeleting(null)} disabled={busy}>Cancel</Button>
          <Button variant="destructive" onClick={() => void remove()} disabled={busy}>{busy ? 'Deleting…' : 'Delete folder'}</Button>
        </div>
      </Dialog>
    </div>
  );
}

export interface NewFolderDialogProps {
  readonly open: boolean;
  readonly folders: FolderStore;
  readonly registry: DatasetRegistry;
  readonly returnFocus: RefObject<HTMLElement | null>;
  onClose(): void;
  announce(message: string): void;
}

/**
 * New folder (P-136), opened from the Import menu. Mount it with a new key for each opening, so it
 * always starts fresh (the activate choice is not remembered).
 */
export function NewFolderDialog({ open, folders, registry, returnFocus, onClose, announce }: NewFolderDialogProps) {
  const id = useId();
  const [name, setName] = useState('');
  const [activateNew, setActivateNew] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const create = () => {
    const r = folders.create(name);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    if (activateNew) folders.activate(r.name);
    void registry.reconcile();
    onClose();
    announce(activateNew ? `Created folder ${r.name} and made it active.` : `Created folder ${r.name}.`);
  };
  return (
    <Dialog open={open} title="New folder" onClose={onClose} returnFocus={returnFocus}>
      <form className="fd-form" onSubmit={(e) => {
        e.preventDefault();
        create();
      }}>
        <p className="muted">A folder keeps a group of tables together, like a schema. Only the active folder&rsquo;s tables can be queried.</p>
        <label htmlFor={`${id}-name`} className="field-label">Folder name</label>
        <input id={`${id}-name`} className="text-input" value={name} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={`${id}-name-hint`} onChange={(e) => {
          setName(e.currentTarget.value);
          setError(null);
        }} />
        <p id={`${id}-name-hint`} className={error ? 'field-error' : 'field-hint'} role={error ? 'alert' : undefined}>
          {error ?? 'Letters, digits and underscores, starting with a letter or underscore. It is the schema name in SQL.'}
        </p>
        <div className="set-row fd-activate">
          <input id={`${id}-activate`} type="checkbox" checked={activateNew} onChange={(e) => setActivateNew(e.currentTarget.checked)} />
          <label htmlFor={`${id}-activate`}>Make it the active folder</label>
        </div>
        <div className="dialog-actions">
          <Button type="button" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">Create folder</Button>
        </div>
      </form>
    </Dialog>
  );
}
