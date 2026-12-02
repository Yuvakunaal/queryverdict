// Keeping imported datasets across reloads (P-129, maintainer decision 2026-11-28; opt-in, off by
// default). While "Keep imported datasets in this browser" is on, a copy of each imported file's
// bytes is written to the browser's private file storage (the Origin Private File System, OPFS:
// local to this site and browser, never uploaded). After a reload the copies are imported again
// through the normal transactional importer, under their earlier names. Removing a dataset deletes
// its copy; turning the setting off deletes every copy. The bundled demo needs no copy: when it
// was loaded, its tables are loaded again from the bundled files (tables only, never the example
// query, so restored SQL is not replaced). Engine restarts within the tab are unaffected (they use
// the File the tab already holds). Nothing here runs user SQL.
import { createStore, type Store } from './createStore';
import type { DatasetEntry, DatasetFormat, DatasetRegistry } from '../core/datasets/types';
import type { FileImporter } from '../core/datasets/importer';
import type { EngineSession } from '../core/engine/session';
import type { WorksheetStorage } from './worksheetStore';

export const KEEP_SETTING_KEY = 'queryverdict.keepDatasets';
export const KEPT_MANIFEST_KEY = 'queryverdict.keptDatasets';
export const DEMO_FLAG_KEY = 'queryverdict.demoLoaded';
const DIR = 'queryverdict-datasets';

export interface KeptDataset {
  readonly relation: string;
  readonly fileName: string;
  readonly format: DatasetFormat;
  readonly bytes: number;
  /** File name inside the private directory. */
  readonly stored: string;
}

export interface KeeperState {
  /** Why keeping is not possible in this browser, or null. */
  readonly unsupported: string | null;
  readonly enabled: boolean;
  readonly kept: readonly KeptDataset[];
  /** A restore after reload is in progress. */
  readonly restoring: boolean;
  /** The last problem (a copy or restore that failed), in words. */
  readonly problem: string | null;
}

export interface DatasetKeeper extends Store<KeeperState> {
  setEnabled(on: boolean): Promise<void>;
  /** Deletes every stored copy (the setting stays as it is). */
  clear(): Promise<void>;
  dispose(): void;
}

/** The OPFS API surface used here (feature-detected). */
interface Opfs {
  dir(): Promise<FileSystemDirectoryHandle>;
}

/** OPFS with writable files, or the reason it is unavailable. */
export function detectOpfs(nav: Navigator | undefined = typeof navigator === 'undefined' ? undefined : navigator): Opfs | string {
  const storage = nav?.storage as (StorageManager & { getDirectory?: () => Promise<FileSystemDirectoryHandle> }) | undefined;
  if (!storage || typeof storage.getDirectory !== 'function') return 'This browser does not provide private file storage (OPFS).';
  if (typeof FileSystemFileHandle === 'undefined' || !('createWritable' in FileSystemFileHandle.prototype)) return 'This browser cannot write files to its private file storage (OPFS) from the page.';
  return { dir: async () => (await (storage.getDirectory as () => Promise<FileSystemDirectoryHandle>)()).getDirectoryHandle(DIR, { create: true }) };
}

const readJson = <T,>(storage: WorksheetStorage | null, key: string, fallback: T): T => {
  try {
    const raw = storage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

const FORMATS: readonly DatasetFormat[] = ['csv', 'tsv', 'json', 'ndjson', 'parquet'];
function validManifest(v: unknown): KeptDataset[] {
  if (!Array.isArray(v)) return [];
  return v.filter((k): k is KeptDataset => !!k && typeof k === 'object' && typeof k.relation === 'string' && typeof k.fileName === 'string' && typeof k.stored === 'string' && typeof k.bytes === 'number' && FORMATS.includes(k.format) && /^[A-Za-z0-9_.-]+$/.test(k.stored));
}

export interface KeeperDeps {
  readonly registry: DatasetRegistry;
  readonly importer: FileImporter;
  readonly session: EngineSession;
  announce(message: string): void;
  /** Loads the demo's tables only (no example query), for a reload after the demo was loaded. */
  restoreDemo(): void;
  readonly storage: WorksheetStorage | null;
  readonly opfs?: Opfs | string;
}

export function createDatasetKeeper(deps: KeeperDeps): DatasetKeeper {
  const opfs = deps.opfs ?? detectOpfs();
  const unsupported = typeof opfs === 'string' ? opfs : null;
  const store = createStore<KeeperState>({
    unsupported,
    enabled: !unsupported && deps.storage?.getItem(KEEP_SETTING_KEY) === '1',
    kept: validManifest(readJson(deps.storage, KEPT_MANIFEST_KEY, [])),
    restoring: false,
    problem: null,
  });
  const patch = (p: Partial<KeeperState>) => store.set({ ...store.getSnapshot(), ...p });
  const saveManifest = (kept: readonly KeptDataset[]) => {
    patch({ kept });
    try {
      if (kept.length) deps.storage?.setItem(KEPT_MANIFEST_KEY, JSON.stringify(kept));
      else deps.storage?.removeItem(KEPT_MANIFEST_KEY);
    } catch {
      // ignore
    }
  };
  const dir = async () => (typeof opfs === 'string' ? null : opfs.dir());
  let busy: Promise<void> = Promise.resolve();
  const serial = (f: () => Promise<void>) => (busy = busy.then(f, f));

  const copy = (relation: string) =>
    serial(async () => {
      const s = store.getSnapshot();
      if (!s.enabled || s.kept.some((k) => k.relation.toLowerCase() === relation.toLowerCase())) return;
      const f = deps.registry.fileOf(relation);
      if (!f || f.origin !== 'imported') return;
      try {
        const d = await dir();
        if (!d) return;
        const stored = `${relation.replace(/[^A-Za-z0-9_-]/g, '_')}-${Date.now().toString(36)}.${f.format}`;
        const handle = await d.getFileHandle(stored, { create: true });
        const w = await (handle as FileSystemFileHandle & { createWritable(): Promise<FileSystemWritableFileStream> }).createWritable();
        await w.write(f.file);
        await w.close();
        if (!store.getSnapshot().enabled) {
          await d.removeEntry(stored).catch(() => undefined);
          return;
        }
        saveManifest([...store.getSnapshot().kept, { relation, fileName: f.file.name, format: f.format, bytes: f.file.size, stored }]);
      } catch (e) {
        patch({ problem: `Could not keep a copy of ${relation}: ${e instanceof Error ? e.message : String(e)}. It stays in this tab only.` });
      }
    });

  const drop = (relation: string) =>
    serial(async () => {
      const k = store.getSnapshot().kept.find((x) => x.relation.toLowerCase() === relation.toLowerCase());
      if (!k) return;
      saveManifest(store.getSnapshot().kept.filter((x) => x !== k));
      try {
        await (await dir())?.removeEntry(k.stored);
      } catch {
        // already gone
      }
    });

  const clearAll = () =>
    serial(async () => {
      const kept = store.getSnapshot().kept;
      saveManifest([]);
      const d = await dir().catch(() => null);
      for (const k of kept) await d?.removeEntry(k.stored).catch(() => undefined);
    });

  // Restore after a reload: once the engine is first ready, import the kept copies again.
  const restore = () =>
    serial(async () => {
      const s = store.getSnapshot();
      if (!s.enabled || !s.kept.length) return;
      patch({ restoring: true });
      const d = await dir().catch(() => null);
      let ok = 0;
      const failed: string[] = [];
      const kept: KeptDataset[] = [];
      for (const k of s.kept) {
        try {
          if (!d) throw new Error('private file storage unavailable');
          const file = new File([await (await d.getFileHandle(k.stored)).getFile()], k.fileName);
          const r = await deps.importer.run(file, k.format, k.relation, undefined, 'imported').result;
          if (r.terminal.status !== 'ok') throw new Error(r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : r.terminal.status);
          ok++;
          kept.push(k);
        } catch (e) {
          failed.push(`${k.relation} (${e instanceof Error ? e.message : String(e)})`);
          kept.push(k); // the copy stays; the user can remove it or try again after a reload
        }
      }
      patch({ restoring: false, ...(failed.length ? { problem: `Not restored: ${failed.join('; ')}.` } : {}) });
      saveManifest(kept);
      if (ok) deps.announce(`Restored ${ok} dataset${ok === 1 ? '' : 's'} kept in this browser.${failed.length ? ` ${failed.length} could not be restored.` : ''}`);
      else if (failed.length) deps.announce(`Datasets kept in this browser could not be restored: ${failed.join('; ')}.`);
    });

  // Follow the registry: copy new imports, drop copies of removed datasets, track the demo.
  let listed = new Set<string>();
  let demoListed = false;
  let restored = false;
  const onRegistry = () => {
    const entries: readonly DatasetEntry[] = deps.registry.getSnapshot();
    if (!restored) return; // nothing to compare before the restore ran
    const now = new Set(entries.map((e) => e.relation.toLowerCase()));
    for (const e of entries) if (e.origin === 'imported' && e.state === 'ready') void copy(e.relation);
    for (const r of listed) if (!now.has(r)) void drop(r);
    listed = now;
    const demo = entries.some((e) => e.origin === 'demo');
    try {
      if (demo && !demoListed) deps.storage?.setItem(DEMO_FLAG_KEY, '1');
      if (!demo && demoListed) deps.storage?.removeItem(DEMO_FLAG_KEY);
    } catch {
      // ignore
    }
    demoListed = demo;
  };
  const offRegistry = deps.registry.subscribe(onRegistry);
  const offSession = deps.session.subscribe((e) => {
    if (e.type !== 'ready' || restored) return;
    restored = true;
    let demoFlag = false;
    try {
      demoFlag = deps.storage?.getItem(DEMO_FLAG_KEY) === '1';
    } catch {
      // ignore
    }
    if (demoFlag) deps.restoreDemo();
    void restore().then(() => onRegistry());
  });

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    async setEnabled(on) {
      if (unsupported) return;
      patch({ enabled: on, problem: null });
      try {
        if (on) deps.storage?.setItem(KEEP_SETTING_KEY, '1');
        else deps.storage?.removeItem(KEEP_SETTING_KEY);
      } catch {
        // ignore
      }
      if (on) {
        for (const e of deps.registry.getSnapshot()) if (e.origin === 'imported' && e.state === 'ready') void copy(e.relation);
        await busy;
      } else {
        await clearAll();
      }
    },
    async clear() {
      await clearAll();
    },
    dispose() {
      offRegistry();
      offSession();
    },
  };
}
