// The probe runner of Query checks: every statement is rendered by DuckDB from the user's own tree
// (or composed only from such renderings and fixed text), returns text cells, and is counted
// against a statement limit. Values cut for display are marked with an ellipsis.
import type { QueryShape, Rows } from '../engine/types';
import { clone, cteEntries, fill, parseSelect, render, type Node } from './tree';
import { asArray, asNode, str } from './tree';

export interface Querier {
  query(sql: string, shape: QueryShape): Promise<Rows>;
}

export const SAMPLE_ROWS = 20;
export const SAMPLE_COLUMNS = 24;
export const CELL_CHARS = 120;
export const MAX_STATEMENTS = 400;

export class TooManyProbes extends Error {
  constructor() {
    super(`the query needs more than ${MAX_STATEMENTS} diagnostic statements; the rest was not checked`);
  }
}

export interface Column {
  readonly name: string;
  readonly type: string;
}

export interface CteEntry {
  readonly key: string;
  readonly value: Node;
}

export class Probe {
  statements = 0;
  private readonly templates = new Map<string, Node>();
  constructor(private readonly q: Querier) {}

  async query(sql: string, shape: QueryShape): Promise<Rows> {
    if (++this.statements > MAX_STATEMENTS) throw new TooManyProbes();
    return this.q.query(`/*qv:checks*/ ${sql}`, shape);
  }

  readonly scalar = async (sql: string): Promise<string | null> => (await this.query(sql, { columns: 1, maxRows: 1, exactRows: 1 }))[0]?.[0] ?? null;

  /** A parsed template (cached; callers must not mutate the result — fill() copies). */
  async template(sql: string): Promise<Node> {
    let t = this.templates.get(sql);
    if (!t) {
      t = await parseSelect(this.scalar, sql);
      this.templates.set(sql, t);
    }
    return t;
  }

  /** `SELECT * FROM <item>`. */
  async selectAll(item: Node): Promise<Node> {
    return fill(await this.template('SELECT * FROM __qv_f'), { __qv_f: item });
  }

  /** `SELECT 1 FROM <item>`, optionally filtered. */
  async selectFrom(item: Node, where: Node | null = null): Promise<Node> {
    const n = fill(await this.template('SELECT 1 FROM __qv_f'), { __qv_f: item });
    n.where_clause = where ? clone(where) : null;
    return n;
  }

  /** A derived-table FROM item `(<node>) AS alias`. */
  async subquery(node: Node, alias: string): Promise<Node> {
    const t = await this.template('SELECT 1 FROM (SELECT 1) AS __qv_s');
    const item = clone(asNode(t.from_table) as Node);
    const inner = asNode(item.subquery) as Node;
    inner.node = clone(node);
    item.alias = alias;
    return item;
  }

  /** The SQL of a node with the given CTEs in scope. */
  async sql(node: Node, ctes: readonly CteEntry[]): Promise<string> {
    const n = clone(node);
    const own = cteEntries(n);
    const names = new Set(own.map((c) => c.key.toLowerCase()));
    const merged = [...ctes.filter((c) => !names.has(c.key.toLowerCase())), ...own];
    const map = Object.create(null) as Node;
    map.map = merged.map((c) => {
      const e = Object.create(null) as Node;
      e.key = c.key;
      e.value = clone(c.value);
      return e;
    });
    n.cte_map = map;
    return render(this.scalar, n);
  }

  /** An expression as SQL text (rendered by the engine; never executed). */
  async text(expr: Node, limit = 160): Promise<string> {
    const n = clone(await this.template('SELECT 1'));
    const e = clone(expr);
    e.alias = '';
    n.select_list = [e];
    const sql = (await render(this.scalar, n)).replace(/^SELECT\s+/i, '').replace(/\s+/g, ' ');
    return sql.length > limit ? `${sql.slice(0, limit)}…` : sql;
  }

  async count(node: Node, ctes: readonly CteEntry[]): Promise<bigint> {
    return this.countSql(await this.sql(node, ctes));
  }

  async countSql(sql: string): Promise<bigint> {
    return BigInt((await this.scalar(`SELECT count(*)::VARCHAR FROM (\n${sql}\n) AS __qv_n`)) ?? '0');
  }

  async describe(sql: string): Promise<Column[]> {
    const rows = await this.query(`DESCRIBE ${sql}`, { maxRows: 5_000 });
    return rows.map((r) => ({ name: r[0] ?? '', type: r[1] ?? '' }));
  }

  /**
   * Up to `limit` rows of a query as display text. Columns named in `hide` (the analyser's own
   * markers) are left out.
   */
  async sample(sql: string, limit = SAMPLE_ROWS, hide: readonly string[] = []): Promise<{ columns: string[]; rows: (string | null)[][] }> {
    const all = await this.describe(sql);
    const keep = all.map((c, i) => ({ ...c, i })).filter((c) => !hide.includes(c.name)).slice(0, SAMPLE_COLUMNS);
    if (!keep.length) return { columns: [], rows: [] };
    const alias = all.map((_, i) => `c${i}`).join(', ');
    const select = keep.map((c) => cut(`c${c.i}`)).join(', ');
    const rows = await this.query(`SELECT ${select} FROM (\n${sql}\n) AS __qv_s(${alias}) LIMIT ${limit}`, { columns: keep.length, maxRows: limit });
    return { columns: keep.map((c) => c.name), rows: rows.map((r) => [...r]) };
  }
}

/** A column's text, cut with a visible ellipsis. */
export const cut = (expr: string) => `CASE WHEN length(CAST(${expr} AS VARCHAR)) > ${CELL_CHARS} THEN left(CAST(${expr} AS VARCHAR), ${CELL_CHARS}) || '…' ELSE CAST(${expr} AS VARCHAR) END`;

/** Names of the aliases a FROM leaf is referred to by. */
export function leafAlias(item: Node): string {
  if (item.alias) return str(item.alias);
  if (item.type === 'BASE_TABLE') return str(item.table_name);
  if (item.type === 'TABLE_FUNCTION') return str(asNode(item.function)?.function_name);
  return '';
}

export const isLeaf = (item: Node) => item.type !== 'JOIN';

/** FROM leaves, left to right. */
export function leaves(item: Node): Node[] {
  if (item.type === 'JOIN') return [...leaves(asNode(item.left) as Node), ...leaves(asNode(item.right) as Node)];
  return item.type === 'EMPTY' ? [] : [item];
}

/** Joins, innermost (leftmost) first. */
export function joins(item: Node): Node[] {
  if (item.type !== 'JOIN') return [];
  return [...joins(asNode(item.left) as Node), ...joins(asNode(item.right) as Node), item];
}

export const usingColumns = (join: Node) => asArray(join.using_columns).map(str);
