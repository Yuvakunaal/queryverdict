// SQL worksheets (Studio, P-126): several named query buffers shown as tabs above the editor.
// The ACTIVE worksheet's text is the workspace's single query buffer (workspaceStore.sql), so Run
// SQL, Analyze, report currency and every earlier behaviour work unchanged; switching worksheets
// swaps that buffer. Kept in this browser (localStorage key `queryverdict.worksheets`): each
// worksheet's name and last SAVED text, and, while "Keep SQL drafts" is on (the default, P-129),
// its current text, so a refresh restores what was typed. Never results or data. Storage
// failures are tolerated.
import { createStore, type Store } from './createStore';

export interface Worksheet {
  readonly id: string;
  readonly name: string;
  /** Current text (the editor's, for the active worksheet). */
  readonly sql: string;
  /** Text at the last Save (what is kept in the browser). */
  readonly saved: string;
  /** Opened from a shared case (P-139): never written to the browser until kept or saved. */
  readonly transient?: true;
}

export interface WorksheetState {
  readonly worksheets: readonly Worksheet[];
  readonly activeId: string;
  /** Keep every worksheet's current text (drafts) across reloads (P-129). */
  readonly keepDrafts: boolean;
}

export const WORKSHEETS_STORAGE_KEY = 'queryverdict.worksheets';
/** Bounds on what is kept in the browser (storage is small and shared with other sites' quota). */
export const WORKSHEET_LIMITS = { maxWorksheets: 50, maxSavedChars: 200_000, maxNameChars: 60 } as const;

export type WorksheetStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export interface WorksheetStore extends Store<WorksheetState> {
  readonly active: () => Worksheet;
  /** Opens a new worksheet after the others and makes it active; returns its id. */
  create(name?: string, sql?: string, options?: { readonly transient?: boolean }): string;
  /** Keeps a transient (shared case) worksheet like any other from now on. */
  keep(id: string): void;
  activate(id: string): void;
  /** Records the active worksheet's current text (called on every editor change). */
  setActiveSql(sql: string): void;
  rename(id: string, name: string): { ok: true } | { ok: false; error: string };
  /** Closes a worksheet; the last one is replaced by a new empty worksheet. */
  close(id: string): void;
  /** Saves the active worksheet: its text becomes the saved text and is kept in this browser. */
  save(id?: string): { ok: true } | { ok: false; error: string };
  /** Forgets every saved worksheet in this browser (open worksheets stay in this tab). */
  clearSaved(): void;
  /** Turns draft keeping on or off (off also removes the stored drafts). */
  setKeepDrafts(on: boolean): void;
}

const uid = () => `ws-${Math.random().toString(36).slice(2, 10)}`;

/** A valid worksheet name: trimmed, a trailing ".sql" removed, at most 60 characters, not empty. */
export function cleanName(name: string): string | null {
  const n = name.trim().replace(/\.sql$/i, '').trim();
  if (!n || n.length > WORKSHEET_LIMITS.maxNameChars || /[\u0000-\u001f]/.test(n)) return null;
  return n;
}

/** Reads saved worksheets; anything malformed is ignored (never thrown). */
export function readSaved(storage: WorksheetStorage | null): WorksheetState | null {
  try {
    const raw = storage?.getItem(WORKSHEETS_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { version?: unknown; worksheets?: unknown; activeId?: unknown; keepDrafts?: unknown };
    if (v.version !== 1 || !Array.isArray(v.worksheets)) return null;
    const worksheets: Worksheet[] = [];
    for (const w of v.worksheets.slice(0, WORKSHEET_LIMITS.maxWorksheets)) {
      if (!w || typeof w !== 'object') continue;
      const { id, name, saved, draft } = w as Record<string, unknown>;
      const clean = typeof name === 'string' ? cleanName(name) : null;
      if (typeof id !== 'string' || !clean || typeof saved !== 'string' || saved.length > WORKSHEET_LIMITS.maxSavedChars) continue;
      const text = v.keepDrafts !== false && typeof draft === 'string' && draft.length <= WORKSHEET_LIMITS.maxSavedChars ? draft : saved;
      worksheets.push({ id, name: clean, sql: text, saved });
    }
    if (!worksheets.length) return null;
    const activeId = typeof v.activeId === 'string' && worksheets.some((w) => w.id === v.activeId) ? v.activeId : (worksheets[0] as Worksheet).id;
    return { worksheets, activeId, keepDrafts: v.keepDrafts !== false };
  } catch {
    return null;
  }
}

/** The next free default name: worksheet_1, worksheet_2, … */
export function nextName(worksheets: readonly Pick<Worksheet, 'name'>[], base = 'worksheet'): string {
  const taken = new Set(worksheets.map((w) => w.name.toLowerCase()));
  for (let i = 1; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}

export function createWorksheetStore(storage: WorksheetStorage | null = null): WorksheetStore {
  const first: Worksheet = { id: uid(), name: 'worksheet_1', sql: '', saved: '' };
  const store = createStore<WorksheetState>(readSaved(storage) ?? { worksheets: [first], activeId: first.id, keepDrafts: readDraftSetting(storage) });
  const get = () => store.getSnapshot();
  const set = (patch: Partial<WorksheetState>) => store.set({ ...get(), ...patch });
  const active = () => get().worksheets.find((w) => w.id === get().activeId) ?? (get().worksheets[0] as Worksheet);
  /**
   * Writes the worksheets: with drafts kept, every worksheet with any text (or a chosen name) and its
   * current text; otherwise only saved worksheets and their saved text.
   */
  const persist = () => {
    try {
      const { keepDrafts } = get();
      const keep = get().worksheets.filter((w) => !w.transient && (w.saved !== '' || !/^worksheet_\d+$/.test(w.name) || (keepDrafts && w.sql !== '')));
      const fits = (t: string) => t.length <= WORKSHEET_LIMITS.maxSavedChars;
      if (!keep.length && keepDrafts) storage?.setItem(WORKSHEETS_STORAGE_KEY, JSON.stringify({ version: 1, keepDrafts, activeId: get().activeId, worksheets: [] }));
      else if (!keep.length) storage?.setItem(WORKSHEETS_STORAGE_KEY, JSON.stringify({ version: 1, keepDrafts, worksheets: [] }));
      else storage?.setItem(WORKSHEETS_STORAGE_KEY, JSON.stringify({ version: 1, keepDrafts, activeId: get().activeId, worksheets: keep.slice(0, WORKSHEET_LIMITS.maxWorksheets).map((w) => ({ id: w.id, name: w.name, saved: w.saved, ...(keepDrafts && w.sql !== w.saved && fits(w.sql) ? { draft: w.sql } : {}) })) }));
      return true;
    } catch {
      return false;
    }
  };
  // Drafts are written shortly after typing stops (one write per pause, not per keystroke).
  let draftTimer: ReturnType<typeof setTimeout> | null = null;
  const persistSoon = () => {
    if (!get().keepDrafts) return;
    if (draftTimer) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      draftTimer = null;
      persist();
    }, 300);
  };
  const update = (id: string, patch: Partial<Worksheet>) => set({ worksheets: get().worksheets.map((w) => (w.id === id ? { ...w, ...patch } : w)) });

  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    active,
    create(name, sql = '', options) {
      const ws = get().worksheets;
      const clean = (name && cleanName(name)) || nextName(ws);
      const unique = ws.some((w) => w.name.toLowerCase() === clean.toLowerCase()) ? nextName(ws, clean) : clean;
      const w: Worksheet = { id: uid(), name: unique, sql, saved: '', ...(options?.transient ? { transient: true as const } : {}) };
      set({ worksheets: [...ws, w], activeId: w.id });
      persistSoon();
      return w.id;
    },
    activate(id) {
      if (id !== get().activeId && get().worksheets.some((w) => w.id === id)) {
        set({ activeId: id });
        persistSoon();
      }
    },
    setActiveSql(sql) {
      const a = active();
      if (a.sql !== sql) {
        update(a.id, { sql });
        persistSoon();
      }
    },
    rename(id, name) {
      const clean = cleanName(name);
      if (!clean) return { ok: false, error: `Use 1 to ${WORKSHEET_LIMITS.maxNameChars} characters.` };
      if (get().worksheets.some((w) => w.id !== id && w.name.toLowerCase() === clean.toLowerCase())) return { ok: false, error: `Another worksheet is named ${clean}.` };
      update(id, { name: clean });
      persist();
      return { ok: true };
    },
    close(id) {
      const ws = get().worksheets;
      const i = ws.findIndex((w) => w.id === id);
      if (i < 0) return;
      const rest = ws.filter((w) => w.id !== id);
      if (!rest.length) {
        const n: Worksheet = { id: uid(), name: 'worksheet_1', sql: '', saved: '' };
        set({ worksheets: [n], activeId: n.id });
      } else {
        const activeId = get().activeId === id ? (rest[Math.min(i, rest.length - 1)] as Worksheet).id : get().activeId;
        set({ worksheets: rest, activeId });
      }
      persist();
    },
    save(id) {
      const w = id ? get().worksheets.find((x) => x.id === id) : active();
      if (!w) return { ok: false, error: 'This worksheet no longer exists.' };
      if (w.sql.length > WORKSHEET_LIMITS.maxSavedChars) return { ok: false, error: `Worksheets longer than ${WORKSHEET_LIMITS.maxSavedChars.toLocaleString('en-US')} characters are not saved in the browser.` };
      if (get().worksheets.filter((x) => x.saved !== '' || x.id === w.id).length > WORKSHEET_LIMITS.maxWorksheets) return { ok: false, error: `At most ${WORKSHEET_LIMITS.maxWorksheets} worksheets are saved.` };
      // Saving is an explicit choice to keep it, so a shared case's worksheet stops being transient.
      set({ worksheets: get().worksheets.map((x) => (x.id === w.id ? { id: x.id, name: x.name, sql: x.sql, saved: x.sql } : x)) });
      return persist() ? { ok: true } : { ok: false, error: 'This browser did not allow saving (storage blocked or full). The worksheet stays open in this tab.' };
    },
    clearSaved() {
      // Forget everything stored: saved text and drafts. Draft keeping is turned off, so nothing is
      // written again until the user saves or turns drafts back on (Settings).
      if (draftTimer) clearTimeout(draftTimer);
      set({ worksheets: get().worksheets.map((w) => ({ ...w, saved: '' })), keepDrafts: false });
      try {
        storage?.setItem(WORKSHEETS_STORAGE_KEY, JSON.stringify({ version: 1, keepDrafts: false, worksheets: [] }));
      } catch {
        // ignore
      }
    },
    keep(id) {
      if (!get().worksheets.some((w) => w.id === id && w.transient)) return;
      set({ worksheets: get().worksheets.map((w) => (w.id === id ? { id: w.id, name: w.name, sql: w.sql, saved: w.saved } : w)) });
      persist();
    },
    setKeepDrafts(on) {
      set({ keepDrafts: on });
      persist();
    },
  };
}

/** The draft setting alone (when no worksheets are stored yet). */
function readDraftSetting(storage: WorksheetStorage | null): boolean {
  try {
    const raw = storage?.getItem(WORKSHEETS_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as { keepDrafts?: unknown }).keepDrafts !== false : true;
  } catch {
    return true;
  }
}

/** Browser storage for worksheets and history, or null where it is unavailable. */
export function browserStorage(): WorksheetStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}
