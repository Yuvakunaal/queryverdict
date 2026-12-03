// How components reach the page's settings (v1.1): App provides the one settings store through
// this context, so the editor, result grid, export menu and worksheet tabs read it without new
// props through every layer. Outside a provider (component tests, fixtures) the defaults apply.
import { createContext, useContext, useSyncExternalStore } from 'react';
import { createSettingsStore, type Settings, type SettingsStore } from '../../stores/settingsStore';

/** Fallback: a store that is never changed, so its snapshot is always the defaults. */
const defaults = createSettingsStore(null);

export const SettingsContext = createContext<SettingsStore>(defaults);

/** The settings store in effect (for actions that read a setting at the time they run). */
export function useSettingsStore(): SettingsStore {
  return useContext(SettingsContext);
}

/** The current settings; the component re-renders when any of them changes. */
export function useSettings(): Settings {
  const store = useContext(SettingsContext);
  // The same snapshot for server rendering (static-markup unit tests).
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
