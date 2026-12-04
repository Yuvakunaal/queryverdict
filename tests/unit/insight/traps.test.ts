// Every trap of the practice gallery on the real engine: the broken query triggers its finding, the
// fixed query does not, and both run.
import { beforeAll, describe, expect, it } from 'vitest';
import { runChecks } from '../../../src/core/insight/service';
import { PRACTICE_TABLES, TRAPS } from '../../../src/demo/practice';
import { realDuck, type RealDuck } from './realDuck';

let db: RealDuck;
beforeAll(async () => {
  db = await realDuck();
  db.exec('CREATE SCHEMA practice_shop');
  db.exec('USE practice_shop');
  for (const t of PRACTICE_TABLES) db.exec(t.sql);
});

const check = (sql: string) => runChecks(db, { sql: sql.replace(/;\s*$/, ''), engineVersion: 'v1.5.4', limits: { pairRows: 1_000_000n, maxInputRows: 1_000_000n } });

describe('practice trap gallery', () => {
  it('generates the same data every time, with the intended mess', async () => {
    const q = async (s: string) => (await db.query(s, { maxRows: 1 }))[0]![0];
    expect(await q('SELECT count(*)::VARCHAR FROM shoppers')).toBe('43');
    expect(await q('SELECT count(*)::VARCHAR FROM purchases WHERE shopper_id IS NULL')).toBe('8');
    expect(await q('SELECT count(DISTINCT status)::VARCHAR FROM purchases WHERE lower(trim(status)) = \'shipped\'')).toBe('3');
  });
  it.each(TRAPS.map((t) => [t.id, t] as const))('%s: the broken query is flagged and the fixed one is not', async (_, trap) => {
    const broken = await check(trap.broken);
    expect(broken.status, broken.reason).not.toBe('unsupported');
    expect(broken.findings.map((f) => f.code)).toContain(trap.finding);
    const fixed = await check(trap.fixed);
    expect(fixed.status, fixed.reason).not.toBe('unsupported');
    expect(fixed.findings.map((f) => f.code)).not.toContain(trap.finding);
    expect(fixed.notChecked.join(' ')).not.toMatch(/Error/);
  });
});
