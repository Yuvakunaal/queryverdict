// Likely relationships between the tables of the active folder (P-140): candidate column pairs by
// name (the same identifier-like name, or `id` against `<table>_id`), measured exactly: how many
// distinct values match on each side and whether either side is unique. A suggestion, never a
// declared key.
import { quoteIdent } from '../datasets/naming';
import { refuseOpenTransaction } from '../datasets/transaction';
import { sqlString } from '../engine/lockdown';
import type { EngineSession } from '../engine/session';
import type { Lease, OperationHandle, QueryShape, Rows } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { looksLikeId } from './joinChecks';
import { checksBounds } from './service';

export const MAX_TABLES = 40;
export const MAX_CANDIDATES = 60;
/** A pair is listed when at least this share of the smaller side's distinct values match. */
export const MIN_OVERLAP_PERCENT = 30;

export type Cardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';

export interface SideStats {
  readonly table: string;
  readonly column: string;
  readonly type: string;
  readonly distinct: string;
  readonly matched: string;
  readonly unique: boolean;
}

export interface Relationship {
  readonly left: SideStats;
  readonly right: SideStats;
  readonly cardinality: Cardinality;
  readonly typesDiffer: boolean;
  /** A ready join of the two tables on these columns. */
  readonly sql: string;
}

export interface RelationshipReport {
  readonly relationships: readonly Relationship[];
  readonly tables: number;
  readonly pairs: number;
  readonly notes: readonly string[];
}

interface Column {
  readonly table: string;
  readonly name: string;
  readonly type: string;
}

const KEYISH = /(^id$|_id$|id$|_key$|_code$|_no$|_num$)/i;
const family = (t: string) => (/INT/i.test(t) && !/INTERVAL/i.test(t) ? 'int' : /VARCHAR|TEXT|CHAR/i.test(t) ? 'text' : /UUID/i.test(t) ? 'uuid' : /DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL/i.test(t) ? 'decimal' : t.toUpperCase());
const comparable = (a: string, b: string) => {
  const x = family(a);
  const y = family(b);
  return x === y || (x === 'int' && y === 'text') || (x === 'text' && y === 'int') || (x === 'int' && y === 'decimal') || (x === 'decimal' && y === 'int') || (x === 'text' && y === 'uuid') || (x === 'uuid' && y === 'text');
};

/** Candidate pairs by name, most likely first. */
export function candidates(columns: readonly Column[]): [Column, Column][] {
  const out: [Column, Column][] = [];
  for (const [i, a] of columns.entries()) {
    for (const b of columns.slice(i + 1)) {
      if (a.table === b.table || !comparable(a.type, b.type) || /BOOL/i.test(a.type)) continue;
      const x = a.name.toLowerCase();
      const y = b.name.toLowerCase();
      const same = x === y && KEYISH.test(x) && x !== 'id';
      const idPair = (x === 'id' && y !== 'id' && looksLikeId(y, a.table)) || (y === 'id' && x !== 'id' && looksLikeId(x, b.table));
      if (same || idPair) out.push([a, b]);
    }
  }
  return out;
}

export const joinSql = (l: SideStats, r: SideStats, typesDiffer: boolean) => {
  const a = l.table === 'a' || r.table === 'a' ? 't1' : 'a';
  const b = a === 'a' ? 'b' : 't2';
  const left = `${a}.${quoteIdent(l.column)}`;
  const right = `${b}.${quoteIdent(r.column)}`;
  const on = typesDiffer ? `CAST(${right} AS VARCHAR) = CAST(${left} AS VARCHAR)` : `${right} = ${left}`;
  return `SELECT *\nFROM ${quoteIdent(l.table)} AS ${a}\nLEFT JOIN ${quoteIdent(r.table)} AS ${b} ON ${on}\nLIMIT 100;\n`;
};

export async function measureRelationships(q: { query(sql: string, shape: QueryShape): Promise<Rows> }): Promise<RelationshipReport> {
  const notes: string[] = [];
  const tables = await q.query(`SELECT table_name FROM duckdb_tables() WHERE database_name = current_database() AND schema_name = current_schema() ORDER BY 1`, { columns: 1, maxRows: 10_000 });
  const names = tables.map((r) => r[0] ?? '').filter((n) => n && !n.startsWith('__qv'));
  if (names.length > MAX_TABLES) notes.push(`Only the first ${MAX_TABLES} of ${names.length} tables were compared.`);
  const used = names.slice(0, MAX_TABLES);
  if (used.length < 2) return { relationships: [], tables: used.length, pairs: 0, notes };
  const rows = await q.query(`SELECT table_name, column_name, data_type FROM duckdb_columns() WHERE database_name = current_database() AND schema_name = current_schema() AND table_name IN (${used.map(sqlString).join(', ')}) ORDER BY table_name, column_index`, { columns: 3, maxRows: 20_000 });
  const columns = rows.map((r) => ({ table: r[0] ?? '', name: r[1] ?? '', type: r[2] ?? '' }));
  let pairs = candidates(columns);
  if (pairs.length > MAX_CANDIDATES) {
    notes.push(`Only the first ${MAX_CANDIDATES} of ${pairs.length} candidate column pairs were measured.`);
    pairs = pairs.slice(0, MAX_CANDIDATES);
  }
  const found: Relationship[] = [];
  for (const [a, b] of pairs) {
    const side = (c: Column) => `SELECT CAST(${quoteIdent(c.name)} AS VARCHAR) AS v, count(*) AS n FROM ${quoteIdent(c.table)} WHERE ${quoteIdent(c.name)} IS NOT NULL GROUP BY 1`;
    const [ad, am, au, bd, bm, bu] = (
      await q.query(
        `/*qv:relationships*/ WITH l AS MATERIALIZED (${side(a)}), r AS MATERIALIZED (${side(b)})
SELECT CAST((SELECT count(*) FROM l) AS VARCHAR), CAST((SELECT count(*) FROM l SEMI JOIN r USING (v)) AS VARCHAR), CAST(coalesce((SELECT max(n) FROM l), 0) <= 1 AS VARCHAR),
CAST((SELECT count(*) FROM r) AS VARCHAR), CAST((SELECT count(*) FROM r SEMI JOIN l USING (v)) AS VARCHAR), CAST(coalesce((SELECT max(n) FROM r), 0) <= 1 AS VARCHAR)`,
        { columns: 6, maxRows: 1, exactRows: 1 },
      )
    )[0] as string[];
    const smaller = BigInt(ad!) < BigInt(bd!) ? BigInt(ad!) : BigInt(bd!);
    if (smaller === 0n || BigInt(am!) * 100n < smaller * BigInt(MIN_OVERLAP_PERCENT)) continue;
    let left: SideStats = { table: a.table, column: a.name, type: a.type, distinct: ad!, matched: am!, unique: au === 'true' };
    let right: SideStats = { table: b.table, column: b.name, type: b.type, distinct: bd!, matched: bm!, unique: bu === 'true' };
    // List the "many" side first (the side a join usually starts from).
    if (left.unique && !right.unique) [left, right] = [right, left];
    const cardinality: Cardinality = left.unique && right.unique ? 'one-to-one' : right.unique ? 'many-to-one' : left.unique ? 'one-to-many' : 'many-to-many';
    const typesDiffer = family(left.type) !== family(right.type);
    found.push({ left, right, cardinality, typesDiffer, sql: joinSql(left, right, typesDiffer) });
  }
  const share = (r: Relationship) => Number(r.left.matched) / Math.max(1, Number(r.left.distinct));
  found.sort((x, y) => Number(x.cardinality === 'many-to-many') - Number(y.cardinality === 'many-to-many') || share(y) - share(x) || x.left.table.localeCompare(y.left.table));
  return { relationships: found, tables: used.length, pairs: pairs.length, notes };
}

export function findRelationships(session: EngineSession, profile: ReleaseProfile): OperationHandle<RelationshipReport> {
  return session.submit<RelationshipReport>(
    'checks',
    async (lease: Lease) => {
      await refuseOpenTransaction(lease, 'looking for relationships');
      return measureRelationships(lease);
    },
    checksBounds(profile),
    'relationships between tables',
  );
}
