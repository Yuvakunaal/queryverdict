import { useId, useState, type FormEvent, type RefObject } from 'react';
import { DEFAULT_FOLDER, validateFolderName } from '../../stores/folderStore';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';

export type RelocateResult = Promise<{ ok: true } | { ok: false; reason: string }>;

/** Rename a folder (P-140). Mount with the folder being renamed; each opening starts fresh. */
export function RenameFolderDialog({ folder, folders, returnFocus, onClose, onRename, announce }: {
  folder: string;
  folders: readonly string[];
  returnFocus: RefObject<HTMLElement | null>;
  onClose(): void;
  onRename(from: string, to: string): RelocateResult;
  announce(message: string): void;
}) {
  const id = useId();
  const [name, setName] = useState(folder);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const r = validateFolderName(name, folders.filter((f) => f !== folder));
    if (!r.ok) return setError(r.error);
    if (r.name === folder) return onClose();
    setBusy(true);
    const out = await onRename(folder, r.name);
    setBusy(false);
    if (!out.ok) return setError(out.reason);
    onClose();
    announce(`Renamed folder ${folder} to ${r.name}. Update any SQL that names ${folder}.`);
  };
  return (
    <Dialog open title={`Rename folder ${folder}`} onClose={() => (busy ? undefined : onClose())} returnFocus={returnFocus}>
      <form className="fd-form" onSubmit={(e) => void submit(e)}>
        <p className="muted">The folder’s tables are copied under the new name in one step and the old folder is removed. SQL that names the old folder must be updated.</p>
        <label htmlFor={`${id}-name`} className="field-label">New name</label>
        <input id={`${id}-name`} className="text-input" value={name} autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} aria-describedby={`${id}-hint`} onChange={(e) => {
          setName(e.currentTarget.value);
          setError(null);
        }} />
        <p id={`${id}-hint`} className={error ? 'field-error' : 'field-hint'} role={error ? 'alert' : undefined}>{error ?? 'Letters, digits and underscores, starting with a letter or underscore.'}</p>
        <div className="dialog-actions">
          <Button type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Renaming…' : 'Rename folder'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Move one table to another folder (P-140). */
export function MoveTableDialog({ relation, from, folders, label, returnFocus, onClose, onMove, announce }: {
  relation: string;
  from: string;
  folders: readonly string[];
  label(folder: string): string;
  returnFocus: RefObject<HTMLElement | null>;
  onClose(): void;
  onMove(relation: string, from: string, to: string): RelocateResult;
  announce(message: string): void;
}) {
  const id = useId();
  const targets = [DEFAULT_FOLDER, ...folders].filter((f) => f !== from);
  const [to, setTo] = useState(targets[0] ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!to) return;
    setBusy(true);
    const out = await onMove(relation, from, to);
    setBusy(false);
    if (!out.ok) return setError(out.reason);
    onClose();
    announce(`Moved ${relation} to the folder ${label(to)}. Activate that folder to query it.`);
  };
  return (
    <Dialog open title={`Move ${relation}`} onClose={() => (busy ? undefined : onClose())} returnFocus={returnFocus}>
      <form className="fd-form" onSubmit={(e) => void submit(e)}>
        {targets.length ? (
          <>
            <p className="muted">The table is copied into the chosen folder in one step and removed from {label(from)}.</p>
            <label htmlFor={`${id}-to`} className="field-label">Folder</label>
            <select id={`${id}-to`} value={to} onChange={(e) => {
              setTo(e.currentTarget.value);
              setError(null);
            }}>
              {targets.map((f) => <option key={f} value={f}>{label(f)}</option>)}
            </select>
          </>
        ) : (
          <p>There is no other folder yet. Create one with + Import → New folder…</p>
        )}
        {error ? <p className="field-error" role="alert">{error}</p> : null}
        <div className="dialog-actions">
          <Button type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          {targets.length ? <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Moving…' : 'Move table'}</Button> : null}
        </div>
      </form>
    </Dialog>
  );
}
