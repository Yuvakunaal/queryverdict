// Query checks (P-140) on the real engine, with known answers computed by hand from the fixtures:
// positive and negative cases for every finding.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runChecks, type CheckBody } from '../../../src/core/insight/service';
import { traceRow } from '../../../src/core/insight/trace';
import { columnFlags, parseTextFlags, textFlagsSql } from '../../../src/core/profiling/flags';
import { measureRelationships } from '../../../src/core/insight/relationships';
import { readTypeReport } from '../../../src/core/datasets/typeReport';
import { realDuck, type RealDuck } from './realDuck';

let db: RealDuck;

beforeAll(async () => {
  db = await realDuck();
  db.exec('CREATE SCHEMA practice');
  db.exec('USE practice');
  // orders: 6 rows; order 3 has no customer (NULL), order 6 an unknown customer 9.
  db.exec("CREATE TABLE orders(order_id INTEGER, customer_id INTEGER, total INTEGER, status VARCHAR, discount DOUBLE)");
  db.exec("INSERT INTO orders VALUES (1,10,100,'shipped',NULL),(2,10,50,'Shipped',0.1),(3,NULL,30,'shipped ',NULL),(4,11,20,'new',NULL),(5,12,10,'new',NULL),(6,9,5,'new',NULL)");
  // customers: customer 11 appears twice (a dirty lookup key), 13 never orders.
  db.exec('CREATE TABLE customers(customer_id INTEGER, name VARCHAR)');
  db.exec("INSERT INTO customers VALUES (10,'Ana'),(11,'Ben'),(11,'Ben B'),(12,'Cy'),(13,'Di')");
  // payments: order 1 paid in two parts, order 2 once.
  db.exec('CREATE TABLE payments(payment_id INTEGER, order_id INTEGER, amount INTEGER)');
  db.exec('INSERT INTO payments VALUES (1,1,60),(2,1,40),(3,2,50),(4,4,20)');
  db.exec("CREATE TABLE codes(code VARCHAR)");
  db.exec("INSERT INTO codes VALUES ('ana'),('Ben '),('zzz')");
  db.exec('CREATE VIEW v AS SELECT * FROM orders');
});

const check = (sql: string): Promise<CheckBody> => runChecks(db, { sql, engineVersion: 'v1.5.4', limits: { pairRows: 1_000_000n, maxInputRows: 1_000_000n } });
const codes = (r: CheckBody) => r.findings.map((f) => f.code).sort();
const finding = (r: CheckBody, code: string) => r.findings.find((f) => f.code === code);
const step = (r: CheckBody, kind: string) => r.steps.find((s) => s.kind === kind);

describe('Query checks on the real engine', () => {
  it('measures a join: rows in and out, unmatched rows on each side, NULL keys, repeated lookup keys', async () => {
    const r = await check('SELECT o.order_id, c.name FROM orders o JOIN customers c ON c.customer_id = o.customer_id');
    const j = step(r, 'join')!;
    // 10→2 matches (Ana), 11→2 (Ben, Ben B for order 4), 12→1: pairs 1,2,4,4,5 = 5.
    expect([j.rowsIn, j.rightRows, j.rowsOut]).toEqual(['6', '5', '5']);
    const unmatched = j.samples.find((s) => s.id === 'unmatched-left')!;
    expect(unmatched.total).toBe('2'); // orders 3 (NULL) and 6 (unknown 9)
    expect(finding(r, 'duplicate-lookup-key')?.evidence?.rows).toEqual([['11', '2']]);
    expect(finding(r, 'null-join-keys')?.title).toContain('1 row cannot match');
    expect(finding(r, 'rows-dropped-left')?.category).toBe('observed'); // 2 of 6 is more than 10%
    expect(r.status).toBe('checked');
  });

  it('reports inflated SUM with the exact once-per-row figure, and not for the many side', async () => {
    const r = await check('SELECT o.status, sum(o.total) AS revenue, sum(p.amount) AS paid FROM orders o JOIN payments p ON p.order_id = o.order_id GROUP BY o.status');
    const inflated = r.findings.filter((f) => f.code === 'inflated-aggregate');
    expect(inflated.map((f) => f.title)).toEqual(['sum(o.total) counts some orders rows more than once']);
    // naive: order1 100×2 + order2 50 + order4 20 = 270; once each: 170.
    expect(inflated[0]!.detail).toContain('the joined rows give 270, each row once gives 170');
    expect(r.checked.join(' ')).toContain('sum(p.amount) counts each payments row once');
  });

  it('never presents a total measured before HAVING or LIMIT as the query total', async () => {
    db.exec("CREATE OR REPLACE TABLE sold(id INTEGER, region VARCHAR, amount INTEGER)");
    db.exec("INSERT INTO sold VALUES (1,'East',100),(2,'West',20)");
    db.exec('CREATE OR REPLACE TABLE paid_for(sale_id INTEGER)');
    db.exec('INSERT INTO paid_for VALUES (1),(2),(2)');
    const base = 'SELECT s.region, sum(s.amount) AS revenue FROM sold s JOIN paid_for p ON p.sale_id = s.id GROUP BY s.region';
    for (const [clause, sql] of [['HAVING', `${base} HAVING sum(s.amount) > 50`], ['LIMIT', `${base} ORDER BY revenue DESC LIMIT 1`]] as const) {
      // What the query really returns: East alone, 100.
      expect(await db.query(`SELECT region, CAST(revenue AS VARCHAR) FROM (${sql}) AS q`, { columns: 2, maxRows: 5 })).toEqual([['East', '100']]);
      const f = finding(await check(sql), 'inflated-aggregate')!;
      expect(f.detail).toContain('Added up over every group, the joined rows give 140, each row once gives 120');
      expect(f.detail).toContain(`${clause} is not applied to these figures`);
      expect(f.evidence!.columns).toEqual(['s.region', 'Joined rows', 'Each sold row once']);
      expect(f.evidence!.note).toBe('Every group added up, before later clauses: joined rows 140, each sold row once 120');
      expect(`${f.title} ${f.detail} ${f.evidence!.note} ${f.evidence!.columns.join(' ')}`).not.toMatch(/the query gets|your query/i);
    }
    const plain = finding(await check(base), 'inflated-aggregate')!;
    expect(plain.detail).not.toContain('not applied');
  });

  it('shows no total when floating totals overflow', async () => {
    db.exec('CREATE OR REPLACE TABLE huge AS SELECT 1 AS k, 1e308::DOUBLE AS v');
    db.exec('CREATE OR REPLACE TABLE hk AS SELECT * FROM (VALUES (1),(1)) t(k)');
    const f = finding(await check('SELECT sum(huge.v) FROM huge JOIN hk USING (k)'), 'inflated-aggregate')!;
    expect(f.detail).toContain('so none is shown');
    expect(f.detail).not.toMatch(/gives \S*(inf|nan)/i);
    expect(f.evidence!.note).toBe('Groups where the two differ, before later clauses');
  });

  it('inflation also works over CTEs and for COUNT and AVG', async () => {
    const r = await check('WITH big AS (SELECT * FROM orders WHERE total >= 20) SELECT count(b.order_id), avg(b.total) FROM big b JOIN payments p ON p.order_id = b.order_id');
    const titles = r.findings.filter((f) => f.code === 'inflated-aggregate').map((f) => f.title);
    expect(titles).toEqual(['count(b.order_id) counts some big rows more than once', 'avg(b.total) counts some big rows more than once']);
    expect(r.findings.find((f) => f.title.startsWith('count'))!.detail).toContain('the joined rows give 4, each row once gives 3');
  });

  it('finds a WHERE that undoes a LEFT JOIN, and not one that keeps the missing rows', async () => {
    const bad = await check("SELECT c.name, o.order_id FROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id WHERE o.status = 'new'");
    const f = finding(bad, 'where-after-outer-join')!;
    // customer 13 is the only unmatched left row, and the condition removes it.
    expect(f.title).toBe('WHERE turned the LEFT JOIN into an inner join');
    expect(f.evidence?.rows[0]).toContain('Di');
    const fine = await check("SELECT c.name FROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id WHERE o.order_id IS NULL");
    expect(finding(fine, 'where-after-outer-join')).toBeUndefined();
    const leftOnly = await check("SELECT c.name FROM customers c LEFT JOIN orders o ON o.customer_id = c.customer_id WHERE c.name <> 'x'");
    expect(finding(leftOnly, 'where-after-outer-join')).toBeUndefined();
  });

  it('counts rows rejected as unknown, and flags them when a negation hides them', async () => {
    const r = await check('SELECT order_id FROM orders WHERE customer_id <> 10');
    const w = step(r, 'where')!;
    expect([w.rowsIn, w.rowsOut]).toEqual(['6', '3']);
    expect(w.samples.find((s) => s.id === 'unknown')?.total).toBe('1');
    expect(finding(r, 'rows-unknown')?.category).toBe('suspicious');
    expect(finding(await check('SELECT order_id FROM orders WHERE customer_id = 10'), 'rows-unknown')?.category).toBe('observed');
  });

  it('catches NOT IN with NULLs, = NULL, and an empty result', async () => {
    const notIn = await check('SELECT name FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders)');
    expect(codes(notIn)).toEqual(expect.arrayContaining(['not-in-null', 'empty-result']));
    expect(notIn.resultRows).toBe('0');
    const safe = await check('SELECT name FROM customers WHERE customer_id NOT IN (SELECT customer_id FROM orders WHERE customer_id IS NOT NULL)');
    expect(finding(safe, 'not-in-null')).toBeUndefined();
    expect(finding(await check('SELECT * FROM orders WHERE discount = NULL'), 'compares-to-null')?.suggestion).toBe('Use IS NULL.');
    expect(finding(await check('SELECT * FROM orders WHERE discount IS NULL'), 'compares-to-null')).toBeUndefined();
    expect(finding(await check('SELECT * FROM orders WHERE total NOT IN (1, NULL)'), 'not-in-null')).toBeDefined();
  });

  it('finds near-miss text keys and groups that differ only by case or spaces', async () => {
    const near = await check('SELECT * FROM codes JOIN customers ON codes.code = customers.name');
    expect(finding(near, 'near-miss-keys')?.title).toBe('2 unmatched rows would match after trimming spaces or ignoring case');
    const groups = await check('SELECT status, count(*) FROM orders GROUP BY status');
    expect(finding(groups, 'group-variants')?.evidence?.rows[0]?.[1]).toBe('3');
    expect(finding(await check('SELECT lower(trim(status)) AS s, count(*) FROM orders GROUP BY s'), 'group-variants')).toBeUndefined();
  });

  it('flags many-to-many, join key type differences and TRY_CAST failures', async () => {
    const mm = await check('SELECT * FROM payments p JOIN customers c ON c.customer_id = p.order_id + 10');
    expect(mm.steps.length).toBeGreaterThan(0);
    db.exec('CREATE TABLE dup_a(k INTEGER)');
    db.exec('INSERT INTO dup_a VALUES (11),(11),(10)');
    // Where one side's key identifies its own table, its duplicates are the named cause…
    const lookup = await check('SELECT * FROM dup_a JOIN customers ON dup_a.k = customers.customer_id');
    expect(finding(lookup, 'duplicate-lookup-key')?.evidence?.rows).toEqual([['11', '2']]);
    expect(finding(lookup, 'many-to-many-join')).toBeUndefined();
    // …and otherwise repeats on both sides are many-to-many.
    db.exec('CREATE TABLE dup_b(grp INTEGER)');
    db.exec('INSERT INTO dup_b VALUES (11),(11),(10)');
    const real = await check('SELECT * FROM dup_a JOIN dup_b ON dup_a.k = dup_b.grp');
    expect(finding(real, 'many-to-many-join')?.evidence?.rows).toEqual([['11', '2', '2', '4']]);
    db.exec('CREATE TABLE text_keys(customer_id VARCHAR)');
    db.exec("INSERT INTO text_keys VALUES ('10'),('12')");
    expect(finding(await check('SELECT * FROM text_keys t JOIN customers c ON t.customer_id = c.customer_id'), 'join-key-types')).toBeDefined();
    const cast = await check("SELECT TRY_CAST(code AS INTEGER) FROM codes");
    expect(finding(cast, 'cast-became-null')?.title).toBe('TRY_CAST(code AS INTEGER) turned 3 values into NULL');
  });

  it('flags LIMIT without ORDER BY, DISTINCT hiding repeats, UNION removing rows, duplicate columns', async () => {
    expect(finding(await check('SELECT * FROM orders LIMIT 2'), 'limit-without-order')).toBeDefined();
    expect(finding(await check('SELECT * FROM orders ORDER BY total LIMIT 2'), 'limit-without-order')).toBeUndefined();
    expect(finding(await check('SELECT * FROM orders LIMIT 20'), 'limit-without-order')).toBeUndefined();
    const d = await check('SELECT DISTINCT o.order_id FROM orders o JOIN payments p ON p.order_id = o.order_id');
    expect(finding(d, 'distinct-hides-repeats')?.title).toBe('DISTINCT removed 1 repeated row');
    expect(finding(await check('SELECT status FROM orders UNION SELECT status FROM orders'), 'union-removed')).toBeDefined();
    expect(finding(await check('SELECT status FROM orders UNION ALL SELECT status FROM orders'), 'union-removed')).toBeUndefined();
    expect(finding(await check('SELECT * FROM orders o JOIN customers c ON o.customer_id = c.customer_id'), 'duplicate-columns')?.title).toContain('customer_id');
  });

  it('walks CTEs, derived tables, HAVING, QUALIFY and subqueries step by step', async () => {
    const r = await check('WITH paid AS (SELECT order_id, sum(amount) AS paid FROM payments GROUP BY order_id) SELECT x.order_id FROM (SELECT * FROM orders) x JOIN paid USING (order_id) GROUP BY x.order_id HAVING sum(paid) > 30 QUALIFY row_number() OVER (ORDER BY x.order_id) = 1');
    expect(r.steps.map((s) => `${s.scope}|${s.kind}`)).toEqual([
      'WITH paid|source', 'WITH paid|group', 'Derived table x|source', 'Main query|source', 'Main query|join', 'Main query|group', 'Main query|having', 'Main query|qualify', 'Result|result',
    ]);
    expect(step(r, 'having')?.rowsOut).toBe('2');
    expect(r.resultRows).toBe('1');
  });

  it('covers FULL and NATURAL joins, select aliases in WHERE, and LATERAL subqueries', async () => {
    const full = await check('SELECT * FROM customers c FULL JOIN orders o ON o.customer_id = c.customer_id WHERE o.total > 0');
    // Customer 13 (Di) has no order: the FULL JOIN keeps it, WHERE on orders removes it.
    expect(finding(full, 'where-after-outer-join')?.title).toBe('WHERE turned the FULL JOIN into an inner join');
    db.exec('CREATE TABLE nat(customer_id INTEGER, note VARCHAR)');
    db.exec("INSERT INTO nat VALUES (10,'a'),(10,'b')");
    const natural = await check('SELECT * FROM customers NATURAL JOIN nat');
    expect(natural.notChecked).toEqual([]);
    expect(step(natural, 'join')?.rowsOut).toBe('2');
    const alias = await check('SELECT total * 2 AS doubled FROM orders WHERE doubled > 50');
    expect(step(alias, 'where')?.rowsOut).toBe('3');
    expect(alias.notChecked).toEqual([]);
    const lateral = await check('SELECT * FROM orders o, LATERAL (SELECT o.total * 2 AS twice) t');
    expect(lateral.status).toBe('partial');
    expect(lateral.resultRows).toBe('6');
  });

  it('never claims to check what it cannot, and refuses queries it cannot repeat', async () => {
    for (const [sql, why] of [
      ['SELECT random() FROM orders', /different value each time/],
      ['SELECT * FROM v', /not a table/],
      ['SELECT * FROM orders USING SAMPLE 2 ROWS', /random sample/],
      ['DELETE FROM orders', /SELECT queries only/],
      ['SELEC 1', /could not read|SELECT queries only/],
    ] as const) {
      const r = await check(sql);
      expect(r.status, sql).toBe('unsupported');
      expect(r.reason, sql).toMatch(why);
      expect(r.findings, sql).toEqual([]);
    }
    const huge = await runChecks(db, { sql: 'SELECT * FROM orders a, orders b', engineVersion: 'v1.5.4', limits: { pairRows: 10n, maxInputRows: 1_000n } });
    expect(huge.notChecked.join(' ')).toMatch(/row pairs, more than the 10/);
    expect((await runChecks(db, { sql: 'SELECT 1', engineVersion: 'v9', limits: { pairRows: 1n, maxInputRows: 1n } })).status).toBe('unsupported');
  });
});

describe('Row tracing on the real engine', () => {
  const trace = (sql: string, values: (string | null)[]) => traceRow(db, sql, values, 'v1.5.4', { pairRows: 1_000_000n, maxInputRows: 1_000_000n });

  it('traces a grouped row to its source rows and marks the copies', async () => {
    const t = await trace('SELECT o.status, sum(o.total) AS revenue FROM orders o JOIN payments p ON p.order_id = o.order_id GROUP BY o.status ORDER BY 1', ['shipped', '200']);
    expect(t.total).toBe('2'); // order 1 joined to payments 1 and 2
    expect(t.rows.every((r) => r.repeated.o === 2)).toBe(true);
    expect(t.rows.every((r) => !r.repeated.p)).toBe(true);
    expect(t.columns.map((c) => `${c.source}.${c.name}`).slice(0, 3)).toEqual(['o.order_id', 'o.customer_id', 'o.total']);
  });

  it('traces a NULL group, an aggregate-only row and a plain joined row', async () => {
    expect((await trace('SELECT customer_id, count(*) FROM orders GROUP BY customer_id', [null, '1'])).total).toBe('1');
    expect((await trace('SELECT count(*) FROM orders', ['6'])).total).toBe('6');
    const plain = await trace('SELECT o.order_id, c.name FROM orders o JOIN customers c ON c.customer_id = o.customer_id', ['4', 'Ben B']);
    expect(plain.total).toBe('1');
    expect(plain.rows[0]?.values).toContain('Ben B');
    const cte = await trace('WITH x AS (SELECT * FROM orders) SELECT order_id FROM x', ['2']);
    expect(cte.total).toBe('1');
  });

  it('says when a row cannot be traced', async () => {
    await expect(trace('SELECT 1 UNION SELECT 2', ['1'])).rejects.toThrow(/UNION/);
    await expect(trace('SELECT order_id FROM orders', ['999'])).rejects.toThrow(/Run the query again/);
  });
});

describe('Profiler data-quality flags on the real engine', () => {
  it('counts spaces, placeholders, spelling variants and repeating identifiers', async () => {
    db.exec('CREATE TABLE cities(city_id INTEGER, name VARCHAR)');
    db.exec("INSERT INTO cities VALUES (1,'Paris'),(2,' Paris'),(3,'paris'),(4,'N/A'),(5,'unknown'),(5,'Rome'),(7,'Oslo')");
    const oid = (await db.query("SELECT table_oid::VARCHAR FROM duckdb_tables() WHERE table_name = 'cities'", { maxRows: 1 }))[0]![0]!;
    const rows = await db.query(textFlagsSql({ relation: 'cities', identity: { database: 'memory', schema: 'practice', oid } }, 'name'), { columns: 5, maxRows: 1 });
    const flags = parseTextFlags(rows)!;
    expect(flags).toMatchObject({ padded: '1', placeholders: '2', variantGroups: '1' });
    expect(flags.placeholderExamples).toBe('"N/A", "unknown"');
    expect(flags.variantExamples).toContain('"paris"');
    const out = columnFlags('cities', [{ name: 'city_id', nonNull: '7', distinct: '6' }, { name: 'name', nonNull: '7', distinct: '7', flags }]);
    expect(out.map((f) => f.code)).toEqual(['repeating-key', 'padded', 'placeholder', 'variants']);
  });
});

describe('step lineage: which steps each step reads (the row journey diagram)', () => {
  const lineage = async (sql: string) => {
    const r = await check(sql);
    const name = new Map(r.steps.map((s) => [s.id, `${s.scope}/${s.label}`]));
    return r.steps.map((s) => [name.get(s.id), (s.inputs ?? []).map((i) => name.get(i))]);
  };

  it('a CTE feeds the READ of its name; a join reads both sides; later steps chain to the result', async () => {
    expect(await lineage('WITH big AS (SELECT * FROM orders WHERE total > 9) SELECT c.name, count(*) FROM big b JOIN customers c ON c.customer_id = b.customer_id GROUP BY c.name LIMIT 2')).toEqual([
      ['WITH big/SCAN orders', []],
      ['WITH big/WHERE', ['WITH big/SCAN orders']],
      ['Main query/READ big b', ['WITH big/WHERE']],
      ['Main query/SCAN customers c', []],
      ['Main query/INNER JOIN customers c', ['Main query/READ big b', 'Main query/SCAN customers c']],
      ['Main query/GROUP BY', ['Main query/INNER JOIN customers c']],
      ['Main query/LIMIT', ['Main query/GROUP BY']],
      ['Result/RESULT', ['Main query/LIMIT']],
    ]);
  });

  it('set operations read each part; a derived table feeds the join it is part of', async () => {
    const union = await lineage('SELECT order_id FROM orders UNION ALL SELECT payment_id FROM payments');
    expect(union.find(([n]) => n === 'Main query/UNION ALL')?.[1]).toEqual(['Main query: part 1 of UNION ALL/SCAN orders', 'Main query: part 2 of UNION ALL/SCAN payments']);
    expect(union.at(-1)).toEqual(['Result/RESULT', ['Main query/UNION ALL']]);

    const derived = await lineage('SELECT * FROM orders o JOIN (SELECT order_id, sum(amount) AS paid FROM payments GROUP BY order_id) p ON p.order_id = o.order_id');
    expect(derived.find(([n]) => String(n).startsWith('Main query/INNER JOIN'))?.[1]).toEqual(['Main query/SCAN orders o', 'Derived table p/GROUP BY']);
  });

  it('every input names an earlier step', async () => {
    const r = await check('SELECT DISTINCT o.status FROM orders o LEFT JOIN payments p ON p.order_id = o.order_id LEFT JOIN customers c ON c.customer_id = o.customer_id WHERE o.total > 0');
    const seen = new Set<string>();
    for (const s of r.steps) {
      for (const i of s.inputs ?? []) expect(seen.has(i)).toBe(true);
      seen.add(s.id);
    }
    expect(r.steps.filter((s) => s.kind === 'join').map((s) => s.inputs?.length)).toEqual([2, 2]);
  });
});

describe('Likely relationships on the real engine', () => {
  it('finds identifier pairs, their cardinality and unmatched shares, and writes a runnable join', async () => {
    db.exec('CREATE SCHEMA rel');
    db.exec('USE rel');
    db.exec('CREATE TABLE users(id INTEGER, name VARCHAR)');
    db.exec("INSERT INTO users VALUES (1,'a'),(2,'b'),(3,'c')");
    db.exec('CREATE TABLE visits(visit_id INTEGER, user_id INTEGER, status VARCHAR)');
    db.exec("INSERT INTO visits VALUES (1,1,'x'),(2,1,'x'),(3,2,'y'),(4,9,'y')");
    db.exec('CREATE TABLE a(status VARCHAR)');
    db.exec("INSERT INTO a VALUES ('x')");
    const r = await measureRelationships(db);
    expect(r.relationships.map((x) => `${x.left.table}.${x.left.column}>${x.right.table}.${x.right.column} ${x.cardinality}`)).toEqual(['visits.user_id>users.id many-to-one']);
    expect(r.relationships[0]!.left).toMatchObject({ distinct: '3', matched: '2', unique: false });
    const rows = await db.query(`SELECT count(*)::VARCHAR FROM (${r.relationships[0]!.sql.replace(/;\s*$/, '')})`, { maxRows: 1 });
    expect(rows[0]?.[0]).toBe('4');
    db.exec('USE practice');
  });
});

describe('Import type report on the real engine', () => {
  it('explains text columns from exact counts', async () => {
    db.exec('USE practice');
    db.exec('CREATE TABLE imp(zip VARCHAR, price VARCHAR, mixed VARCHAR, euro VARCHAR, id BIGINT)');
    db.exec("INSERT INTO imp VALUES ('00123','12.50','1','1,5',1),('04000','3.25','2','2,75',2),('90210',NULL,'3','10,0',NULL),('10001','8','4','3,5',4),('10002','1.5','oops ','4,25',5)");
    const oid = (await db.query("SELECT table_oid::VARCHAR FROM duckdb_tables() WHERE table_name = 'imp'", { maxRows: 1 }))[0]![0]!;
    const report = await readTypeReport(db, { relation: 'imp', identity: { database: 'memory', schema: 'practice', oid } }, 'csv');
    const by = Object.fromEntries(report.columns.map((c) => [c.name, c]));
    expect(by.zip!.explanation).toMatch(/2 leading zero values keep their zeros/);
    expect(by.price!.explanation).toMatch(/kept as exact text rather than rounded/);
    expect(by.mixed!.explanation).toMatch(/1 value is not \("oops"\)/);
    expect(by.mixed!.cautions).toEqual(['1 value has leading or trailing spaces.']);
    expect(by.euro!.explanation).toMatch(/decimal comma \(5 values\)/);
    expect(by.id).toMatchObject({ nulls: '1', explanation: 'Every non-empty value reads as BIGINT.' });
  });
});

describe('Codex P-140 review regressions on the real engine', () => {
  const q = async (sql: string) => (await db.query(sql, { maxRows: 50 })).map((r) => r.join('|'));
  beforeAll(() => {
    db.exec('CREATE SCHEMA codex');
    db.exec('USE codex');
    db.exec('CREATE VIEW vol AS SELECT random() AS x');
    db.exec('CREATE TABLE pa AS SELECT * FROM (VALUES (1,10),(1,20)) t(k,seq)');
    db.exec('CREATE TABLE pb AS SELECT * FROM (VALUES (1,10),(1,20)) t(k,seq)');
    db.exec('CREATE TABLE one AS SELECT 1::INTEGER AS v');
    db.exec('CREATE TABLE two AS SELECT * FROM (VALUES (1),(2)) t(k)');
    db.exec('CREATE TABLE big AS SELECT * FROM (VALUES (1,1::BIGINT),(2,1000000000000::BIGINT)) t(k,v)');
    db.exec('CREATE TABLE bk AS SELECT * FROM (VALUES (1),(1),(2)) t(k)');
    db.exec('CREATE TABLE dl AS SELECT * FROM (VALUES (1,9),(2,5),(3,5)) t(id,v)');
    db.exec('CREATE TABLE dr AS SELECT * FROM (VALUES (1),(1),(2),(3)) t(id)');
    db.exec("CREATE TABLE texts AS SELECT * FROM (VALUES ('bad'),('1')) t(v)");
    db.exec("CREATE TABLE f AS SELECT * FROM (VALUES ('1','1','1','1','1','1','bad')) t(a,b,c,d,e,f,g)");
    db.exec('CREATE TABLE ek AS SELECT 1::INTEGER AS k');
    db.exec("CREATE TABLE tr AS SELECT * FROM (VALUES (1,'same'),(2,'same'),(3,'different')) t(id,v)");
  });
  afterAll(() => db.exec('USE memory.practice'));

  it('refuses a volatile view even when an inner CTE has the same name', async () => {
    const r = await check('WITH c AS (WITH vol AS (SELECT 1 AS n) SELECT n FROM vol) SELECT vol.x FROM vol CROSS JOIN c');
    expect(r.status).toBe('unsupported');
    expect(r.reason).toMatch(/vol is not a table/);
    // …while a CTE of that name, where it is visible, is read as the CTE.
    expect((await check('WITH vol AS (SELECT 1 AS n) SELECT n FROM vol')).status).toBe('checked');
  });

  it('does not claim fan-out from key frequencies when the join has other conditions', async () => {
    const sql = 'SELECT pa.seq, pb.seq FROM pa JOIN pb ON pa.k = pb.k AND abs(pa.seq - pb.seq) < 1';
    expect(await q(`SELECT count(*)::VARCHAR FROM (${sql}) x`)).toEqual(['2']);
    const r = await check(sql);
    expect(codes(r)).not.toContain('many-to-many-join');
    expect(r.notChecked.join(' ')).toMatch(/parts besides the key equalities/);
  });

  it('sees that a one-row side of a CROSS JOIN is repeated', async () => {
    const r = await check('SELECT sum(one.v) FROM one CROSS JOIN two');
    expect(finding(r, 'inflated-aggregate')?.detail).toContain('the joined rows give 2, each row once gives 1');
    expect(finding(await check('SELECT sum(two.k) FROM one CROSS JOIN two'), 'inflated-aggregate')).toBeUndefined();
    db.exec('CREATE TABLE none(k INTEGER)');
    expect(finding(await check('SELECT sum(one.v) FROM one CROSS JOIN none'), 'inflated-aggregate')).toBeUndefined();
  });

  it('compares integer totals exactly, and floating totals only within the stated tolerance', async () => {
    const r = await check('SELECT sum(big.v) FROM big JOIN bk USING (k)');
    expect(finding(r, 'inflated-aggregate')?.detail).toContain('the joined rows give 1000000000002, each row once gives 1000000000001');
    db.exec('CREATE TABLE fl AS SELECT * FROM (VALUES (1,0.1::DOUBLE),(2,0.2),(3,0.3)) t(k,v)');
    db.exec('CREATE TABLE fk AS SELECT * FROM (VALUES (1),(2),(3)) t(k)');
    expect(finding(await check('SELECT sum(fl.v) FROM fl JOIN fk USING (k)'), 'inflated-aggregate')).toBeUndefined();
    db.exec('CREATE TABLE tiny AS SELECT 1 AS k, 1e-11::DOUBLE AS v');
    db.exec('CREATE TABLE tk AS SELECT * FROM (VALUES (1),(1)) t(k)');
    expect(finding(await check('SELECT sum(tiny.v) FROM tiny JOIN tk USING (k)'), 'inflated-aggregate')).toBeDefined();
  });

  it('blames DISTINCT on a join only when it removes copies of one source row', async () => {
    const unrelated = await check('SELECT DISTINCT dl.v FROM dl JOIN dr ON dl.id = dr.id WHERE dl.id <> 1');
    expect(finding(unrelated, 'distinct-removed')).toBeDefined();
    expect(finding(unrelated, 'distinct-hides-repeats')).toBeUndefined();
    expect(finding(await check('SELECT DISTINCT dl.id FROM dl JOIN dr ON dl.id = dr.id'), 'distinct-hides-repeats')).toBeDefined();
  });

  it('measures TRY_CAST on the rows that reach it and lists what it cannot', async () => {
    expect(finding(await check("SELECT TRY_CAST(v AS INTEGER) FROM texts WHERE v <> 'bad'"), 'cast-became-null')).toBeUndefined();
    expect(finding(await check('SELECT TRY_CAST(v AS INTEGER) FROM texts'), 'cast-became-null')).toBeDefined();
    const seven = await check('SELECT TRY_CAST(a AS INT), TRY_CAST(b AS INT), TRY_CAST(c AS INT), TRY_CAST(d AS INT), TRY_CAST(e AS INT), TRY_CAST(f AS INT), TRY_CAST(g AS INT) FROM f');
    expect(seven.findings.filter((x) => x.code === 'cast-became-null').map((x) => x.title)).toEqual(['TRY_CAST(g AS INTEGER) turned 1 value into NULL']);
    const guarded = await check("SELECT CASE WHEN v <> 'bad' THEN TRY_CAST(v AS INTEGER) END FROM texts");
    expect(finding(guarded, 'cast-became-null')).toBeUndefined();
    expect(guarded.notChecked.join(' ')).toMatch(/inside CASE/);
    const many = `SELECT ${Array.from({ length: 14 }, (_, i) => `TRY_CAST(v || '${i}' AS INTEGER)`).join(', ')} FROM texts`;
    expect((await check(many)).notChecked.join(' ')).toMatch(/beyond the first 12/);
  });

  it('lists a subquery nested anywhere in an expression as not checked', async () => {
    const r = await check("SELECT coalesce((SELECT TRY_CAST(v AS INTEGER) FROM texts WHERE v = 'bad'), 2) FROM texts");
    expect(r.status).toBe('partial');
    expect(r.notChecked.join(' ')).toMatch(/subqueries used in expressions/);
    expect((await check('SELECT * FROM pa JOIN pb ON pa.k = pb.k AND pa.seq IN (SELECT k FROM two)')).notChecked.join(' ')).toMatch(/subqueries used in expressions/);
  });

  it('does not blame an unused CTE for an empty result', async () => {
    const r = await check('WITH unused AS (SELECT * FROM ek WHERE k < 0) SELECT k FROM ek WHERE k > 10');
    const f = finding(r, 'empty-result')!;
    expect(f.title).toBe('The result is empty: WHERE in the main query removed every row');
    const upstream = await check('WITH gone AS (SELECT * FROM ek WHERE k < 0) SELECT k FROM gone');
    expect(finding(upstream, 'empty-result')?.title).toBe('The result is empty');
  });

  const trace = (sql: string, values: (string | null)[], pairRows = 1_000_000n) => traceRow(db, sql, values, 'v1.5.4', { pairRows, maxInputRows: 1_000_000n });

  it('never attributes rows cut off by LIMIT, merged by DISTINCT, or with different values', async () => {
    await expect(trace('SELECT v FROM tr ORDER BY id LIMIT 1', ['same'])).rejects.toThrow(/LIMIT/);
    await expect(trace('SELECT DISTINCT ON (v) v FROM tr ORDER BY v, id', ['same'])).rejects.toThrow(/DISTINCT/);
    await expect(trace('SELECT id, row_number() OVER (ORDER BY id) FROM tr', ['1', '1'])).rejects.toThrow(/window/);
    const tiny = await trace('SELECT id * 0.00000000001::DOUBLE AS v FROM tr', ['1e-11']);
    expect([tiny.total, tiny.ambiguous]).toEqual(['1', false]);
    const twins = await trace('SELECT v FROM tr', ['same']);
    expect([twins.total, twins.ambiguous]).toEqual(['2', true]);
  });

  it('traces SELECT * over a CTE without shifting columns', async () => {
    const t = await trace('WITH x AS (SELECT * FROM tr) SELECT * FROM x', ['3', 'different']);
    expect(t.total).toBe('1');
    expect(t.rows[0]?.values).toEqual(['3', 'different']);
    const joined = await trace('WITH x AS (SELECT * FROM tr) SELECT * FROM x JOIN two ON two.k = x.id', ['2', 'same', '2']);
    expect(joined.total).toBe('1');
  });

  it('refuses a trace whose join exceeds the limit before replaying it', async () => {
    const seen: string[] = [];
    const watch = { query: (sql: string, shape: Parameters<RealDuck['query']>[1]) => (seen.push(sql), db.query(sql, shape)) };
    await expect(traceRow(watch, 'SELECT pa.seq FROM pa JOIN pb ON pa.k = pb.k', ['10'], 'v1.5.4', { pairRows: 1n, maxInputRows: 10n })).rejects.toThrow(/row pairs, more than the 1/);
    expect(seen.some((s) => /FROM\s+pa\s+INNER\s+JOIN\s+pb/i.test(s))).toBe(false);
  });
});
