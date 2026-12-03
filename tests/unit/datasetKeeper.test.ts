// Kept datasets (P-129) with folders (P-136) and pasted separators (v1.1.0): restored into their
// own folder, with their separator; a copy of a deleted folder is discarded; old manifests map to
// Default; an invalid separator invalidates the copy (never read as comma CSV).
import { describe, expect, it, vi } from 'vitest';
import { createDatasetKeeper, KEEP_SETTING_KEY, KEPT_MANIFEST_KEY } from '../../src/stores/datasetKeeper';

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}

function fakeOpfs(files: Record<string, string>) {
  const removed: string[] = [];
  const dir = {
    getFileHandle: async (name: string) => ({ getFile: async () => new File([files[name] ?? ''], name) }),
    removeEntry: async (name: string) => void removed.push(name),
  } as unknown as FileSystemDirectoryHandle;
  return { opfs: { dir: async () => dir }, removed };
}

function setup(manifest: unknown[], folders: string[]) {
  const storage = memory({ [KEEP_SETTING_KEY]: '1', [KEPT_MANIFEST_KEY]: JSON.stringify(manifest) });
  const { opfs, removed } = fakeOpfs({ 'a.csv': 'x;y\n1;2\n', 'b.csv': 'a,b\n1,2\n', 'c.csv': 'q\n1\n' });
  let onSession: ((e: { type: string }) => void) | null = null;
  const run = vi.fn(() => ({ result: Promise.resolve({ terminal: { status: 'ok' as const }, generation: 1 }) }));
  const keeper = createDatasetKeeper({
    registry: { getSnapshot: () => [], subscribe: () => () => undefined, folders: () => [], fileOf: () => null } as never,
    importer: { run } as never,
    session: { subscribe: (l: (e: { type: string }) => void) => ((onSession = l), () => undefined), folderContext: () => ({ active: 'default_folder', folders }) } as never,
    announce: () => undefined,
    restoreDemo: () => undefined,
    storage,
    opfs,
  });
  return { keeper, run, removed, ready: () => onSession?.({ type: 'ready' }) };
}

describe('dataset keeper with folders and pasted separators', () => {
  it('restores each copy into its folder with its separator; old manifests are Default; a deleted folder\'s copy is discarded', async () => {
    const { keeper, run, removed, ready } = setup(
      [
        { relation: 'semi', folder: 'sales', fileName: 'semi.csv', format: 'csv', bytes: 9, stored: 'a.csv', delimiter: ';' },
        { relation: 'old', fileName: 'old.csv', format: 'csv', bytes: 8, stored: 'b.csv' }, // before folders: Default
        { relation: 'gone', folder: 'deleted', fileName: 'gone.csv', format: 'csv', bytes: 4, stored: 'c.csv' },
      ],
      ['default_folder', 'sales'],
    );
    ready();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls.map((c) => [(c as unknown[])[2], (c as unknown[])[5], (c as unknown[])[6]])).toEqual([
      ['semi', 'sales', ';'],
      ['old', 'default_folder', undefined],
    ]);
    await vi.waitFor(() => expect(removed).toEqual(['c.csv']));
    expect(keeper.getSnapshot().kept.map((k) => `${k.folder}.${k.relation}`)).toEqual(['sales.semi', 'default_folder.old']);
  });

  it('an invalid separator in the manifest invalidates that copy instead of reading it as comma CSV', () => {
    const { keeper } = setup([{ relation: 'bad', folder: 'default_folder', fileName: 'x.csv', format: 'csv', bytes: 1, stored: 'b.csv', delimiter: "'); DROP" }], ['default_folder']);
    expect(keeper.getSnapshot().kept).toEqual([]);
  });
});
