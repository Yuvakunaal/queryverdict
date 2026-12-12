// The homepage's revenue figures against the bundled practice tables, on the engine (P-145).
import { beforeAll, describe, expect, it } from 'vitest';
import type { QueryState } from '../../../src/stores/queryStore';
import { measuredTotal, ranSql, verdictSentence } from '../../../src/features/demo/RevenueGuide';
import { PRACTICE_TABLES } from '../../../src/demo/practice';
import { REVENUE_EXAMPLE, REVENUE_STEPS } from '../../../src/demo/revenue';
import { realDuck, type RealDuck } from '../insight/realDuck';

let db: RealDuck;
beforeAll(async () => {
  db = await realDuck();
  db.exec('CREATE SCHEMA revenue_walk');
  db.exec('USE revenue_walk');
  for (const t of PRACTICE_TABLES) db.exec(t.sql);
});

const one = async (sql: string) => (await db.query(sql, { maxRows: 1 }))[0]!;
const inner = (sql: string) => sql.replace(/;\s*$/, '');

describe('revenue walkthrough figures', () => {
  it('are what the broken and corrected queries return', async () => {
    for (const [step, figure] of [['broken', REVENUE_EXAMPLE.reported], ['fixed', REVENUE_EXAMPLE.expected]] as const) {
      expect(await one(`SELECT CAST(sum(revenue) AS VARCHAR) FROM (${inner(REVENUE_STEPS[step].sql)}) AS q`), step).toEqual([figure]);
    }
  });
  it('are explained by the listed purchases: each counted once too often', async () => {
    const [n, total, most] = await one(`SELECT CAST(count(*) AS VARCHAR), CAST(sum(total) AS VARCHAR), CAST(max(payment_rows) AS VARCHAR) FROM (${inner(REVENUE_STEPS.duplicates.sql)}) AS q`);
    expect([Number(n), total, most]).toEqual([REVENUE_EXAMPLE.duplicatedPurchases, REVENUE_EXAMPLE.countedTwice, '2']);
    expect(Number(REVENUE_EXAMPLE.reported) - Number(REVENUE_EXAMPLE.expected)).toBe(Number(REVENUE_EXAMPLE.countedTwice));
  });
  it('are only claimed for a result that matches them', () => {
    expect(verdictSentence('fixed', { total: '9004.00', rows: 3 })).toContain('matches the expected total');
    expect(verdictSentence('broken', { total: '11134.00', rows: 3 })).toContain('This result totals 11,134.00. The expected total is 9,004.00.');
    expect(verdictSentence('fixed', { total: '1.00', rows: 1 })).toContain('have been changed');
    expect(verdictSentence('broken', null)).not.toMatch(/\d/);
    expect(measuredTotal('broken', { status: 'idle' })).toBeNull();
    // As the query store records it: the statement without its semicolon.
    const cell = (text: string) => ({ kind: 'text' as const, text, truncated: false });
    const done = { status: 'done', sql: ranSql('broken'), run: { result: { rows: [[cell('app'), cell('1.50')], [cell('web'), cell('2.25')]], truncation: { rows: false, columns: null, cells: 0, display: false, bytes: false } } } } as unknown as QueryState;
    expect(ranSql('broken').endsWith(';')).toBe(false);
    expect(measuredTotal('broken', done)).toEqual({ total: '3.75', rows: 2 });
    expect(measuredTotal('fixed', done)).toBeNull();
  });
});
