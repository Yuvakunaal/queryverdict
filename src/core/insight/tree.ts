// Helpers over DuckDB's serialised parse tree (json_serialize_sql, engine v1.5.4). Probes are
// built by moving pieces of the user's own tree into small templates and letting the engine render
// them back (json_deserialize_sql), so identifiers and literals are quoted by DuckDB, never by us.
// Numbers keep their exact text (lossless JSON).
import { sqlString } from '../engine/lockdown';
import { cloneLossless, isJsonObject, parseLossless, stringifyLossless, type JsonObject, type JsonValue } from '../util/lossless-json';

export type Node = JsonObject;
export type Scalar = (sql: string) => Promise<string | null>;

export const asArray = (v: JsonValue | undefined): JsonValue[] => (Array.isArray(v) ? v : []);
export const asNode = (v: JsonValue | undefined): Node | null => (v !== undefined && isJsonObject(v) ? v : null);
export const str = (v: JsonValue | undefined): string => (typeof v === 'string' ? v : '');
export const clone = <T extends JsonValue>(v: T): T => cloneLossless(v) as T;

export class ParseFailed extends Error {}

/** Parses one SELECT statement; throws ParseFailed with DuckDB's message otherwise. */
export async function parseSelect(scalar: Scalar, sql: string): Promise<Node> {
  const raw = await scalar(`SELECT json_serialize_sql(${sqlString(sql)})::VARCHAR`);
  const doc = asNode(raw === null ? undefined : parseLossless(raw));
  if (!doc) throw new ParseFailed('the parser returned nothing');
  if (doc.error === true) throw new ParseFailed(str(doc.error_message) || 'the query could not be parsed');
  const statements = asArray(doc.statements);
  if (statements.length !== 1) throw new ParseFailed(`${statements.length} statements; checks read one SELECT at a time`);
  const node = asNode(asNode(statements[0] as JsonValue)?.node);
  if (!node) throw new ParseFailed('unexpected parser shape');
  return node;
}

/** Renders a query node back to SQL through the engine. */
export async function render(scalar: Scalar, node: Node): Promise<string> {
  const doc = Object.create(null) as Node;
  const stmt = Object.create(null) as Node;
  stmt.node = node;
  stmt.named_param_map = [];
  doc.error = false;
  doc.statements = [stmt];
  const text = await scalar(`SELECT json_deserialize_sql(${sqlString(stringifyLossless(doc))})::VARCHAR`);
  if (!text) throw new Error('the engine could not render a probe');
  return text;
}

/**
 * A copy of `template` in which every table named in `tables` is replaced by that FROM item, and
 * every one-part column reference named in `exprs` by that expression. A list value is spliced
 * into the surrounding list.
 */
export function fill(template: Node, tables: Record<string, Node>, exprs: Record<string, Node | readonly Node[]> = {}): Node {
  const visit = (v: JsonValue): JsonValue | JsonValue[] => {
    if (Array.isArray(v)) {
      const out: JsonValue[] = [];
      for (const x of v) {
        const r = visit(x);
        if (Array.isArray(r) && !Array.isArray(x)) out.push(...r);
        else out.push(r as JsonValue);
      }
      return out;
    }
    if (!isJsonObject(v)) return v;
    if (v.type === 'BASE_TABLE' && typeof v.table_name === 'string' && Object.prototype.hasOwnProperty.call(tables, v.table_name)) return clone(tables[v.table_name] as Node);
    if (v.class === 'COLUMN_REF') {
      const names = asArray(v.column_names);
      const name = names.length === 1 ? str(names[0]) : '';
      if (name && Object.prototype.hasOwnProperty.call(exprs, name)) {
        const r = exprs[name] as Node | readonly Node[];
        if (Array.isArray(r)) return r.map((x) => clone(x as Node));
        const copy = clone(r as Node);
        // The placeholder's alias (AS …) names the substituted expression.
        if (v.alias) copy.alias = v.alias;
        return copy;
      }
    }
    const o = Object.create(null) as Node;
    for (const [k, x] of Object.entries(v)) o[k] = visit(x) as JsonValue;
    return o;
  };
  return visit(template) as Node;
}

/** Visits every object in the tree. Returning false stops descent into that object. */
export function walk(v: JsonValue | undefined, fn: (n: Node) => boolean | void): void {
  if (Array.isArray(v)) {
    for (const x of v) walk(x, fn);
    return;
  }
  if (v === undefined || !isJsonObject(v)) return;
  if (fn(v) === false) return;
  for (const x of Object.values(v)) walk(x, fn);
}

/** Visits an expression without entering subqueries (their columns belong to another scope). */
export function walkExpr(v: JsonValue | undefined, fn: (n: Node) => boolean | void): void {
  walk(v, (n) => {
    if (n.class === 'SUBQUERY') {
      // The outer operand of IN/ANY still belongs to this scope.
      walkExpr(n.child, fn);
      return false;
    }
    return fn(n);
  });
}

export function columnRefs(v: JsonValue | undefined): string[][] {
  const out: string[][] = [];
  walkExpr(v, (n) => {
    if (n.class === 'COLUMN_REF') out.push(asArray(n.column_names).map(str));
  });
  return out;
}

export function functionNames(v: JsonValue | undefined): Set<string> {
  const out = new Set<string>();
  walk(v, (n) => {
    if (typeof n.function_name === 'string' && n.function_name) out.add(n.function_name.toLowerCase());
  });
  return out;
}

/** A canonical text of an expression, ignoring source positions and aliases. */
export function shapeOf(v: JsonValue | undefined): string {
  const strip = (x: JsonValue): JsonValue => {
    if (Array.isArray(x)) return x.map(strip);
    if (!isJsonObject(x)) return x;
    const o = Object.create(null) as Node;
    for (const k of Object.keys(x).sort()) if (k !== 'query_location' && k !== 'alias') o[k] = strip(x[k] as JsonValue);
    return o;
  };
  return v === undefined ? '' : stringifyLossless(strip(v));
}

export const isNullConstant = (n: Node | null): boolean => !!n && n.class === 'CONSTANT' && asNode(n.value)?.is_null === true;

/** The conjuncts of an AND tree. */
export function conjuncts(v: Node | null): Node[] {
  if (!v) return [];
  if (v.class === 'CONJUNCTION' && v.type === 'CONJUNCTION_AND') return asArray(v.children).flatMap((c) => conjuncts(asNode(c)));
  return [v];
}

export const modifier = (node: Node, type: string): Node | null => asArray(node.modifiers).map((m) => asNode(m)).find((m): m is Node => !!m && m.type === type) ?? null;

export const cteEntries = (node: Node): { key: string; value: Node }[] =>
  asArray(asNode(node.cte_map)?.map).flatMap((e) => {
    const o = asNode(e);
    const value = o ? asNode(o.value) : null;
    return o && value ? [{ key: str(o.key), value }] : [];
  });
