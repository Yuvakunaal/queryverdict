// A first start on a slow link (P-144): the boot limit measures time without progress, work queued
// while the engine starts is not dropped by its queue wait, and the download is reported in percent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { basePath } from '../../../scripts/csp.mjs';
import type { BootProgress, EngineInstance } from '../../../src/core/engine/driver';
import { EngineSession } from '../../../src/core/engine/session';
import type { OperationBounds, OperationResult } from '../../../src/core/engine/types';
import { createEngineStore } from '../../../src/stores/engineStore';
import { FakeDriver } from './fake-driver';

const BOUNDS: OperationBounds = { queueWaitMs: 200, runMs: 500, cancelGraceMs: 100, cleanupMs: 50 };

/** A boot that is held open: the test reports download progress and decides when it ends. */
class SlowDriver extends FakeDriver {
  report: (p: BootProgress) => void = () => undefined;
  finish: () => void = () => undefined;
  override boot(signal: AbortSignal, onProgress?: (p: BootProgress) => void): Promise<EngineInstance> {
    const instance = super.boot(signal);
    this.report = (p) => onProgress?.(p);
    return new Promise((resolve, reject) => {
      this.finish = () => void instance.then(resolve);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  }
}

let driver: SlowDriver;
let session: EngineSession;
const make = () => {
  driver = new SlowDriver();
  session = new EngineSession({ driver, bootMs: 300, recoveryMs: 2_000, memoryLimit: '1GB', now: () => Date.now() });
  return session;
};
const bytes = (loadedBytes: number): BootProgress => ({ loadedBytes, totalBytes: 1_000 });
const watch = <T>(p: Promise<OperationResult<T>>) => {
  const seen: { r?: OperationResult<T> } = {};
  void p.then((r) => (seen.r = r));
  return seen;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  session?.dispose();
  vi.useRealTimers();
});

describe('boot limit', () => {
  it('a download that keeps arriving boots, however long it takes in total', async () => {
    const s = make();
    const started = s.start();
    for (let i = 1; i <= 10; i += 1) {
      await vi.advanceTimersByTimeAsync(250);
      driver.report(bytes(i * 100));
    }
    expect(s.state.kind).toBe('starting'); // 2.5 s, over eight times the 300 ms limit
    driver.finish();
    await vi.advanceTimersByTimeAsync(0);
    await started;
    expect(s.state.kind).toBe('ready');
  });

  it('a download that stops fails the boot one limit after its last bytes', async () => {
    const s = make();
    const failed = s.start().catch((e: unknown) => String(e));
    await vi.advanceTimersByTimeAsync(250);
    driver.report(bytes(100));
    await vi.advanceTimersByTimeAsync(200);
    driver.report(bytes(100)); // repeating the same count is not progress
    await vi.advanceTimersByTimeAsync(99);
    expect(s.state.kind).toBe('starting');
    await vi.advanceTimersByTimeAsync(1);
    expect(await failed).toContain('did not finish within 300 ms of its last progress');
    expect(s.state.kind).toBe('failed');
  });
});

describe('work queued while the engine starts', () => {
  it('waits for the boot past its queue wait, then runs', async () => {
    const s = make();
    const before = watch(s.submit('query', async () => 'before start', BOUNDS).result);
    const started = s.start();
    const during = watch(s.submit('query', async () => 'during start', BOUNDS).result);
    for (let i = 1; i <= 4; i += 1) {
      await vi.advanceTimersByTimeAsync(250);
      driver.report(bytes(i * 100));
    }
    expect(before.r).toBeUndefined();
    expect(during.r).toBeUndefined();
    driver.finish();
    await vi.advanceTimersByTimeAsync(50);
    await started;
    expect(before.r?.value).toBe('before start');
    expect(during.r?.value).toBe('during start');
  });

  it('is refused when the boot fails', async () => {
    const s = make();
    const failed = s.start().catch(() => 'failed');
    const queued = watch(s.submit('query', async () => 1, BOUNDS).result);
    await vi.advanceTimersByTimeAsync(300);
    expect(await failed).toBe('failed');
    expect(queued.r?.terminal.status).toBe('refused');
  });
});

describe('download progress', () => {
  it('is published once per whole percent and cleared when the start ends', async () => {
    const s = make();
    const store = createEngineStore(s);
    const seen: (number | undefined)[] = [];
    store.subscribe(() => seen.push(store.getSnapshot().download));
    const started = s.start();
    for (const loaded of [5, 9, 10, 11, 19, 995, 1_200]) driver.report(bytes(loaded));
    expect(seen.filter((v) => v !== undefined)).toEqual([0, 1, 99, 100]);
    driver.finish();
    await vi.advanceTimersByTimeAsync(0);
    await started;
    expect(store.getSnapshot().download).toBeUndefined();
    store.dispose();
  });
});

describe('base path', () => {
  it('defaults to the Pages subpath, and to the root on Vercel', () => {
    expect(basePath({})).toBe('/queryverdict/');
    expect(basePath({ VERCEL: '1' })).toBe('/');
    expect(basePath({ VERCEL: '1', QV_BASE_PATH: '/app/' })).toBe('/app/');
  });
  it.each([['/', '/'], ['tools/qv', '/tools/qv/'], ['//a//', '/a/'], ['  /x/  ', '/x/']])('reads %j as %s', (given, base) => {
    expect(basePath({ QV_BASE_PATH: given })).toBe(base);
  });
  it.each(['https://example.com/', '/a b/', '/../x/', '/a//b/', '/a?x'])('refuses %j', (given) => {
    expect(() => basePath({ QV_BASE_PATH: given })).toThrow('QV_BASE_PATH');
  });
});
