// UI preferences (docs/ARCHITECTURE.md §18.1). Theme "system" follows prefers-color-scheme live.
// The theme choice is the ONLY thing QueryVerdict keeps in browser storage (maintainer decision
// 2026-11-28, P-124, revising AM-021): one localStorage key holding "light" or "dark"; choosing
// System removes it. Layout and every other preference stay session-only. Storage failures
// (blocked or full storage) are ignored: the choice then lasts for this tab only.
import { createStore, type Store } from './createStore';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export interface UiPrefs {
  readonly theme: ThemeChoice;
  readonly resolvedTheme: ResolvedTheme;
}

/** The subset of MediaQueryList the store needs (injectable for tests). */
export interface DarkSchemeQuery {
  readonly matches: boolean;
  addEventListener(type: 'change', listener: () => void): void;
  removeEventListener(type: 'change', listener: () => void): void;
}

export interface UiPrefsStore extends Store<UiPrefs> {
  setTheme(theme: ThemeChoice): void;
  dispose(): void;
}

export function resolveTheme(theme: ThemeChoice, systemDark: boolean): ResolvedTheme {
  if (theme === 'system') return systemDark ? 'dark' : 'light';
  return theme;
}

/** The single browser-storage key QueryVerdict writes (P-124). */
export const THEME_STORAGE_KEY = 'queryverdict.theme';

/** The subset of Storage the store needs (injectable for tests); null keeps the theme for this tab only. */
export type ThemeStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The saved theme, if a valid one is stored. */
export function readStoredTheme(storage: ThemeStorage | null): 'light' | 'dark' | null {
  try {
    const v = storage?.getItem(THEME_STORAGE_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

/**
 * `query` is null when prefers-color-scheme is unavailable; System then resolves to light.
 * `storage` (production: localStorage) remembers an explicit Light or Dark choice across reloads.
 */
export function createUiPrefsStore(query: DarkSchemeQuery | null, storage: ThemeStorage | null = null): UiPrefsStore {
  const systemDark = () => query?.matches === true;
  const initial: ThemeChoice = readStoredTheme(storage) ?? 'system';
  const store = createStore<UiPrefs>({ theme: initial, resolvedTheme: resolveTheme(initial, systemDark()) });
  const save = (theme: ThemeChoice) => {
    try {
      if (theme === 'system') storage?.removeItem(THEME_STORAGE_KEY);
      else storage?.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Storage unavailable: the choice applies to this tab only.
    }
  };
  const onSchemeChange = () => {
    const { theme } = store.getSnapshot();
    store.set({ theme, resolvedTheme: resolveTheme(theme, systemDark()) });
  };
  query?.addEventListener('change', onSchemeChange);
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    setTheme(theme) {
      const current = store.getSnapshot();
      const resolvedTheme = resolveTheme(theme, systemDark());
      if (current.theme === theme && current.resolvedTheme === resolvedTheme) return;
      save(theme);
      store.set({ theme, resolvedTheme });
    },
    dispose() {
      query?.removeEventListener('change', onSchemeChange);
    },
  };
}

/** Browser default storage for the theme: localStorage, or null where it is unavailable or blocked. */
export function browserThemeStorage(): ThemeStorage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Browser default: the live prefers-color-scheme query, if supported. */
export function browserDarkSchemeQuery(): DarkSchemeQuery | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
}
