import { describe, expect, it, vi } from 'vitest';
import { createStore } from '../../src/stores/createStore';
import { createUiPrefsStore, readStoredTheme, resolveTheme, THEME_STORAGE_KEY, type DarkSchemeQuery } from '../../src/stores/uiPrefsStore';

function fakeQuery(initial: boolean) {
  let listener: (() => void) | null = null;
  const q: DarkSchemeQuery & { set(v: boolean): void; listeners(): number } = {
    matches: initial,
    addEventListener: (_t, l) => { listener = l; },
    removeEventListener: (_t, l) => { if (listener === l) listener = null; },
    set(v) { (q as { matches: boolean }).matches = v; listener?.(); },
    listeners: () => (listener ? 1 : 0),
  };
  return q;
}

describe('createStore', () => {
  it('notifies subscribers only when the snapshot changes, and unsubscribes', () => {
    const s = createStore(1);
    const l = vi.fn();
    const off = s.subscribe(l);
    s.set(1);
    expect(l).not.toHaveBeenCalled();
    s.set(2);
    expect(l).toHaveBeenCalledTimes(1);
    expect(s.getSnapshot()).toBe(2);
    off();
    s.set(3);
    expect(l).toHaveBeenCalledTimes(1);
  });
});

describe('theme preferences (session only)', () => {
  it('resolves system from the OS preference', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('defaults to System and follows OS changes live', () => {
    const q = fakeQuery(false);
    const s = createUiPrefsStore(q);
    expect(s.getSnapshot()).toEqual({ theme: 'system', resolvedTheme: 'light' });
    q.set(true);
    expect(s.getSnapshot()).toEqual({ theme: 'system', resolvedTheme: 'dark' });
  });

  it('a manual choice overrides the OS until System is chosen again', () => {
    const q = fakeQuery(true);
    const s = createUiPrefsStore(q);
    s.setTheme('light');
    q.set(true);
    expect(s.getSnapshot()).toEqual({ theme: 'light', resolvedTheme: 'light' });
    s.setTheme('system');
    expect(s.getSnapshot().resolvedTheme).toBe('dark');
  });

  it('works without prefers-color-scheme (light) and detaches its listener on dispose', () => {
    expect(createUiPrefsStore(null).getSnapshot()).toEqual({ theme: 'system', resolvedTheme: 'light' });
    const q = fakeQuery(false);
    const s = createUiPrefsStore(q);
    expect(q.listeners()).toBe(1);
    s.dispose();
    expect(q.listeners()).toBe(0);
  });
});

describe('theme remembered in browser storage (P-124: the only stored value)', () => {
  function memory(initial: Record<string, string> = {}) {
    const data = new Map(Object.entries(initial));
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
  }
  it('starts from a stored Light or Dark choice; anything else is ignored', () => {
    expect(createUiPrefsStore(fakeQuery(false), memory({ [THEME_STORAGE_KEY]: 'dark' })).getSnapshot()).toEqual({ theme: 'dark', resolvedTheme: 'dark' });
    for (const bad of ['system', 'blue', '']) expect(createUiPrefsStore(fakeQuery(true), memory({ [THEME_STORAGE_KEY]: bad })).getSnapshot()).toEqual({ theme: 'system', resolvedTheme: 'dark' });
  });
  it('writes exactly one key for Light or Dark and removes it for System', () => {
    const m = memory();
    const s = createUiPrefsStore(fakeQuery(false), m);
    s.setTheme('dark');
    expect([...m.data]).toEqual([[THEME_STORAGE_KEY, 'dark']]);
    s.setTheme('light');
    expect([...m.data]).toEqual([[THEME_STORAGE_KEY, 'light']]);
    s.setTheme('system');
    expect([...m.data]).toEqual([]);
  });
  it('blocked storage is tolerated: the choice applies to this tab only', () => {
    const throwing = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => { throw new Error('blocked'); } };
    expect(readStoredTheme(throwing)).toBeNull();
    const s = createUiPrefsStore(fakeQuery(false), throwing);
    s.setTheme('dark');
    expect(s.getSnapshot()).toEqual({ theme: 'dark', resolvedTheme: 'dark' });
  });
  it('without storage nothing is remembered (the test harness)', () => {
    const s = createUiPrefsStore(fakeQuery(false));
    s.setTheme('dark');
    expect(createUiPrefsStore(fakeQuery(false)).getSnapshot().theme).toBe('system');
  });
});
