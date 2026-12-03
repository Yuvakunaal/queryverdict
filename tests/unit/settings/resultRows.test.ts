// Settings → Results → Rows to load (v1.1): the runtime reads at most the chosen number of rows,
// never more than the release profile, and the result says which row limit applied, so the
// Results view's "the row limit is N" note stays correct.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineRuntime, type EngineRuntime } from '../../../src/app/bootstrap';
import { DEFAULT_PROFILE } from '../../../src/core/profile/profile';
import { FakeDriver } from '../engine/fake-driver';
import { batch, utf8 } from '../results/arrow-fixtures';

const SELECT_JSON = '{"error":false,"statements":[{"node":{"type":"SELECT_NODE","modifiers":[]}}]}';

let driver: FakeDriver;
let runtime: EngineRuntime;

beforeEach(async () => {
  vi.useFakeTimers();
  driver = new FakeDriver();
  runtime = createEngineRuntime(DEFAULT_PROFILE, driver);
  runtime.start();
  await vi.advanceTimersByTimeAsync(100);
  driver.current.handler = (q) => {
    const calls = q.split('json_serialize_sql(').length - 1;
    if (calls === 1) return [[SELECT_JSON]];
    if (calls === 2) return [[SELECT_JSON, SELECT_JSON]];
    if (q.startsWith('DESCRIBE ')) return [['n', 'VARCHAR']];
    return undefined;
  };
  // 150 rows, more than the smallest limit.
  driver.current.streamHandler = () => [[batch([['c1', utf8(Array.from({ length: 150 }, (_, i) => String(i)))]]), 64]];
});
afterEach(() => {
  runtime.dispose();
  vi.useRealTimers();
});

async function run() {
  runtime.queries.run(['SELECT n FROM t'], 'SELECT n FROM t');
  for (let i = 0; i < 500 && runtime.queries.getSnapshot().state.status !== 'done'; i++) await vi.advanceTimersByTimeAsync(10);
  const s = runtime.queries.getSnapshot().state;
  if (s.status !== 'done') throw new Error(`run did not finish: ${s.status}`);
  return s.run;
}
const lastStream = () => driver.current.calls.filter((c) => c.startsWith('STREAM ')).at(-1) ?? '';

describe('Rows to load', () => {
  it('clamps the setting to the release profile', () => {
    expect(runtime.setResultRows(100)).toBe(100);
    expect(runtime.setResultRows(500)).toBe(500);
    expect(runtime.setResultRows(5000)).toBe(DEFAULT_PROFILE.results.maxRows);
    expect(runtime.setResultRows(0)).toBe(DEFAULT_PROFILE.results.maxRows);
    expect(runtime.profile.results.maxRows).toBe(DEFAULT_PROFILE.results.maxRows); // the profile itself is unchanged
  });
  it('reads at most the chosen rows and reports that limit with the result', async () => {
    runtime.setResultRows(100);
    const r = await run();
    expect(lastStream()).toMatch(/ LIMIT 101$/);
    expect(r.result?.rows).toHaveLength(100);
    expect(r.result?.truncation.rows).toBe(true);
    expect(r.result?.limits.rows).toBe(100);
  });
  it('uses the profile limit by default (today’s behaviour)', async () => {
    const r = await run();
    expect(lastStream()).toMatch(/ LIMIT 1001$/);
    expect(r.result?.rows).toHaveLength(150);
    expect(r.result?.truncation.rows).toBe(false);
    expect(r.result?.limits.rows).toBe(1000);
  });
});
