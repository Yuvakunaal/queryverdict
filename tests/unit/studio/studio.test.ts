// Studio (P-126) units: worksheets (saved text only, bounds, names), history (recording,
// bounds, storage), messages, the formatter (never changes literals or identifiers' text), the
// palette matcher, the activity state and the wiring between worksheets and the query buffer.
import { describe, expect, it, vi } from 'vitest';
import { createWorksheetStore, cleanName, nextName, readSaved, WORKSHEETS_STORAGE_KEY, WORKSHEET_LIMITS } from '../../../src/stores/worksheetStore';
import { createHistoryStore, HISTORY_LIMITS, HISTORY_STORAGE_KEY } from '../../../src/stores/historyStore';
import { createMessageStore, levelOf } from '../../../src/stores/messageStore';
import { formatSql, tokenize } from '../../../src/features/editor/formatSql';
import { matches } from '../../../src/features/studio/CommandPalette';
import { createStudioUi } from '../../../src/app/studio';
import { createWorkspaceStore } from '../../../src/stores/workspaceStore';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}

describe('worksheets', () => {
  it('start with one empty worksheet; Save stores the saved text', () => {
    const m = memory();
    const w = createWorksheetStore(m);
    expect(w.getSnapshot().worksheets.map((x) => x.name)).toEqual(['worksheet_1']);
    w.setActiveSql('SELECT 1');
    expect(w.save()).toEqual({ ok: true });
    const stored = JSON.parse(m.data.get(WORKSHEETS_STORAGE_KEY) as string);
    expect(stored.worksheets).toEqual([{ id: w.active().id, name: 'worksheet_1', saved: 'SELECT 1' }]);
  });
  it('with drafts off, keep only the SAVED text: unsaved edits are not stored and are not restored', () => {
    const m = memory({ [WORKSHEETS_STORAGE_KEY]: JSON.stringify({ version: 1, keepDrafts: false, worksheets: [] }) });
    const w = createWorksheetStore(m);
    w.setActiveSql('SELECT 1');
    w.save();
    w.setActiveSql('SELECT secret_unsaved');
    const again = createWorksheetStore(m);
    expect(again.active().sql).toBe('SELECT 1');
    expect(m.data.get(WORKSHEETS_STORAGE_KEY)).not.toContain('secret_unsaved');
  });
  it('create, activate, rename and close', () => {
    const w = createWorksheetStore(null);
    const a = w.active().id;
    const b = w.create();
    expect(w.active().name).toBe('worksheet_2');
    w.activate(a);
    expect(w.active().id).toBe(a);
    expect(w.rename(b, ' orders.sql ')).toEqual({ ok: true });
    expect(w.getSnapshot().worksheets.find((x) => x.id === b)?.name).toBe('orders');
    expect(w.rename(a, 'ORDERS')).toMatchObject({ ok: false });
    expect(w.rename(a, '   ')).toMatchObject({ ok: false });
    w.close(a);
    expect(w.getSnapshot().worksheets.map((x) => x.id)).toEqual([b]);
    w.close(b);
    expect(w.getSnapshot().worksheets).toHaveLength(1);
    expect(w.active().name).toBe('worksheet_1');
  });
  it('refuse to save text over the size bound and tolerate blocked storage', () => {
    const w = createWorksheetStore(memory());
    w.setActiveSql('x'.repeat(WORKSHEET_LIMITS.maxSavedChars + 1));
    expect(w.save()).toMatchObject({ ok: false });
    const blocked = { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined };
    const b = createWorksheetStore(blocked);
    b.setActiveSql('SELECT 1');
    expect(b.save()).toMatchObject({ ok: false });
  });
  it('ignore malformed stored data', () => {
    expect(readSaved(memory({ [WORKSHEETS_STORAGE_KEY]: '{not json' }))).toBeNull();
    expect(readSaved(memory({ [WORKSHEETS_STORAGE_KEY]: JSON.stringify({ version: 2, worksheets: [] }) }))).toBeNull();
    const ok = readSaved(memory({ [WORKSHEETS_STORAGE_KEY]: JSON.stringify({ version: 1, activeId: 'zz', worksheets: [{ id: 'a', name: 'q', saved: 'SELECT 2' }, { id: 5, name: 'bad', saved: '' }] }) }));
    expect(ok?.worksheets.map((w) => w.id)).toEqual(['a']);
    expect(ok?.activeId).toBe('a');
  });
  it('clearSaved forgets every stored text and turns drafts off', () => {
    const m = memory();
    const w = createWorksheetStore(m);
    w.setActiveSql('SELECT 1');
    w.save();
    w.clearSaved();
    expect(JSON.parse(m.data.get(WORKSHEETS_STORAGE_KEY) as string)).toEqual({ version: 1, keepDrafts: false, worksheets: [] });
    expect(createWorksheetStore(m).getSnapshot().keepDrafts).toBe(false);
  });
  it('drafts (on by default) restore typed text after a reload, written once typing pauses', () => {
    vi.useFakeTimers();
    try {
      const m = memory();
      const w = createWorksheetStore(m);
      expect(w.getSnapshot().keepDrafts).toBe(true);
      w.setActiveSql('SELECT draft_text');
      expect(m.data.size).toBe(0); // not on every keystroke
      vi.advanceTimersByTime(350);
      const again = createWorksheetStore(m);
      expect(again.active().sql).toBe('SELECT draft_text');
      expect(again.active().saved).toBe('');
      // Turning drafts off removes the draft from storage.
      again.setKeepDrafts(false);
      expect(m.data.get(WORKSHEETS_STORAGE_KEY)).not.toContain('draft_text');
    } finally {
      vi.useRealTimers();
    }
  });
  it('names', () => {
    expect(cleanName('a.sql')).toBe('a');
    expect(cleanName('x'.repeat(61))).toBeNull();
    expect(nextName([{ name: 'worksheet_1' }, { name: 'worksheet_3' }])).toBe('worksheet_2');
  });
});

describe('history', () => {
  it('records newest first, bounded, and stores it', () => {
    const m = memory();
    const h = createHistoryStore(m);
    for (let i = 0; i < HISTORY_LIMITS.maxEntries + 5; i++) h.add({ kind: 'run', sql: `SELECT ${i}`, status: 'completed' }, i);
    expect(h.getSnapshot().entries).toHaveLength(HISTORY_LIMITS.maxEntries);
    expect(h.getSnapshot().entries[0]?.sql).toBe(`SELECT ${HISTORY_LIMITS.maxEntries + 4}`);
    expect(JSON.parse(m.data.get(HISTORY_STORAGE_KEY) as string).entries).toHaveLength(HISTORY_LIMITS.maxEntries);
    expect(createHistoryStore(m).getSnapshot().entries).toHaveLength(HISTORY_LIMITS.maxEntries);
  });
  it('turning recording off forgets everything and records nothing', () => {
    const m = memory();
    const h = createHistoryStore(m);
    h.add({ kind: 'analyze', sql: 'SELECT 1', status: 'completed' });
    h.setRecording(false);
    h.add({ kind: 'run', sql: 'SELECT 2', status: 'completed' });
    expect(h.getSnapshot()).toEqual({ recording: false, entries: [] });
    expect(createHistoryStore(m).getSnapshot().recording).toBe(false);
  });
  it('shortens very long SQL', () => {
    const h = createHistoryStore(null);
    h.add({ kind: 'run', sql: 'x'.repeat(HISTORY_LIMITS.maxSqlChars + 10), status: 'completed' });
    expect(h.getSnapshot().entries[0]?.sql).toContain('(shortened for history)');
  });
});

describe('messages', () => {
  it('log newest first, drop an immediate duplicate, and level by wording', () => {
    const m = createMessageStore();
    m.log('info', 'Engine ready', 1000);
    m.log('info', 'Engine ready', 1100);
    m.log('error', 'Query failed', 2000);
    expect(m.getSnapshot().map((x) => x.text)).toEqual(['Query failed', 'Engine ready']);
    expect(levelOf('Query failed: syntax error')).toBe('error');
    expect(levelOf('Cancelled.')).toBe('warn');
    expect(levelOf('SQL executed · 8 rows shown.')).toBe('info');
  });
});

describe('formatSql', () => {
  it('lays out clauses and upper-cases keywords only', () => {
    expect(formatSql('select o.order_id, c.region from orders as o inner join customers as c on o.customer_id = c.customer_id where o.x > 1 and c.y = 2 order by 1')).toBe(
      'SELECT o.order_id, c.region\nFROM orders AS o\nINNER JOIN customers AS c\n  ON o.customer_id = c.customer_id\nWHERE o.x > 1\n  AND c.y = 2\nORDER BY 1\n',
    );
  });
  it('never changes string literals, quoted identifiers or comments', () => {
    const sql = `select 'select from where', "Order By" from t -- from where\nwhere a = 'and'`;
    const out = formatSql(sql);
    expect(out).toContain(`'select from where'`);
    expect(out).toContain(`"Order By"`);
    expect(out).toContain('-- from where');
    expect(out).toContain(`'and'`);
    // Tokens other than whitespace and keyword case are unchanged.
    const strip = (s: string) => tokenize(s).filter((t) => t.kind !== 'space').map((t) => (t.kind === 'word' ? t.text.toLowerCase() : t.text));
    expect(strip(out)).toEqual(strip(sql));
  });
  it('keeps statements apart', () => {
    expect(formatSql('select 1; select 2;')).toBe('SELECT 1;\n\nSELECT 2;\n');
  });
  it('does not split clauses inside parentheses', () => {
    expect(formatSql('select * from (select a from t where b = 1) s')).toBe('SELECT *\nFROM (SELECT a FROM t WHERE b = 1) s\n');
  });
});

describe('command palette matching', () => {
  it('matches every word anywhere in group and label', () => {
    expect(matches({ group: 'Navigate', label: 'Open Profiler' }, 'nav prof')).toBe(true);
    expect(matches({ group: 'Navigate', label: 'Open Profiler' }, 'chart')).toBe(false);
    expect(matches({ group: 'Query', label: 'Run SQL' }, '')).toBe(true);
  });
});

describe('studio view state', () => {
  it('sidebar views toggle the sidebar when chosen again; selection opens the inspector', () => {
    const ui = createStudioUi({ inspector: false });
    ui.setActivity('explorer');
    expect(ui.getSnapshot().sidebar).toBe(false);
    ui.setActivity('history');
    expect(ui.getSnapshot()).toMatchObject({ activity: 'history', sidebar: true });
    ui.setActivity('profiler');
    expect(ui.getSnapshot().activity).toBe('profiler');
    ui.select({ kind: 'node', id: 'join' });
    expect(ui.getSnapshot().inspector).toBe(true);
  });
});

describe('worksheet ↔ query buffer', () => {
  it('the active worksheet is the workspace buffer, both ways', async () => {
    const { connectStudio, createStudio } = await import('../../../src/app/studio');
    const workspace = createWorkspaceStore();
    const studio = createStudio(null);
    const noop = { subscribe: () => () => undefined };
    const runtime = {
      queries: { ...noop, getSnapshot: () => ({ state: { status: 'idle' } }) },
      analyses: { ...noop, getSnapshot: () => ({ status: 'idle' }) },
      reports: { ...noop, getSnapshot: () => ({ report: null, current: false }) },
      announcer: { ...noop, getSnapshot: () => null },
    } as never;
    const off = connectStudio(runtime, workspace, studio);
    workspace.setSql('SELECT 1');
    expect(studio.worksheets.active().sql).toBe('SELECT 1');
    const first = studio.worksheets.active().id;
    studio.worksheets.create('second', 'SELECT 2');
    expect(workspace.getSnapshot().sql).toBe('SELECT 2');
    studio.worksheets.activate(first);
    expect(workspace.getSnapshot().sql).toBe('SELECT 1');
    off();
  });
});
