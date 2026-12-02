// Query history (Studio, P-126): the last explicit Run SQL and Analyze actions with their outcome,
// shown in the History panel. Kept in this browser (localStorage key `queryverdict.history`) while
// recording is on; the user can turn recording off (which also stops storing) and clear it. Each
// entry holds the SQL text as written, so the Settings copy warns that SQL can contain values.
// Never stored: results, data, reports or file contents.
import { createStore, type Store } from './createStore';
import type { WorksheetStorage } from './worksheetStore';

export type HistoryKind = 'run' | 'analyze';
export type HistoryStatus = 'completed' | 'error' | 'cancelled' | 'refused' | 'stale';

export interface HistoryEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: HistoryKind;
  readonly sql: string;
  readonly status: HistoryStatus;
  /** Elapsed time on the page clock, when measured. */
  readonly elapsedMs?: number;
  /** Rows shown or affected, as exact text, when reported. */
  readonly rows?: string;
  /** One line: the error, or the Verdict headline. */
  readonly summary?: string;
  readonly worksheet?: string;
}

export interface HistoryState {
  readonly recording: boolean;
  readonly entries: readonly HistoryEntry[];
}

export const HISTORY_STORAGE_KEY = 'queryverdict.history';
export const HISTORY_LIMITS = { maxEntries: 200, maxSqlChars: 20_000 } as const;

export interface HistoryStore extends Store<HistoryState> {
  add(entry: Omit<HistoryEntry, 'id' | 'at'>, at?: number): void;
  remove(id: string): void;
  clear(): void;
  setRecording(on: boolean): void;
}

function read(storage: WorksheetStorage | null): HistoryState | null {
  try {
    const raw = storage?.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { version?: unknown; recording?: unknown; entries?: unknown };
    if (v.version !== 1 || !Array.isArray(v.entries)) return null;
    const entries = v.entries
      .filter((e): e is HistoryEntry => !!e && typeof e === 'object' && typeof (e as HistoryEntry).id === 'string' && typeof (e as HistoryEntry).sql === 'string' && typeof (e as HistoryEntry).at === 'number' && ((e as HistoryEntry).kind === 'run' || (e as HistoryEntry).kind === 'analyze'))
      .slice(0, HISTORY_LIMITS.maxEntries);
    return { recording: v.recording !== false, entries };
  } catch {
    return null;
  }
}

export function createHistoryStore(storage: WorksheetStorage | null = null): HistoryStore {
  const store = createStore<HistoryState>(read(storage) ?? { recording: true, entries: [] });
  const persist = () => {
    const s = store.getSnapshot();
    try {
      if (!s.recording && !s.entries.length) storage?.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ version: 1, recording: false, entries: [] }));
      else if (!s.entries.length) storage?.removeItem(HISTORY_STORAGE_KEY);
      else storage?.setItem(HISTORY_STORAGE_KEY, JSON.stringify({ version: 1, recording: s.recording, entries: s.entries }));
    } catch {
      // Storage blocked or full: history lasts for this tab.
    }
  };
  let n = 0;
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    add(entry, at = Date.now()) {
      const s = store.getSnapshot();
      if (!s.recording) return;
      const sql = entry.sql.length > HISTORY_LIMITS.maxSqlChars ? `${entry.sql.slice(0, HISTORY_LIMITS.maxSqlChars)}\n-- (shortened for history)` : entry.sql;
      store.set({ ...s, entries: [{ ...entry, sql, id: `h-${at}-${++n}`, at }, ...s.entries].slice(0, HISTORY_LIMITS.maxEntries) });
      persist();
    },
    remove(id) {
      const s = store.getSnapshot();
      store.set({ ...s, entries: s.entries.filter((e) => e.id !== id) });
      persist();
    },
    clear() {
      store.set({ ...store.getSnapshot(), entries: [] });
      persist();
    },
    setRecording(on) {
      const s = store.getSnapshot();
      // Turning recording off also forgets what was recorded.
      store.set(on ? { ...s, recording: true } : { recording: false, entries: [] });
      persist();
    },
  };
}
