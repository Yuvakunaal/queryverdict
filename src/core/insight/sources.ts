// The tables a FROM clause reads, with their columns, and resolution of column references to them.
import { leafAlias, leaves, type Column, type CteEntry, type Probe } from './probe';
import { columnRefs, str, type Node } from './tree';

export type SourceKind = 'table' | 'cte' | 'subquery' | 'function';

export interface Source {
  readonly alias: string;
  readonly item: Node;
  readonly kind: SourceKind;
  /** The table or CTE name read, when there is one. */
  readonly name: string;
  readonly columns: readonly Column[];
}

export async function sourcesOf(probe: Probe, from: Node, ctes: readonly CteEntry[]): Promise<Source[]> {
  const out: Source[] = [];
  for (const item of leaves(from)) {
    const name = item.type === 'BASE_TABLE' ? str(item.table_name) : '';
    const kind: SourceKind = item.type === 'BASE_TABLE' ? (ctes.some((c) => c.key.toLowerCase() === name.toLowerCase()) ? 'cte' : 'table') : item.type === 'SUBQUERY' ? 'subquery' : 'function';
    const columns = await probe.describe(await probe.sql(await probe.selectAll(item), ctes));
    out.push({ alias: leafAlias(item), item, kind, name, columns });
  }
  return out;
}

export interface Resolved {
  readonly source: Source;
  readonly column: Column;
}

export function resolveRef(parts: readonly string[], sources: readonly Source[]): Resolved | null {
  const col = (parts[parts.length - 1] ?? '').toLowerCase();
  const find = (s: Source) => s.columns.find((c) => c.name.toLowerCase() === col);
  if (parts.length >= 2) {
    const alias = (parts[parts.length - 2] ?? '').toLowerCase();
    const s = sources.find((x) => x.alias.toLowerCase() === alias);
    if (!s) return null;
    const c = find(s) ?? (col === 'rowid' && s.kind === 'table' ? { name: 'rowid', type: 'BIGINT' } : undefined);
    return c ? { source: s, column: c } : null;
  }
  const hits = sources.flatMap((s) => {
    const c = find(s);
    return c ? [{ source: s, column: c }] : [];
  });
  return hits.length >= 1 ? (hits[0] as Resolved) : null;
}

/**
 * The sources an expression reads. Null when a reference cannot be resolved here (for example a
 * select alias, a lambda parameter or an outer column), so no conclusion is drawn from it.
 */
export function sourcesIn(expr: Node, sources: readonly Source[]): Set<Source> | null {
  const out = new Set<Source>();
  for (const parts of columnRefs(expr)) {
    const r = resolveRef(parts, sources);
    if (!r) return null;
    out.add(r.source);
  }
  return out;
}

export const isTextType = (t: string) => /^(VARCHAR|CHAR|TEXT|STRING)/i.test(t);
export const isNumericType = (t: string) => /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|FLOAT|REAL|DOUBLE|DECIMAL|NUMERIC)/i.test(t);
