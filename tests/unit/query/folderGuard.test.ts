// Folder isolation (P-136): every refusal and every legitimate statement that must still pass.
import { describe, expect, it } from 'vitest';
import { checkFolderAccess, tokenizeSql } from '../../../src/core/query/folderGuard';

const IN_SALES = { active: 'sales', folders: ['default_folder', 'sales', 'hr'] };
const IN_DEFAULT = { active: 'default_folder', folders: ['default_folder', 'sales', 'hr'] };
const ok = (sql: string, ctx = IN_SALES) => expect(checkFolderAccess(sql, ctx), sql).toBeNull();
const no = (sql: string, ctx = IN_SALES, re?: RegExp) => {
  const r = checkFolderAccess(sql, ctx);
  expect(r, sql).not.toBeNull();
  if (re) expect(r?.reason).toMatch(re);
};

describe('folder guard: allowed', () => {
  it('unqualified names, the active folder by name, aliases, CTEs and columns', () => {
    ok('SELECT * FROM orders');
    ok('SELECT o.id, c.region FROM orders AS o JOIN customers c ON o.cid = c.id');
    ok('SELECT * FROM sales.orders');
    ok('SELECT * FROM "Sales"."orders"');
    ok('SELECT * FROM memory.sales.orders');
    ok('WITH hr AS (SELECT 1 AS x) SELECT hr.x FROM hr'); // a CTE named like another folder
    ok('SELECT hr.name FROM people AS hr'); // an alias named like another folder
    ok('SELECT hr.name FROM people hr');
    ok('SELECT x.hr FROM t x'); // a column named like a folder
    ok('SELECT o.id, hr.name FROM orders o JOIN people hr ON o.pid = hr.id'); // alias after a comma in SELECT
    ok("SELECT 'hr.orders', 1 -- main.orders\n/* hr.t */ FROM t"); // strings and comments never count
    ok('CREATE TABLE totals AS SELECT region, count(*) FROM orders GROUP BY region');
    ok('INSERT INTO orders SELECT * FROM staging');
    ok('UPDATE orders SET qty = 1 WHERE id = 2');
    ok('DESCRIBE orders');
    ok('SHOW TABLES');
    ok('SELECT 1.5, 2e3');
    ok('SELECT * FROM orders', IN_DEFAULT);
    ok('SELECT * FROM default_folder.orders', IN_DEFAULT);
  });
});

describe('folder guard: refused', () => {
  it('qualified references to other folders, Default and catalogs', () => {
    no('SELECT * FROM hr.people', IN_SALES, /folder hr, but the active folder is sales/);
    no('SELECT * FROM default_folder.orders', IN_SALES, /folder Default/);
    no('SELECT * FROM main.orders', IN_SALES, /main is reserved/);
    no('SELECT * FROM main.orders', IN_DEFAULT, /main is reserved/);
    no('CREATE TABLE main.leak AS SELECT 1', IN_DEFAULT, /main is reserved/);
    no('SELECT * FROM "hr"."people"');
    no('SELECT * FROM memory.main.orders');
    no('SELECT * FROM memory.hr.people');
    no('SELECT * FROM system.main.duckdb_tables');
    no('SELECT * FROM temp.main.x');
    no('SELECT * FROM orders o JOIN hr.people p ON o.id = p.id');
    no('INSERT INTO orders SELECT * FROM hr.people');
    no('CREATE TABLE copy AS SELECT * FROM main.orders');
    no('SELECT * FROM sales.orders', IN_DEFAULT, /folder sales, but the active folder is Default/);
    // An alias named like the folder does not hide a table reference to it.
    no('SELECT * FROM hr.people AS hr');
    no('SELECT * FROM orders o, hr.people hr');
    no('SELECT o.id FROM orders o JOIN hr.people AS hr ON o.id = hr.id');
    no('SELECT * FROM (SELECT * FROM hr.people) AS hr');
    no('DESCRIBE hr.people');
    no('SUMMARIZE main.orders');
    no('SELECT * FROM __qv_reduce_ab12.orders', IN_SALES, /reserved for QueryVerdict/); // a reducer scratch schema
  });
  it('changing folders from SQL, folder DDL and moving tables', () => {
    no('USE hr', IN_SALES, /not with USE/);
    no("SET search_path = 'hr'");
    no("SET schema = 'hr'");
    no('RESET search_path');
    no('RESET ALL');
    no('CREATE SCHEMA x');
    no('DROP SCHEMA hr CASCADE');
    no('ALTER TABLE orders SET SCHEMA hr');
  });
  it('temporary objects, catalog functions, name-as-text functions, PRAGMA and SHOW ALL', () => {
    no('CREATE TEMP TABLE t AS SELECT 1');
    no('CREATE OR REPLACE TEMPORARY VIEW v AS SELECT 1');
    no('SELECT * FROM duckdb_tables()');
    no('SELECT * FROM information_schema.tables');
    no('SELECT * FROM pg_catalog.pg_tables');
    no("SELECT * FROM query_table('hr.people')");
    no("SELECT * FROM query('SELECT * FROM hr.people')");
    no("SELECT * FROM pragma_table_info('hr.people')");
    no("PRAGMA table_info('hr.people')");
    no('SHOW ALL TABLES');
    no("ATTACH ':memory:' AS x");
  });
});

describe('tokenizer', () => {
  it('handles doubled quotes, dollar quotes and unterminated literals', () => {
    expect(tokenizeSql(`SELECT 'it''s', "a""b", $q$ hr.x $q$`).filter((t) => t.kind !== 'space').map((t) => [t.kind, t.value])).toEqual([
      ['word', 'select'], ['string', "'it''s'"], ['punct', ','], ['quoted', 'a"b'], ['punct', ','], ['string', '$q$ hr.x $q$'],
    ]);
    expect(tokenizeSql("SELECT 'open").at(-1)?.kind).toBe('string');
  });
});
