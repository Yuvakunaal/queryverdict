import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { DEFAULT_FOLDER } from '../../stores/folderStore';
import type { EngineRuntime } from '../../app/bootstrap';
import { isActiveStage } from '../../stores/importStore';
import { Button } from '../../ui/Button';
import { DatasetTree } from './DatasetTree';
import { ImportDialog } from './ImportDialog';
import { Inspector, type InspectorTab } from './Inspector';
import { entryKey, isAmbiguous } from './model';
import { FolderPanel, NewFolderDialog } from './FolderPanel';
import { MenuButton } from '../../ui/MenuButton';
import { RelationshipsDialog } from './RelationshipsDialog';
import { MoveTableDialog, type RelocateResult } from './RelocateDialogs';
import type { Relocation } from '../../core/datasets/relocate';
import type { FolderStore } from '../../stores/folderStore';

const noSubscribe = () => () => undefined;
const noFolders = () => null;

/** The explorer's parts, placed by the workspace layout (M05). */
export interface ExplorerParts {
  /** The datasets sidebar (a drawer below 900 px). */
  readonly sidebar: ReactNode;
  /** Opens and closes the datasets drawer (shown only below 900 px). */
  readonly drawerToggle: ReactNode;
  /** The inspector for the selected dataset, or a prompt to select one. */
  readonly detail: ReactNode;
  /** The getting-started block while the workspace has no datasets (null otherwise). */
  readonly getStarted: ReactNode;
  /** The import dialog (rendered once, wherever the layout puts it). */
  readonly dialog: ReactNode;
  /** Name of the selected dataset, if any. */
  readonly selectedName: string | null;
}

export interface ExplorerOptions {
  /** Called when the user selects a dataset (the workspace shows the Dataset view). */
  onSelect?(): void;
  /** Loads the bundled demo (M13); the button is passed for focus return. */
  onLoadDemo?(opener: HTMLElement): void;
  /** Folders (P-136): when given, the sidebar lists them and the datasets are the active folder's. */
  folders?: FolderStore | null;
  /** Opens SQL in a new worksheet (a join written from a likely relationship, P-140). */
  onOpenSql?(sql: string, name: string): void;
  /** Opens the practice trap gallery (P-140). */
  onPractice?(): void;
  /** Renames a folder or moves a table (P-140). */
  onRelocate?(r: Relocation): RelocateResult;
}

/**
 * Dataset explorer (M04, placed in the M05 workspace): the datasets sidebar, the import dialog and
 * the inspector. All dataset state comes from the registry; import progress from the importer.
 */
export function useExplorer(runtime: EngineRuntime, options: ExplorerOptions = {}): ExplorerParts {
  const { datasets, imports, preview, announcer, profile } = runtime;
  const entries = useSyncExternalStore(datasets.registry.subscribe, datasets.registry.getSnapshot);
  const batches = useSyncExternalStore(imports.subscribe, imports.getSnapshot);
  const engine = useSyncExternalStore(runtime.engine.subscribe, runtime.engine.getSnapshot);
  const report = useSyncExternalStore(runtime.reports.subscribe, runtime.reports.getSnapshot);
  const engineReady = engine.state.kind === 'ready' || engine.state.kind === 'busy';
  const folderStore = options.folders ?? null;
  const folderState = useSyncExternalStore(folderStore?.subscribe ?? noSubscribe, folderStore?.getSnapshot ?? noFolders);
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [tab, setTab] = useState<InspectorTab>('schema');
  const [importOpen, setImportOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // New folder (from the Import menu): each opening mounts a fresh dialog.
  const [newFolder, setNewFolder] = useState({ open: false, key: 0 });
  const [relationships, setRelationships] = useState(false);
  const relationshipsButton = useRef<HTMLButtonElement>(null);
  const [moving, setMoving] = useState<{ relation: string; from: string } | null>(null);
  const moveOpener = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const sidebarImport = useRef<HTMLButtonElement>(null);
  const datasetsHeading = useRef<HTMLHeadingElement>(null);

  const entry = entries.find((e) => entryKey(e) === selected) ?? null;
  const importing = batches.flatMap((b) => b.items.filter((i) => isActiveStage(i.progress.stage)));

  // A removed or vanished selection: drop its preview and keep keyboard focus in the explorer
  // (focus would otherwise fall back to the page when the inspector disappears).
  const shown = useRef(false);
  useEffect(() => {
    if (shown.current && !entry) {
      preview.clear();
      const a = document.activeElement;
      const kept = a instanceof HTMLElement && a.isConnected && (a.closest('#datasets-panel') !== null || a.closest('dialog[open]') !== null);
      if (!kept) datasetsHeading.current?.focus();
    }
    shown.current = entry !== null;
  }, [entry, preview]);

  // After choosing a dataset in the narrow drawer (which then closes), focus moves to the inspector
  // heading so keyboard users continue from what they selected instead of the page.
  const focusInspector = useRef(false);
  useEffect(() => {
    if (focusInspector.current && entry) {
      focusInspector.current = false;
      document.getElementById('inspector-title')?.focus();
    }
  }, [entry, drawerOpen]);

  const onSelect = options.onSelect;
  const select = useCallback((key: string) => {
    if (key !== selected) {
      preview.clear(); // selecting never starts work; any previous preview is discarded
      setTab('schema');
    }
    setSelected(key);
    onSelect?.();
    if (drawerOpen) {
      focusInspector.current = true;
      setDrawerOpen(false);
    }
  }, [selected, preview, drawerOpen, onSelect]);

  const toggle = useCallback((key: string) => {
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }, []);

  // Focus returns to the control that opened the dialog, or to "+ Import" when that control is gone
  // (the empty state is replaced once datasets exist).
  const returnFocus = useMemo(() => ({
    get current(): HTMLElement | null {
      return opener.current?.isConnected ? opener.current : sidebarImport.current;
    },
  }), []);

  const openImport = (from: HTMLElement | null) => {
    opener.current = from ?? sidebarImport.current;
    setImportOpen(true);
  };

  const drawerToggle = (
    <Button className="drawer-toggle" aria-expanded={drawerOpen} aria-controls="datasets-panel" onClick={() => setDrawerOpen((o) => !o)}>
      Datasets ({entries.length})
    </Button>
  );

  const sidebar = (
    <aside id="datasets-panel" className="sidebar" data-open={drawerOpen || undefined} aria-labelledby="datasets-heading">
      <div className="sidebar-head">
        <h2 id="datasets-heading" ref={datasetsHeading} tabIndex={-1}>
          <span id="datasets-title">Datasets</span> {entries.length ? <span className="count">{entries.length}</span> : null}
        </h2>
        {options.folders ? (
          <MenuButton
            label="+ Import"
            title="Import a dataset or create a folder"
            className="btn btn-small"
            align="end"
            disabled={!engineReady}
            buttonRef={sidebarImport}
            items={[
              { label: 'Import dataset…', run: () => openImport(sidebarImport.current) },
              { label: 'New folder…', run: () => setNewFolder((n) => ({ open: true, key: n.key + 1 })) },
            ]}
          >
            + Import
          </MenuButton>
        ) : (
          <Button ref={sidebarImport} className="btn-small" onClick={(e) => openImport(e.currentTarget)} disabled={!engineReady}>
            + Import
          </Button>
        )}
      </div>
      {!engineReady ? <p className="sidebar-note">Import is available when the engine is ready.</p> : null}
      {options.folders ? <FolderPanel folders={options.folders} registry={datasets.registry} engineReady={engineReady} announce={announcer.announce} {...(options.onRelocate ? { onRename: (from: string, to: string) => options.onRelocate!({ kind: 'rename-folder', from, to }) } : {})} /> : null}
      {options.folders ? <p className="fd-in">Tables in <strong>{options.folders.label(folderState?.active ?? DEFAULT_FOLDER)}</strong></p> : null}
      {options.onOpenSql && entries.filter((e) => e.state === 'ready' && e.kind === 'table').length > 1 ? (
        <Button ref={relationshipsButton} className="btn-small rel-open" variant="quiet" onClick={() => setRelationships(true)} disabled={!engineReady}>
          Find likely relationships
        </Button>
      ) : null}
      <div className="sidebar-list">
        {entries.length || importing.length ? (
          <DatasetTree entries={entries} importing={importing} selected={selected} expanded={expanded} onSelect={select} onToggle={toggle} onShowImports={() => openImport(null)} />
        ) : (
          <p className="sidebar-note">No datasets yet.</p>
        )}
      </div>
      <div className="sidebar-foot">
        <strong>Session tables</strong>
        <p>Reloading clears them, unless Keep imported datasets is on (Settings).</p>
      </div>
    </aside>
  );

  const detail = (
    <div className="explorer-main">
      {entry ? (
        <Inspector session={runtime.session} {...(options.onRelocate && options.folders && entry.identity ? { onMove: (el: HTMLElement) => {
          moveOpener.current = el;
          setMoving({ relation: entry.relation, from: entry.identity!.schema });
        } } : {})} entry={entry} qualified={isAmbiguous(entry, entries)} tab={tab} onTab={setTab} registry={datasets.registry} imports={imports} preview={preview} announcer={announcer} profile={profile} engineReady={engineReady} report={report} />
      ) : (
        <section className="empty-state" aria-labelledby="explorer-empty">
          <h2 id="explorer-empty">Select a dataset</h2>
          <p className="muted">
            {entries.length
              ? 'Choose a dataset in the list to see its schema. Sample rows are read only when you ask for a preview.'
              : 'Import a CSV, TSV, JSON, NDJSON or Parquet file, then choose it in the Datasets list to see its schema.'}
          </p>
        </section>
      )}
    </div>
  );

  const getStarted = entries.length ? null : (
    <section className="empty-state" aria-labelledby="get-started">
      <h2 id="get-started">Get started</h2>
      <p>Files stay in this browser session.</p>
      <div className="get-started-actions">
        <Button variant="primary" onClick={(e) => openImport(e.currentTarget)} disabled={!engineReady}>
          Import files
        </Button>
        {options.onLoadDemo ? (
          <Button onClick={(e) => options.onLoadDemo?.(e.currentTarget)}>Load demo</Button>
        ) : null}
        {options.onPractice ? (
          <Button variant="quiet" onClick={() => options.onPractice?.()}>Practice traps</Button>
        ) : null}
      </div>
      <ol className="next-steps">
        <li>Import one or more CSV, TSV, JSON, NDJSON or Parquet files as session tables.</li>
        <li>Select a dataset to see its columns and types.</li>
        <li>Preview its first rows when you need them.</li>
      </ol>
    </section>
  );

  const dialog = (
    <>
      <ImportDialog open={importOpen} onClose={() => setImportOpen(false)} returnFocus={returnFocus} imports={imports} entries={entries} limits={profile.imports} engineReady={engineReady} {...(folderStore ? { targetFolder: folderStore.label(folderState?.active ?? DEFAULT_FOLDER) } : {})} />
      {relationships ? (
        <RelationshipsDialog runtime={runtime} returnFocus={relationshipsButton} onClose={() => setRelationships(false)} onWriteJoin={(sql, name) => {
          setRelationships(false);
          options.onOpenSql?.(sql, name);
        }} />
      ) : null}
      {moving && options.folders && options.onRelocate ? (
        <MoveTableDialog relation={moving.relation} from={moving.from} folders={options.folders.getSnapshot().folders} label={options.folders.label} returnFocus={moveOpener} onClose={() => setMoving(null)}
          onMove={(relation, from, to) => options.onRelocate!({ kind: 'move-table', relation, from, to })} announce={announcer.announce} />
      ) : null}
      {options.folders ? <NewFolderDialog key={newFolder.key} open={newFolder.open} folders={options.folders} registry={datasets.registry} returnFocus={sidebarImport} onClose={() => setNewFolder((n) => ({ ...n, open: false }))} announce={announcer.announce} /> : null}
    </>
  );

  return { sidebar, drawerToggle, detail, getStarted, dialog, selectedName: entry?.relation ?? null };
}
