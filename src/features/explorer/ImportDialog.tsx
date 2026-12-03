import { useDeferredValue, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { admit } from '../../core/datasets/admission';
import { invalidRequestedName, resolveName } from '../../core/datasets/naming';
import { describeDetection, detectPasted, extensionOf, pastedDelimiter, pastedFile, pastedReason, utf8Length } from '../../core/datasets/pasted';
import type { DatasetEntry, DatasetFormat, PastedDelimiter } from '../../core/datasets/types';
import type { ReleaseProfile } from '../../core/profile/profile';
import type { ImportStore } from '../../stores/importStore';
import { isActiveStage } from '../../stores/importStore';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Dialog } from '../../ui/Dialog';
import { FileInput } from '../../ui/FileInput';
import { acceptAttribute, FORMAT_LABEL, formatBytes, formatNames, friendlyReason, importedBytes, JSON_NUMBER_NOTE, reviewFiles, STAGE } from './model';

export interface ImportDialogProps {
  readonly open: boolean;
  onClose(): void;
  readonly returnFocus: RefObject<HTMLElement | null>;
  readonly imports: ImportStore;
  readonly entries: readonly DatasetEntry[];
  readonly limits: ReleaseProfile['imports'];
  readonly engineReady: boolean;
  /** v1.1.0: display name of the folder new tables go into (the active folder), shown as one quiet line. */
  readonly targetFolder?: string;
}

const MIB = 1024 * 1024;
/** Default table name for pasted data (made unique with the file naming rules). */
const PASTED_BASE = 'pasted_data';
/** Pasted text longer than this is checked after typing settles (useDeferredValue). */
const LIVE_CHECK_CHARS = 200_000;

/**
 * Import dialog (UI_SPECIFICATION §3). Opens on the progress and outcome of every import that has
 * not been dismissed (so Cancel and the per-file results stay reachable after closing), or on the
 * file review when there is none. Admission and naming are previewed with the M03 rules; the
 * importer re-checks everything inside its operation and its per-file outcome is what is shown.
 */
export function ImportDialog({ open, onClose, returnFocus, imports, entries, limits, engineReady, targetFolder }: ImportDialogProps) {
  const [files, setFiles] = useState<File[]>([]);
  const [edits, setEdits] = useState<(string | undefined)[]>([]);
  const [reviewing, setReviewing] = useState(false);
  // Pasted data (v1.1.0): the text as typed, and the table name when the user edited it.
  const [pasteText, setPasteText] = useState('');
  const [pasteEdit, setPasteEdit] = useState<string | undefined>(undefined);
  const picker = useRef<HTMLInputElement>(null);
  const pasteBox = useRef<HTMLTextAreaElement>(null);
  const progressHeading = useRef<HTMLHeadingElement>(null);
  const batches = useSyncExternalStore(imports.subscribe, imports.getSnapshot);
  const base = useId();
  const showProgress = !reviewing && batches.length > 0;

  // Keep keyboard focus inside the dialog when it changes phase (review → progress).
  const wasProgress = useRef(showProgress);
  useEffect(() => {
    if (open && showProgress && !wasProgress.current) progressHeading.current?.focus();
    wasProgress.current = showProgress;
  }, [open, showProgress]);

  const taken = useMemo(() => new Set(entries.filter((e) => e.state === 'ready' || e.state === 'changed').map((e) => e.relation)), [entries]);
  const review = useMemo(() => reviewFiles(files, edits, taken, limits, importedBytes(entries)), [files, edits, taken, limits, entries]);
  const importable = review.filter((r) => r.importable);
  const blocking = review.some((r) => r.nameError);
  const items = batches.flatMap((b) => b.items.map((i) => ({ ...i, batch: b.id })));
  const active = batches.filter((b) => b.items.some((i) => isActiveStage(i.progress.stage)));
  const count = (stage: string) => items.filter((i) => i.progress.stage === stage).length;
  const formats = formatNames(limits.formats);
  const allowed: readonly DatasetFormat[] = limits.formats;
  const jsonEnabled = allowed.includes('json') || allowed.includes('ndjson');

  // Pasted data: the import is disabled until the detection has caught up with what is in the box.
  // Short text is checked on every keystroke; long text (a large paste) on a deferred copy.
  const deferredText = useDeferredValue(pasteText);
  const checked = pasteText.length > LIVE_CHECK_CHARS ? deferredText : pasteText;
  const detection = useMemo(() => (checked.trim() ? detectPasted(checked) : null), [checked]);
  const detecting = checked !== pasteText;
  const takenLower = useMemo(() => new Set([...taken].map((n) => n.toLowerCase())), [taken]);
  const pasteProposed = useMemo(() => resolveName(PASTED_BASE, takenLower), [takenLower]);
  const pasteEdited = pasteEdit?.trim();
  const pasteRequested = pasteEdited && pasteEdited !== pasteProposed ? pasteEdited : null;
  const pasteNameError =
    pasteEdit !== undefined && !pasteEdited ? 'Enter a table name.' : pasteRequested ? invalidRequestedName(pasteRequested, new Set(), takenLower) : null;
  const pasteName = pasteRequested ?? pasteProposed;
  const pasteBytes = detection?.ok ? utf8Length(detection.text) : 0;
  // The same admission as a file (format allowed by this build, per-file and combined size limits).
  const pasteAdmission = detection?.ok ? admit([{ name: `${pasteName}.${extensionOf(detection.format)}`, size: pasteBytes }], limits, importedBytes(entries))[0] : undefined;
  const pasteRefusal = pasteAdmission && !pasteAdmission.ok ? pastedReason(pasteAdmission.reason) : null;
  const pasteDataError = detection && !detection.ok ? detection.reason : pasteRefusal;
  const pasteReason = !engineReady ? 'Import is available when the engine is ready.'
    : !pasteText.trim() ? 'Paste or type data to import it.'
    : detecting ? 'Checking the pasted data…'
    : pasteDataError ? 'Correct the pasted data to continue.'
    : pasteNameError ? 'Correct the table name to continue.'
    : null;

  const reason = !engineReady ? 'Import is available when the engine is ready.'
    : !files.length ? `Choose at least one ${formats} file.`
    : blocking ? 'Correct the highlighted table names to continue.'
    : !importable.length ? 'None of the chosen files can be imported.'
    : null;

  const addFiles = (more: File[]) => {
    setFiles((f) => [...f, ...more]);
    setEdits((e) => [...e, ...more.map(() => undefined)]);
  };
  const removeAt = (i: number) => {
    setFiles((f) => f.filter((_, j) => j !== i));
    setEdits((e) => e.filter((_, j) => j !== i));
    picker.current?.focus();
  };
  const start = () => {
    if (reason) return;
    const reqs = review.map((r, i) => (r.importable ? { file: files[i] as File, ...(r.requested ? { requestedName: r.requested } : {}) } : null)).filter((x) => x !== null);
    imports.start(reqs);
    setFiles([]);
    setEdits([]);
    setReviewing(false);
  };
  const startPaste = () => {
    if (pasteReason || !detection?.ok) return;
    const delimiter = pastedDelimiter(detection);
    // The default name goes through the importer's own naming (re-resolved against the live
    // catalog, like a file's); an edited name is sent as requested and never changed silently.
    imports.start([{ file: pastedFile(detection, pasteName), ...(pasteRequested ? { requestedName: pasteRequested } : {}), ...(delimiter ? { delimiter } : {}) }]);
    setPasteText('');
    setPasteEdit(undefined);
    setReviewing(false);
  };
  const close = () => {
    for (const b of batches) if (b.settled) imports.dismiss(b.id);
    setReviewing(false);
    setFiles([]);
    setEdits([]);
    setPasteText('');
    setPasteEdit(undefined);
    onClose();
  };
  const reviewAgain = (batchId: number, file: File, requestedName?: string, delimiter?: PastedDelimiter) => {
    imports.dismiss(batchId);
    if (delimiter) {
      // Semicolon- or pipe-separated pasted text goes back to the paste box (as a file it would be
      // read as comma-separated CSV).
      void file.text().then((text) => {
        setPasteText(text);
        setPasteEdit(requestedName);
        setReviewing(true);
        requestAnimationFrame(() => pasteBox.current?.focus());
      });
      return;
    }
    setFiles([file]);
    setEdits([requestedName]);
    setReviewing(true);
  };

  return (
    <Dialog open={open} title="Import data" onClose={close} initialFocus={showProgress ? progressHeading : picker} returnFocus={returnFocus} wide>
      {showProgress ? (
        <div className="import-progress">
          <h3 className="dialog-subtitle" ref={progressHeading} tabIndex={-1}>
            Import progress
          </h3>
          <p className="dialog-text muted">
            {active.length ? 'Importing. You can close this dialog; imports continue and their results stay here.' : `Finished: ${count('done')} imported, ${count('failed')} failed, ${count('cancelled')} cancelled.`}
          </p>
          <ul className="file-list" aria-label="Import progress">
            {items.map((i) => (
              <li key={`${i.batch}-${i.progress.id}`} className="file-row" data-stage={i.progress.stage}>
                <div className="file-head">
                  <span className="file-name">{i.progress.fileName}</span>
                  <span className="file-status">
                    {i.progress.stage === 'done' ? (
                      <>
                        <Badge tone="success">Imported</Badge> as <span className="mono">{i.progress.relation}</span>
                      </>
                    ) : i.progress.stage === 'failed' ? (
                      <Badge tone="violation">Failed</Badge>
                    ) : i.progress.stage === 'cancelled' ? (
                      <Badge>Cancelled</Badge>
                    ) : (
                      <>
                        <Badge tone="info">{STAGE[i.progress.stage]}</Badge>
                        {i.progress.relation ? <> as <span className="mono">{i.progress.relation}</span></> : null}
                      </>
                    )}
                  </span>
                </div>
                {i.progress.stage === 'failed' ? <p className="field-error">{friendlyReason(i.progress.reason)}</p> : null}
                {(i.progress.stage === 'failed' || i.progress.stage === 'cancelled') && i.file && batches.find((b) => b.id === i.batch)?.settled ? (
                  <Button variant="quiet" className="btn-small" onClick={() => reviewAgain(i.batch, i.file as File, i.requestedName, i.delimiter)}>
                    Review again<span className="visually-hidden"> {i.progress.fileName}</span>
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="dialog-footer">
            <Button variant="quiet" onClick={() => setReviewing(true)} disabled={!engineReady}>
              Import more files
            </Button>
            <span className="actions-spacer" />
            {active.length ? (
              <Button variant="destructive" onClick={() => { for (const b of active) imports.cancel(b.id); }}>
                Cancel import
              </Button>
            ) : null}
            <Button variant={active.length ? 'secondary' : 'primary'} onClick={close}>
              {active.length ? 'Close' : 'Done'}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {targetFolder ? (
            <p className="dialog-text import-folder">
              Imports go into the folder <b>{targetFolder}</b>.
            </p>
          ) : null}
          <p className="dialog-text muted">{formats}, imported as session tables. Files and pasted data stay in this browser session; nothing is uploaded.</p>
          {jsonEnabled ? <p className="dialog-text muted">{JSON_NUMBER_NOTE}</p> : null}
          <section className="import-section" aria-labelledby={`${base}-files-title`}>
            <h3 className="dialog-subtitle import-section-title" id={`${base}-files-title`}>
              Choose files
            </h3>
            <FileInput
              ref={picker}
              label="Choose local files"
              accept={acceptAttribute(limits.formats)}
              hint={`Configured limits for this build: ${(limits.maxFileBytes / MIB).toFixed(0)} MiB per file, ${(limits.maxCombinedBytes / MIB).toFixed(0)} MiB in total. These are development limits, not a measured browser capacity.`}
              dropLabel="or drop files here"
              disabled={!engineReady}
              onFiles={addFiles}
            />
            {review.length ? (
              <ul className="file-list" aria-label="Files to import">
                {review.map((r, i) => {
                  const id = `${base}-name-${i}`;
                  return (
                    <li key={`${i}-${r.fileName}`} className="file-row" data-invalid={r.refusal || r.nameError ? true : undefined}>
                      <div className="file-head">
                        <span className="file-name">{r.fileName}</span>
                        <span className="file-meta">{formatBytes(r.bytes)}{r.format ? ` · ${FORMAT_LABEL[r.format]}` : ''}</span>
                        <Button variant="quiet" className="btn-small" onClick={() => removeAt(i)}>
                          Remove<span className="visually-hidden"> {r.fileName} from the list</span>
                        </Button>
                      </div>
                      {r.refusal ? (
                        <p className="field-error" id={`${id}-msg`}>
                          Not imported: {r.refusal}
                        </p>
                      ) : (
                        <div className="field field-inline">
                          <label htmlFor={id} className="field-label">
                            Table name<span className="visually-hidden"> for {r.fileName}</span>
                          </label>
                          <div className="field-body">
                            <input
                              id={id}
                              className="text-input mono"
                              value={edits[i] ?? r.proposed}
                              spellCheck={false}
                              autoComplete="off"
                              aria-invalid={r.nameError ? true : undefined}
                              aria-describedby={`${id}-msg`}
                              onChange={(e) => {
                                const v = e.currentTarget.value;
                                setEdits((all) => all.map((x, j) => (j === i ? v : x)));
                              }}
                            />
                            <p id={`${id}-msg`} className={r.nameError ? 'field-error' : 'field-hint'}>
                              {r.nameError ?? (r.requested ? 'Checked again when the import runs; it is never changed silently.' : 'Proposed name. If it is taken when the import runs, a number is added and the final name is shown.')}
                            </p>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : null}
            <div className="import-actions">
              <p className="footer-note" id={`${base}-reason`}>
                {reason ?? `${importable.length} ${importable.length === 1 ? 'file' : 'files'} ready to import.`}
              </p>
              <Button variant="primary" onClick={start} disabled={reason !== null} aria-describedby={`${base}-reason`}>
                Import
              </Button>
            </div>
          </section>
          <section className="import-section import-paste" aria-labelledby={`${base}-paste-title`}>
            <h3 className="dialog-subtitle import-section-title" id={`${base}-paste-title`}>
              Or paste data
            </h3>
            <div className="field">
              <label htmlFor={`${base}-paste`} className="field-label">
                Data to import
              </label>
              <textarea
                id={`${base}-paste`}
                ref={pasteBox}
                className="text-input mono paste-text"
                rows={7}
                value={pasteText}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                wrap="off"
                disabled={!engineReady}
                placeholder={'id,name,city\n1,Ada,London\n2,Grace,New York'}
                aria-invalid={!detecting && pasteDataError ? true : undefined}
                aria-describedby={`${base}-paste-hint ${base}-paste-detected`}
                onChange={(e) => setPasteText(e.currentTarget.value)}
              />
              <p id={`${base}-paste-hint`} className="field-hint">
                Delimited text with a header row (columns separated by commas, tabs, semicolons or pipes), a JSON array of objects, or one JSON object per line.
              </p>
              {!pasteText.trim() ? (
                <p id={`${base}-paste-detected`} className="field-hint paste-detected">
                  <span className="paste-detected-label">Detected:</span> nothing yet.
                </p>
              ) : detecting ? (
                <p id={`${base}-paste-detected`} className="field-hint paste-detected">
                  <span className="paste-detected-label">Detected:</span> checking…
                </p>
              ) : pasteDataError ? (
                <p id={`${base}-paste-detected`} className="field-error">
                  {pasteDataError}
                </p>
              ) : detection?.ok ? (
                <p id={`${base}-paste-detected`} className="field-hint paste-detected">
                  <span className="paste-detected-label">Detected:</span> {describeDetection(detection)} · {formatBytes(pasteBytes)}
                </p>
              ) : null}
            </div>
            <div className="field field-inline">
              <label htmlFor={`${base}-paste-name`} className="field-label">
                Table name<span className="visually-hidden"> for the pasted data</span>
              </label>
              <div className="field-body">
                <input
                  id={`${base}-paste-name`}
                  className="text-input mono"
                  value={pasteEdit ?? pasteProposed}
                  spellCheck={false}
                  autoComplete="off"
                  disabled={!engineReady}
                  aria-invalid={pasteNameError ? true : undefined}
                  aria-describedby={`${base}-paste-name-msg`}
                  onChange={(e) => setPasteEdit(e.currentTarget.value)}
                />
                <p id={`${base}-paste-name-msg`} className={pasteNameError ? 'field-error' : 'field-hint'}>
                  {pasteNameError ?? (pasteRequested ? 'Checked again when the import runs; it is never changed silently.' : 'Proposed name. If it is taken when the import runs, a number is added and the final name is shown.')}
                </p>
              </div>
            </div>
            <div className="import-actions">
              <p className="footer-note" id={`${base}-paste-reason`}>
                {pasteReason ?? `Ready to import as ${pasteName}.`}
              </p>
              <Button variant="primary" onClick={startPaste} disabled={pasteReason !== null} aria-describedby={`${base}-paste-reason`}>
                Import pasted data
              </Button>
            </div>
          </section>
          <div className="dialog-footer">
            <span className="actions-spacer" />
            <Button onClick={batches.length ? () => setReviewing(false) : close}>{batches.length ? 'Back to progress' : 'Cancel'}</Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
