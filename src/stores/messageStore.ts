// Messages (Studio): a session-only log of what happened, newest first, shown in the Messages
// tab: engine status changes, query and analysis outcomes, imports, demo loads. It repeats what
// the status region announced, with a time and a level, so earlier events stay readable. Nothing
// is stored.
import { createStore, type Store } from './createStore';

export type MessageLevel = 'info' | 'warn' | 'error';

export interface Message {
  readonly at: number;
  readonly level: MessageLevel;
  readonly text: string;
}

export interface MessageStore extends Store<readonly Message[]> {
  log(level: MessageLevel, text: string, at?: number): void;
  clear(): void;
}

export const MAX_MESSAGES = 300;

/** Level for an announcement's text (errors and refusals stand out; the rest is information). */
export function levelOf(text: string): MessageLevel {
  if (/\b(failed|error|could not|cannot|did not|not loaded|not run|refused|unavailable)\b/i.test(text)) return 'error';
  if (/\b(cancel|historical|stopped|limit|outdated|warning)\w*/i.test(text)) return 'warn';
  return 'info';
}

export function createMessageStore(): MessageStore {
  const store = createStore<readonly Message[]>([]);
  return {
    getSnapshot: store.getSnapshot,
    subscribe: store.subscribe,
    log(level, text, at = Date.now()) {
      const list = store.getSnapshot();
      if (list[0] && list[0].text === text && at - list[0].at < 250) return; // the same event twice
      store.set([{ at, level, text }, ...list].slice(0, MAX_MESSAGES));
    },
    clear: () => store.set([]),
  };
}
