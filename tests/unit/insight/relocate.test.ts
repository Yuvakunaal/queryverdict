// Folder rename and table move (P-140) on the real engine: rows, order and types survive; anything a
// copy would lose is refused with nothing changed.
import { beforeAll, describe, expect, it } from 'vitest';
import { relocate } from '../../../src/core/datasets/relocate';
import { realDuck, type RealDuck } from './realDuck';

let db: RealDuck;
const text = async (sql: string) => (await db.query(sql, { maxRows: 100 })).map((r) => r.join(' | '));
beforeAll(async () => {
  db = await realDuck();
  db.exec('CREATE SCHEMA old_name');
  db.exec('CREATE SCHEMA other');
  db.exec('CREATE TABLE old_name.t(a DECIMAL(20,4), b VARCHAR)');
  db.exec("INSERT INTO old_name.t VALUES (3.5,'c'),(1.25,NULL),(2,'')");
  db.exec('CREATE TABLE old_name.u AS SELECT range AS i FROM range(5)');
});

describe('relocating folders and tables', () => {
  it('renames a folder keeping every table, row order, types, NULL and empty string', async () => {
    const moved = await relocate(db, { kind: 'rename-folder', from: 'old_name', to: 'new_name' });
    expect(moved.map((m) => m.relation)).toEqual(['t', 'u']);
    expect(moved.every((m) => m.oid !== m.previousOid && m.schema === 'new_name')).toBe(true);
    expect(await text("SELECT a::VARCHAR, coalesce(b, '<null>') FROM new_name.t")).toEqual(['3.5000 | c', '1.2500 | <null>', '2.0000 | ']);
    expect(await text("SELECT data_type FROM duckdb_columns() WHERE schema_name = 'new_name' AND table_name = 't' ORDER BY column_index")).toEqual(['DECIMAL(20,4)', 'VARCHAR']);
    expect(await text("SELECT count(*)::VARCHAR FROM duckdb_schemas() WHERE schema_name = 'old_name'")).toEqual(['0']);
  });

  it('moves one table and refuses a name the target already has', async () => {
    await relocate(db, { kind: 'move-table', relation: 'u', from: 'new_name', to: 'other' });
    expect(await text('SELECT sum(i)::VARCHAR FROM other.u')).toEqual(['10']);
    db.exec('CREATE TABLE new_name.u(x INTEGER)');
    await expect(relocate(db, { kind: 'move-table', relation: 'u', from: 'new_name', to: 'other' })).rejects.toThrow(/already has u/);
  });

  it('refuses anything a copy would silently lose', async () => {
    db.exec('CREATE SCHEMA strict_one');
    db.exec('CREATE TABLE strict_one.k(id INTEGER PRIMARY KEY)');
    await expect(relocate(db, { kind: 'rename-folder', from: 'strict_one', to: 'x1' })).rejects.toThrow(/constraints/);
    db.exec('CREATE TABLE other.d(n INTEGER DEFAULT 7)');
    await expect(relocate(db, { kind: 'move-table', relation: 'd', from: 'other', to: 'new_name' })).rejects.toThrow(/defaults/);
    db.exec('CREATE VIEW other.v AS SELECT 1 AS one');
    await expect(relocate(db, { kind: 'rename-folder', from: 'other', to: 'x2' })).rejects.toThrow(/constraints|views|defaults/);
    await expect(relocate(db, { kind: 'rename-folder', from: 'new_name', to: 'OTHER' })).rejects.toThrow(/already exists/);
  });
});

describe('nothing is lost silently (Codex P-140 review)', () => {
  const inTx = async (r: Parameters<typeof relocate>[1]) => {
    db.exec('BEGIN');
    try {
      const out = await relocate(db, r);
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  };

  it('refuses a folder holding macros, types or sequences, leaving every object', async () => {
    db.exec('CREATE SCHEMA m1');
    db.exec('CREATE TABLE m1.t AS SELECT 1 AS k');
    db.exec('CREATE MACRO m1.twice(x) AS x * 2');
    await expect(inTx({ kind: 'rename-folder', from: 'm1', to: 'm1_new' })).rejects.toThrow(/holds macros/);
    expect(await text('SELECT m1.twice(4)::VARCHAR')).toEqual(['8']);
    expect(await text('SELECT k::VARCHAR FROM m1.t')).toEqual(['1']);
    db.exec('CREATE SCHEMA m2');
    db.exec("CREATE TYPE m2.mood AS ENUM ('a')");
    await expect(inTx({ kind: 'rename-folder', from: 'm2', to: 'm2_new' })).rejects.toThrow(/custom types/);
    db.exec('CREATE TABLE m2.t(m m2.mood)');
    await expect(inTx({ kind: 'move-table', relation: 't', from: 'm2', to: 'm1' })).rejects.toThrow(/./);
    db.exec('CREATE SCHEMA m3');
    db.exec('CREATE SEQUENCE m3.s');
    await expect(inTx({ kind: 'rename-folder', from: 'm3', to: 'm3_new' })).rejects.toThrow(/sequences/);
  });

  it('keeps table and column comments, and refuses a move that would break a view or macro', async () => {
    db.exec('CREATE SCHEMA c1');
    db.exec('CREATE TABLE c1.notes(k INTEGER, v VARCHAR)');
    db.exec("COMMENT ON TABLE c1.notes IS 'it''s a table'");
    db.exec("COMMENT ON COLUMN c1.notes.k IS 'the key'");
    await inTx({ kind: 'move-table', relation: 'notes', from: 'c1', to: 'c2' });
    expect(await text("SELECT comment FROM duckdb_tables() WHERE schema_name = 'c2'")).toEqual(["it's a table"]);
    expect(await text("SELECT coalesce(comment, '-') FROM duckdb_columns() WHERE schema_name = 'c2' ORDER BY column_index")).toEqual(['the key', '-']);
    await inTx({ kind: 'rename-folder', from: 'c2', to: 'c3' });
    expect(await text("SELECT comment FROM duckdb_tables() WHERE schema_name = 'c3'")).toEqual(["it's a table"]);
    db.exec('USE c3');
    db.exec('CREATE VIEW seen AS SELECT * FROM notes');
    await expect(inTx({ kind: 'move-table', relation: 'notes', from: 'c3', to: 'c1' })).rejects.toThrow(/view in c3 refers to notes/);
    db.exec('DROP VIEW seen');
    db.exec('CREATE MACRO count_notes() AS (SELECT count(*) FROM notes)');
    await expect(inTx({ kind: 'move-table', relation: 'notes', from: 'c3', to: 'c1' })).rejects.toThrow(/macro in c3 refers to notes/);
    db.exec('USE memory.main');
  });
});
