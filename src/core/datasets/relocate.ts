// Renaming a folder and moving a table between folders (P-140). DuckDB 1.5.4 cannot rename a schema
// or move a table between schemas ("Not implemented"), so both copy the tables into the new place and
// drop the old one, inside one transaction. Table and column comments are copied and the copy is
// verified; anything else a copy would lose or break (constraints, defaults, indexes, generated
// columns, tags, views, macros, sequences, custom types) refuses the operation instead.
import type { EngineSession } from '../engine/session';
import type { Lease, OperationBounds, OperationHandle, QueryShape, Rows } from '../engine/types';
import { sqlString } from '../engine/lockdown';
import { DEFAULT_SCHEMA } from '../query/folderGuard';
import { RefusedError } from '../util/errors';
import { quoteIdent } from './naming';
import { beginOwnTransaction } from './transaction';

export interface Moved {
  readonly relation: string;
  readonly database: string;
  readonly schema: string;
  readonly oid: string;
  readonly previousOid: string;
}

export type Relocation =
  | { readonly kind: 'rename-folder'; readonly from: string; readonly to: string }
  | { readonly kind: 'move-table'; readonly relation: string; readonly from: string; readonly to: string };

type Q = { query(sql: string, shape: QueryShape): Promise<Rows> };

const place = (schema: string) => `database_name = current_database() AND schema_name = ${sqlString(schema)}`;
/** A regular expression matching `name` as a whole word (for finding references in stored SQL). */
const word = (name: string) => `(^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_]|$)`;

/**
 * Why a table (or a whole folder) cannot be copied faithfully, or null. Every kind of object a
 * schema can hold is inventoried; comments on tables and columns are copied, everything else that
 * a copy would lose or break refuses the operation.
 */
export async function cannotRelocate(q: Q, from: string, relation: string | null): Promise<string | null> {
  const here = place(from);
  const table = relation === null ? '' : ` AND table_name = ${sqlString(relation)}`;
  const count = (sql: string) => `CAST((SELECT count(*) FROM ${sql}) AS VARCHAR)`;
  // For one table: views and macros beside it whose SQL names it would break once it left.
  const refers = relation === null ? '' : ` AND regexp_matches(lower(coalesce(sql, '')), ${sqlString(word(relation.toLowerCase()))})`;
  const macroRefers = relation === null ? '' : ` AND regexp_matches(lower(coalesce(macro_definition, '')), ${sqlString(word(relation.toLowerCase()))})`;
  const [row] = await q.query(
    `SELECT ${[
      count(`duckdb_constraints() WHERE ${here}${table}`),
      count(`duckdb_columns() WHERE ${here}${table} AND column_default IS NOT NULL`),
      count(`duckdb_indexes() WHERE ${here}${table}`),
      count(`duckdb_tables() WHERE ${here}${table} AND (coalesce(sql, '') ILIKE '%GENERATED%' OR cardinality(tags) > 0)`),
      count(`duckdb_views() WHERE ${here} AND NOT internal${refers}`),
      count(`duckdb_functions() WHERE ${here} AND NOT internal${macroRefers}`),
      relation === null ? count(`duckdb_sequences() WHERE ${here}`) : "'0'",
      relation === null
        ? count(`duckdb_types() WHERE ${here} AND NOT internal`)
        : `CASE WHEN (SELECT count(*) FROM duckdb_columns() WHERE ${here}${table} AND data_type LIKE '%ENUM(%') > 0 THEN ${count(`duckdb_types() WHERE ${here} AND NOT internal`)} ELSE '0' END`,
    ].join(', ')}`,
    { columns: 8, maxRows: 1, exactRows: 1 },
  );
  const [constraints, defaults, indexes, special, views, macros, sequences, types] = (row ?? []).map((v) => Number(v ?? '0'));
  const subject = relation ?? `the folder ${from}`;
  if (constraints) return `${subject} has constraints (such as a primary key or NOT NULL) that a copy would lose.`;
  if (defaults) return `${subject} has column defaults that a copy would lose.`;
  if (indexes) return `${subject} has indexes that a copy would lose.`;
  if (special) return `${subject} has generated columns or tags that a copy would lose.`;
  if (views) return relation === null ? `${subject} holds views, which a copy would lose. Drop or recreate them first.` : `A view in ${from} refers to ${relation} and would break. Drop or change it first.`;
  if (macros) return relation === null ? `${subject} holds macros, which a copy would lose. Drop them first.` : `A macro in ${from} refers to ${relation} and would break. Drop or change it first.`;
  if (sequences) return `${subject} holds sequences, which a copy would lose.`;
  if (types) return `${subject} ${relation === null ? 'holds custom types' : 'uses custom types of this folder'}, which a copy would lose.`;
  return null;
}

interface Shape {
  readonly comment: string | null;
  readonly rows: string;
  readonly columns: readonly (readonly (string | null)[])[];
}

/** What a faithful copy must reproduce: columns with their types and comments, comment and rows. */
async function shapeOf(q: Q, schema: string, relation: string): Promise<Shape> {
  const at = `${place(schema)} AND table_name = ${sqlString(relation)}`;
  const table = await q.query(`SELECT comment FROM duckdb_tables() WHERE ${at}`, { columns: 1, maxRows: 1, exactRows: 1 });
  const columns = await q.query(`SELECT column_name, data_type, comment FROM duckdb_columns() WHERE ${at} ORDER BY column_index`, { columns: 3, maxRows: 10_000 });
  const rows = await q.query(`SELECT CAST(count(*) AS VARCHAR) FROM ${quoteIdent(schema)}.${quoteIdent(relation)}`, { columns: 1, maxRows: 1, exactRows: 1 });
  return { comment: table[0]?.[0] ?? null, rows: rows[0]?.[0] ?? '', columns };
}

async function copyTable(q: Q, from: string, to: string, name: string): Promise<void> {
  const source = await shapeOf(q, from, name);
  const target = `${quoteIdent(to)}.${quoteIdent(name)}`;
  await q.query(`CREATE TABLE ${target} AS SELECT * FROM ${quoteIdent(from)}.${quoteIdent(name)}`, { maxRows: 10 });
  if (source.comment !== null) await q.query(`COMMENT ON TABLE ${target} IS ${sqlString(source.comment)}`, { maxRows: 10 });
  for (const [column, , comment] of source.columns) {
    if (comment !== null && comment !== undefined) await q.query(`COMMENT ON COLUMN ${target}.${quoteIdent(column as string)} IS ${sqlString(comment)}`, { maxRows: 10 });
  }
  // Verified before anything is dropped; a difference rolls the whole operation back.
  const copy = await shapeOf(q, to, name);
  if (JSON.stringify(copy) !== JSON.stringify(source)) throw new RefusedError(`Nothing was changed: the copy of ${name} would not be identical to the original.`);
}

/**
 * The copy-and-drop itself, inside the caller's transaction. Tables are dropped one by one and the
 * old folder without CASCADE, so anything not accounted for makes DuckDB refuse (and the caller
 * roll back). Returns where each table now is.
 */
export async function relocate(q: Q, r: Relocation): Promise<Moved[]> {
  const why = await cannotRelocate(q, r.from, r.kind === 'move-table' ? r.relation : null);
  if (why) throw new RefusedError(`Nothing was changed: ${why}`);
  const listed = await q.query(`SELECT table_name, table_oid::VARCHAR, database_name FROM duckdb_tables() WHERE ${place(r.from)}${r.kind === 'move-table' ? ` AND table_name = ${sqlString(r.relation)}` : ''} ORDER BY table_name`, { columns: 3, maxRows: 10_000 });
  if (r.kind === 'move-table' && listed.length !== 1) throw new RefusedError(`${r.relation} is no longer in ${r.from}. Refresh the dataset list.`);
  if (r.kind === 'rename-folder') {
    const taken = await q.query(`SELECT count(*)::VARCHAR FROM duckdb_schemas() WHERE database_name = current_database() AND lower(schema_name) = lower(${sqlString(r.to)})`, { columns: 1, maxRows: 1, exactRows: 1 });
    if (taken[0]?.[0] !== '0') throw new RefusedError(`A schema named ${r.to} already exists.`);
    await q.query(`CREATE SCHEMA ${quoteIdent(r.to)}`, { maxRows: 10 });
  } else {
    await q.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(r.to)}`, { maxRows: 10 });
    const taken = await q.query(`SELECT CAST((SELECT count(*) FROM duckdb_tables() WHERE ${place(r.to)} AND lower(table_name) = lower(${sqlString(r.relation)})) + (SELECT count(*) FROM duckdb_views() WHERE ${place(r.to)} AND lower(view_name) = lower(${sqlString(r.relation)})) AS VARCHAR)`, { columns: 1, maxRows: 1, exactRows: 1 });
    if (taken[0]?.[0] !== '0') throw new RefusedError(`The folder ${r.to} already has ${r.relation}. Remove or rename one first.`);
  }
  for (const [name] of listed) await copyTable(q, r.from, r.to, name as string);
  for (const [name] of listed) await q.query(`DROP TABLE ${quoteIdent(r.from)}.${quoteIdent(name as string)}`, { maxRows: 10 });
  if (r.kind === 'rename-folder') await q.query(`DROP SCHEMA ${quoteIdent(r.from)}`, { maxRows: 10 });
  const now = await q.query(`SELECT table_name, table_oid::VARCHAR, database_name FROM duckdb_tables() WHERE ${place(r.to)}`, { columns: 3, maxRows: 10_000 });
  return listed.map(([name, previous]) => {
    const hit = now.find((x) => x[0] === name);
    return { relation: name as string, database: hit?.[2] ?? '', schema: r.to, oid: hit?.[1] ?? '', previousOid: previous as string };
  });
}

export function relocateOperation(session: EngineSession, bounds: OperationBounds, r: Relocation, onCommitted: (moved: readonly Moved[]) => void): OperationHandle<readonly Moved[]> {
  const protectedName = (n: string) => n.toLowerCase() === DEFAULT_SCHEMA || n.toLowerCase() === 'main';
  const reason = r.kind !== 'rename-folder' ? null
    : protectedName(r.from) || protectedName(r.to) ? 'The Default folder cannot be renamed.'
    : r.from.toLowerCase() === r.to.toLowerCase() ? 'Folder names ignore capital letters, so choose a different name.'
    : null;
  if (reason) {
    return { id: `local-${crypto.randomUUID()}` as OperationHandle<readonly Moved[]>['id'], kind: 'remove', generation: null, result: Promise.resolve({ terminal: { status: 'refused', reason }, generation: null }), cancel: () => undefined };
  }
  return session.submit<readonly Moved[]>('remove', async (lease: Lease) => {
    await beginOwnTransaction(lease, r.kind === 'rename-folder' ? 'renaming a folder' : 'moving a table');
    try {
      // The folder being renamed may be the current schema; step out before dropping it.
      await lease.query(`USE ${quoteIdent(DEFAULT_SCHEMA)}`, { maxRows: 1 });
      const moved = await relocate(lease, r);
      await lease.query('COMMIT', { maxRows: 1 });
      lease.forgetCleanup('ROLLBACK');
      // Synchronously after the commit, before any other operation can apply the old folder list.
      onCommitted(moved);
      return moved;
    } finally {
      session.invalidateFolders();
      session.markDataChanged();
    }
  }, bounds, r.kind === 'rename-folder' ? `folder ${r.from}` : r.relation);
}
