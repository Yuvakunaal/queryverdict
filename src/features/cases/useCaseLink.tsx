import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { FolderInput, Share2 } from 'lucide-react';
import type { EngineRuntime } from '../../app/bootstrap';
import type { Studio } from '../../app/studio';
import { closeCase, keepCase, restoreCase, verifyInvestigation } from '../../app/caseLink';
import { CASE_FILE_EXTENSION, CaseFormatError, decodeFile, decodeFragment } from '../../core/cases/codec';
import { CASE_HASH_PREFIX, type Navigation, type View } from '../../stores/navigation';
import type { WorkspaceStore } from '../../stores/workspaceStore';
import { CaseBanner } from './CaseBanner';
import { CaseViewer } from './CaseViewer';
import { ShareDialog } from './ShareDialog';

/** The hash a case opened from a FILE uses, so the viewer shows it without a payload in the URL. */
const FILE_HASH = `${CASE_HASH_PREFIX}file`;

export interface CaseLinkParts {
  /** The full-page Case Viewer (shown on the `case` view). */
  readonly viewer: ReactNode;
  /** The banner of the opened case (null when none is open). */
  readonly banner: ReactNode;
  /** Header buttons: Share and Open case. */
  readonly headerActions: ReactNode;
  /** The Share dialog (rendered once). */
  readonly dialog: ReactNode;
  /** Opens the Share dialog in Investigation mode (Verdict panel). */
  shareInvestigation(opener: HTMLElement): void;
}

const message = (e: unknown) => (e instanceof CaseFormatError ? e.message : e instanceof Error ? e.message : String(e));

/** CaseLink in the app (P-139): share, open (link or file), restore, keep, close, verify. */
export function useCaseLink(runtime: EngineRuntime, studio: Studio, workspace: WorkspaceStore, navigation: Navigation, view: View): CaseLinkParts {
  const state = useSyncExternalStore(studio.cases.subscribe, studio.cases.getSnapshot);
  const engine = useSyncExternalStore(runtime.engine.subscribe, runtime.engine.getSnapshot);
  const engineReady = engine.state.kind === 'ready' || engine.state.kind === 'busy';
  const [shareOpen, setShareOpen] = useState<'workspace' | 'investigation' | null>(null);
  const shareOpener = useRef<HTMLElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { cases } = studio;
  const announce = runtime.announcer.announce;

  // An incoming link: decode and validate it (nothing runs, nothing in the workspace changes).
  // The hash is tracked so a second link pasted into a tab already on the case view is decoded too.
  const decodedHash = useRef<string | null>(null);
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const sync = () => setHash(window.location.hash);
    window.addEventListener('hashchange', sync);
    return () => window.removeEventListener('hashchange', sync);
  }, []);
  useEffect(() => {
    if (view !== 'case') return;
    if (hash === FILE_HASH || decodedHash.current === hash) return;
    decodedHash.current = hash;
    let alive = true;
    cases.patch({ incoming: { status: 'decoding', source: 'link' } });
    decodeFragment(hash)
      .then((decoded) => {
        if (!alive) return;
        const compressed = new Uint8Array(decoded.sizes.compressed);
        cases.patch({ incoming: { status: 'ready', source: 'link', decoded, compressed: rawFromHash(hash) ?? compressed } });
      })
      .catch((e: unknown) => alive && cases.patch({ incoming: { status: 'error', source: 'link', message: message(e) } }));
    return () => {
      // An interrupted decode (StrictMode's second mount, a new link) is not "done": forget it so
      // the next run decodes again instead of waiting on a result that was discarded.
      alive = false;
      if (decodedHash.current === hash) decodedHash.current = null;
    };
  }, [view, hash, cases]);

  const openFile = useCallback(async (file: File) => {
    cases.patch({ incoming: { status: 'decoding', source: 'file' } });
    window.location.hash = FILE_HASH;
    try {
      const decoded = await decodeFile(file);
      cases.patch({ incoming: { status: 'ready', source: 'file', decoded, compressed: new Uint8Array(await file.arrayBuffer()), fileName: file.name } });
    } catch (e) {
      cases.patch({ incoming: { status: 'error', source: 'file', message: message(e) } });
    }
  }, [cases]);

  const open = useCallback(async (reproduce: boolean) => {
    const inc = cases.getSnapshot().incoming;
    if (inc?.status !== 'ready') return;
    try {
      const previous = cases.getSnapshot().opened;
      if (previous) {
        cases.patch({ restoring: 'Closing the open case' });
        await closeCase(runtime, studio, previous);
        cases.patch({ opened: null, verification: null });
      }
      cases.patch({ restoring: 'Restoring the case' });
      const opened = await restoreCase(runtime, studio, workspace, inc.decoded, (step) => cases.patch({ restoring: step }));
      cases.patch({ opened, incoming: null, restoring: null, verification: null });
      decodedHash.current = null;
      navigation.go('workspace');
      announce(`Shared ${opened.header.mode} opened in the folder ${opened.folder}. Changes affect your copy only.`);
      if (reproduce && opened.header.investigation) {
        cases.patch({ verifying: true, showVerification: true });
        const v = await verifyInvestigation(runtime, opened);
        cases.patch({ verification: v.verification, verifying: false });
        announce(v.verification.reason);
      }
    } catch (e) {
      cases.patch({ restoring: null, verifying: false });
      announce(`The case was not opened: ${message(e)} Your workspace is unchanged.`);
      cases.patch({ incoming: { status: 'error', source: inc.source, message: `The case was not opened: ${message(e)}` } });
    }
  }, [cases, runtime, studio, workspace, navigation, announce]);

  const close = useCallback(() => {
    cases.patch({ incoming: null });
    decodedHash.current = null;
    navigation.go('workspace');
  }, [cases, navigation]);

  const verifyNow = useCallback(async () => {
    const opened = cases.getSnapshot().opened;
    if (!opened) return;
    cases.patch({ verifying: true });
    try {
      const v = await verifyInvestigation(runtime, opened);
      cases.patch({ verification: v.verification, verifying: false });
      announce(v.verification.reason);
    } catch (e) {
      cases.patch({ verifying: false });
      announce(`Reproduction did not run: ${message(e)}`);
    }
  }, [cases, runtime, announce]);

  const viewer = view === 'case' ? (
    <CaseViewer incoming={state.incoming} engineReady={engineReady} restoring={state.restoring} otherOpen={state.opened !== null} engineVersion={engine.info?.duckdb ?? null} onOpen={(r) => void open(r)} onClose={close} />
  ) : null;

  const banner = state.opened ? (
    <CaseBanner
      opened={state.opened}
      verification={state.verification}
      verifying={state.verifying}
      engineReady={engineReady}
      showDetails={state.showVerification}
      onDetailsShown={() => cases.patch({ showVerification: false })}
      onVerify={() => void verifyNow()}
      onKeep={() => {
        const o = cases.getSnapshot().opened;
        if (!o) return;
        cases.patch({ opened: keepCase(studio, o) });
        announce(`Kept the case in this browser: the folder ${o.folder} and its worksheets stay after a reload (turn on Keep imported datasets in Settings to keep its tables too).`);
      }}
      onClose={() => {
        const o = cases.getSnapshot().opened;
        if (!o) return;
        void closeCase(runtime, studio, o).then(() => {
          cases.patch({ opened: null, verification: null });
          announce(o.kept ? 'Closed the case; its folder stays.' : 'Closed the shared case. Your workspace is as it was.');
        });
      }}
    />
  ) : null;

  const headerActions = (
    <>
      <button type="button" className="st-share" onClick={(e) => {
        shareOpener.current = e.currentTarget;
        setShareOpen('workspace');
      }} aria-haspopup="dialog" title="Share your workspace or a reproducible SQL investigation">
        <Share2 size={14} aria-hidden="true" />
        <span className="st-share-label">Share</span>
      </button>
      <button type="button" className="st-icon-btn" aria-label="Open a case file" title={`Open a shared case (${CASE_FILE_EXTENSION} file)`} onClick={() => fileInput.current?.click()}>
        <FolderInput size={16} aria-hidden="true" />
      </button>
      <input ref={fileInput} type="file" accept={`${CASE_FILE_EXTENSION},application/gzip,application/octet-stream`} hidden tabIndex={-1} aria-hidden="true" onChange={(e) => {
        const f = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        if (f) void openFile(f);
      }} />
    </>
  );

  const dialog = (
    <ShareDialog open={shareOpen !== null} initialMode={shareOpen ?? 'workspace'} runtime={runtime} studio={studio} returnFocus={shareOpener} onClose={() => setShareOpen(null)} announce={announce} />
  );

  return {
    viewer, banner, headerActions, dialog,
    shareInvestigation(opener) {
      shareOpener.current = opener;
      setShareOpen('investigation');
    },
  };
}

/** The compressed bytes of a link (for Export from the viewer), or null. */
function rawFromHash(hash: string): Uint8Array | null {
  const m = /^#case=v1\.gz\.([A-Za-z0-9_-]+)$/.exec(hash);
  if (!m) return null;
  try {
    const b64 = (m[1] as string).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}
