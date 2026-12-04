// Folders (P-136, maintainer decision 2026-12-03): named groups of tables, like schemas in
// Snowflake. Each folder is a DuckDB schema of the in-memory database; `main` is the built-in
// Default folder. Exactly one folder is active: every query, import, analysis and suggestion works
// in it only (the session applies it before every operation; the folder guard refuses statements
// that reach outside it).
//
// Kept in this browser (localStorage `queryverdict.folders`): the folder NAMES and which one is
// active, so the structure survives a reload. The tables in them are kept only when "Keep imported
// datasets" is on (datasetKeeper.ts). Storage failures are tolerated.
import { createStore, type Store } from './createStore';
import type { EngineSession } from '../core/engine/session';
import { DEFAULT_SCHEMA } from '../core/query/folderGuard';
import type { WorksheetStorage } from './worksheetStore';

export const FOLDERS_STORAGE_KEY = 'queryverdict.folders';
/** The Default folder's schema (not `main`; see DEFAULT_SCHEMA). */
export const DEFAULT_FOLDER = DEFAULT_SCHEMA;
export const FOLDER_LIMITS = { maxFolders: 50, maxNameChars: 40 } as const;

/** Names DuckDB or the app reserve; a folder cannot use them. */
const RESERVED = new Set(['main', 'default', DEFAULT_SCHEMA, 'memory', 'system', 'temp', 'information_schema', 'pg_catalog']);

export interface FolderState {
  /** User folders (schema names), in creation order. Default (DEFAULT_FOLDER) is implicit. */
  readonly folders: readonly string[];
  /** The active folder: DEFAULT_FOLDER or one of `folders`. */
  readonly active: string;
  /**
   * Folders opened from a shared case (P-139): usable like any folder but not kept in this browser
   * until the user chooses to keep them (explicit consent before persistence).
   */
  readonly transient: readonly string[];
}

export interface FolderStore extends Store<FolderState> {
  /** Creates a folder (not activated). Returns the cleaned name or an error. */
  create(name: string, options?: { readonly transient?: boolean }): { ok: true; name: string } | { ok: false; error: string };
  /** Keeps a transient (shared case) folder in this browser from now on. */
  keep(name: string): void;
  /** Makes a folder active: queries, imports and suggestions move to it. */
  activate(name: string): void;
  /** Forgets a folder (after its schema was dropped). The active folder falls back to Default. */
  forget(name: string): void;
  /** Records that a folder's schema was renamed (P-140). */
  rename(from: string, to: string): void;
  /** Display name: the Default folder is "Default". */
  label(name: string): string;
}

/** A valid folder name: letters, digits and underscores, starting with a letter or underscore. */
export function validateFolderName(raw: string, existing: readonly string[]): { ok: true; name: string } | { ok: false; error: string } {
  const name = raw.trim();
  if (!name) return { ok: false, error: 'Enter a name.' };
  if (name.length > FOLDER_LIMITS.maxNameChars) return { ok: false, error: `Use at most ${FOLDER_LIMITS.maxNameChars} characters.` };
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return { ok: false, error: 'Use letters, digits and underscores, starting with a letter or underscore (it is used in SQL as a schema name).' };
  if (RESERVED.has(name.toLowerCase())) return { ok: false, error: `${name} is reserved. Choose another name.` };
  if (name.startsWith('__qv')) return { ok: false, error: 'Names starting with __qv are reserved.' };
  if (existing.some((f) => f.toLowerCase() === name.toLowerCase())) return { ok: false, error: `A folder named ${name} already exists.` };
  if (existing.length >= FOLDER_LIMITS.maxFolders) return { ok: false, error: `At most ${FOLDER_LIMITS.maxFolders} folders.` };
  return { ok: true, name };
}

function read(storage: WorksheetStorage | null): FolderState {
  try {
    const raw = storage?.getItem(FOLDERS_STORAGE_KEY);
    if (!raw) return { folders: [], active: DEFAULT_FOLDER, transient: [] };
    const v = JSON.parse(raw) as { version?: unknown; folders?: unknown; active?: unknown };
    if (v.version !== 1 || !Array.isArray(v.folders)) return { folders: [], active: DEFAULT_FOLDER, transient: [] };
    const folders: string[] = [];
    for (const f of v.folders.slice(0, FOLDER_LIMITS.maxFolders)) {
      if (typeof f === 'string') {
        const r = validateFolderName(f, folders);
        if (r.ok) folders.push(r.name);
      }
    }
    const active = typeof v.active === 'string' && folders.includes(v.active) ? v.active : DEFAULT_FOLDER;
    return { folders, active, transient: [] };
  } catch {
    return { folders: [], active: DEFAULT_FOLDER, transient: [] };
  }
}

export function createFolderStore(session: EngineSession, storage: WorksheetStorage | null): FolderStore {
  const store = createStore<FolderState>(read(storage));
  const get = () => store.getSnapshot();
  const apply = () => {
    session.setFolders(get().active, [DEFAULT_FOLDER, ...get().folders]);
    try {
      // Transient (shared case) folders are never written: only after the user keeps them.
      const kept = get().folders.filter((f) => !get().transient.includes(f));
      storage?.setItem(FOLDERS_STORAGE_KEY, JSON.stringify({ version: 1, folders: kept, active: kept.includes(get().active) ? get().active : DEFAULT_FOLDER }));
    } catch {
      // ignore: folders still work for this tab
    }
  };
  // The session applies the folders before its first operation (and after every engine restart).
  session.setFolders(get().active, [DEFAULT_FOLDER, ...get().folders]);
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    create(raw, options) {
      const r = validateFolderName(raw, get().folders);
      if (!r.ok) return r;
      store.set({ ...get(), folders: [...get().folders, r.name], transient: options?.transient ? [...get().transient, r.name] : get().transient });
      apply();
      return r;
    },
    activate(name) {
      if (name === get().active || (name !== DEFAULT_FOLDER && !get().folders.includes(name))) return;
      store.set({ ...get(), active: name });
      apply();
      // Results, previews and reports from the previous folder no longer describe what queries see.
      session.markDataChanged();
    },
    forget(name) {
      if (!get().folders.includes(name)) return;
      const wasActive = get().active === name;
      store.set({ folders: get().folders.filter((f) => f !== name), active: wasActive ? DEFAULT_FOLDER : get().active, transient: get().transient.filter((f) => f !== name) });
      apply();
      if (wasActive) session.markDataChanged();
    },
    keep(name) {
      if (!get().transient.includes(name)) return;
      store.set({ ...get(), transient: get().transient.filter((f) => f !== name) });
      apply();
    },
    rename(from, to) {
      if (!get().folders.includes(from)) return;
      const swap = (f: string) => (f === from ? to : f);
      store.set({ folders: get().folders.map(swap), active: swap(get().active), transient: get().transient.map(swap) });
      apply();
    },
    label: (name) => (name === DEFAULT_FOLDER ? 'Default' : name),
  };
}
