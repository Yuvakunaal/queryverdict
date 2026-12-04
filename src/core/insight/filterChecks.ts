// Filter checks: rows kept, rejected and "unknown" (NULL) by WHERE; WHERE clauses that remove the
// rows an outer join kept; NOT IN against NULL; comparisons with the NULL literal; and TRY_CAST
// values that silently became NULL.
import { and } from './joinChecks';
import { num, plural, type Collector } from './collector';
import { cut, isLeaf, joins, leafAlias, type CteEntry } from './probe';
import { sourcesIn, type Source } from './sources';
import { asArray, asNode, clone, columnRefs, fill, isNullConstant, shapeOf, str, walkExpr, type Node } from './tree';

const NEGATIONS = new Set(['COMPARE_NOTEQUAL', 'OPERATOR_NOT', 'COMPARE_NOT_IN', 'COMPARE_NOT_LIKE', 'COMPARE_NOT_BETWEEN']);

function negated(w: Node): boolean {
  let out = false;
  walkExpr(w, (n) => {
    if (NEGATIONS.has(str(n.type)) || /^!~~|^not_/i.test(str(n.function_name))) out = true;
  });
  return out;
}

async function wrapCondition(c: Collector, template: string, w: Node): Promise<Node> {
  return fill(await c.probe.template(template), {}, { __qv_a: w }).where_clause as Node;
}

export interface WhereOutcome {
  readonly step: string;
  readonly rowsOut: bigint;
}

export async function checkWhere(c: Collector, from: Node, where: Node, sources: readonly Source[], ctes: readonly CteEntry[], scope: string): Promise<WhereOutcome | null> {
  const { probe } = c;
  return c.attempt(`WHERE in ${scope}`, async () => {
    const before = await probe.count(await probe.selectFrom(from), ctes);
    const kept = await probe.count(await probe.selectFrom(from, where), ctes);
    const isNull = await wrapCondition(c, 'SELECT 1 WHERE __qv_a IS NULL', where);
    const unknown = await probe.count(await probe.selectFrom(from, isNull), ctes);
    const rejected = before - kept - unknown;
    const isFalse = await wrapCondition(c, 'SELECT 1 WHERE NOT __qv_a', where);
    const rows = async (w: Node | null) => {
      const n = await probe.selectAll(from);
      n.where_clause = w;
      return probe.sql(n, ctes);
    };
    const samples = [];
    const k = await c.sample('kept', 'Kept rows', () => rows(where), kept);
    if (k) samples.push(k);
    const r = await c.sample('rejected', 'Rejected (false)', () => rows(isFalse), rejected);
    if (r) samples.push(r);
    const u = await c.sample('unknown', 'Rejected (unknown: NULL)', () => rows(isNull), unknown);
    if (u) samples.push(u);
    const step = c.step({ scope, kind: 'where', label: 'WHERE', detail: await probe.text(where), rowsIn: before.toString(), rowsOut: kept.toString(), samples });
    c.covered('rows kept, rejected and unknown (NULL) at every WHERE');
    if (unknown > 0n) {
      const loud = negated(where);
      c.find({
        code: 'rows-unknown', category: loud ? 'suspicious' : 'observed', step,
        title: `${plural(unknown, 'row')} dropped because the filter was unknown (NULL), not false`,
        detail: `A NULL in a column the WHERE clause tests makes the condition unknown, and unknown rows are removed.${loud ? ' With <>, NOT or NOT IN this is easy to miss: NULL <> \'x\' is not true.' : ''}`,
        suggestion: 'Add OR column IS NULL (or use COALESCE) if these rows should be handled.',
        ...(u ? { evidence: { ...u, note: 'Rows removed because of NULL' } } : {}),
      });
    }
    await checkOuterKill(c, from, where, sources, ctes, step);
    return { step, rowsOut: kept };
  });
}

/** WHERE conditions on the optional side of an outer join that remove the rows it kept. */
async function checkOuterKill(c: Collector, from: Node, where: Node, sources: readonly Source[], ctes: readonly CteEntry[], step: string): Promise<void> {
  const { probe } = c;
  const used = sourcesIn(where, sources) ?? new Set<Source>();
  for (const join of joins(from)) {
    const type = str(join.join_type);
    if (!['REGULAR', 'NATURAL'].includes(str(join.ref_type)) || !['LEFT', 'RIGHT', 'FULL'].includes(type)) continue;
    const optional = [type !== 'RIGHT' ? asNode(join.right) : null, type !== 'LEFT' ? asNode(join.left) : null].filter((x): x is Node => !!x);
    for (const side of optional) {
      if (!isLeaf(side)) {
        c.skip('WHERE against the optional side of an outer join that is itself a join');
        continue;
      }
      const alias = leafAlias(side);
      const source = sources.find((s) => s.alias === alias);
      if (!source || !used.has(source)) continue;
      await c.attempt(`rows the ${type} JOIN kept for ${alias}`, async () => {
        const marked = await probe.template('SELECT *, true AS __qv_matched FROM __qv_f');
        const bare = clone(side);
        const inner = fill(marked, { __qv_f: bare });
        const wrapped = await probe.subquery(inner, alias);
        const replaced = replace(from, side, wrapped);
        const ref = await probe.template('SELECT 1 WHERE __qv_t.__qv_matched IS NULL');
        const unmatched = clone(ref.where_clause as Node);
        walkExpr(unmatched, (n) => {
          if (n.class === 'COLUMN_REF') n.column_names = [alias, '__qv_matched'];
        });
        const preserved = await probe.count(await probe.selectFrom(replaced, unmatched), ctes);
        if (preserved === 0n) return;
        const survivors = await probe.count(await probe.selectFrom(replaced, await and(c, [unmatched, where])), ctes);
        const lost = preserved - survivors;
        c.covered('WHERE conditions that remove rows an outer join kept');
        if (lost === 0n) return;
        const removed = await and(c, [unmatched, await wrapCondition(c, 'SELECT 1 WHERE __qv_a IS NOT TRUE', where)]);
        const view = await probe.selectAll(replaced);
        view.where_clause = removed;
        const sample = await c.sample('outer', 'Kept by the join, removed by WHERE', async () => probe.sql(view, ctes), lost, ['__qv_matched']);
        const label = type;
        c.find({
          code: 'where-after-outer-join', category: 'suspicious', step,
          title: lost === preserved ? `WHERE turned the ${label} JOIN into an inner join` : `WHERE removed ${num(lost)} of the ${num(preserved)} rows the ${label} JOIN kept`,
          detail: `The join kept ${plural(preserved, 'row')} without a ${source.name || alias} match, and the condition on ${alias} then removed ${lost === preserved ? 'all of them' : `${num(lost)}`}: comparing a missing (NULL) value is never true.`,
          suggestion: `Move the condition on ${alias} into the ON clause, or add OR ${alias}.<column> IS NULL.`,
          ...(sample ? { evidence: { ...sample, note: 'Rows the join kept that WHERE removed' } } : {}),
        });
      });
    }
  }
}

/** A copy of a FROM tree with one leaf (found by identity) replaced. */
export function replace(tree: Node, target: Node, with_: Node): Node {
  if (tree === target) return clone(with_);
  if (tree.type !== 'JOIN') return clone(tree);
  const o = Object.create(null) as Node;
  for (const [k, v] of Object.entries(tree)) o[k] = k === 'left' || k === 'right' ? replace(v as Node, target, with_) : clone(v);
  return o;
}

/** Structural NULL traps anywhere in this query block's expressions. */
export async function checkNullTraps(c: Collector, node: Node, ctes: readonly CteEntry[], scope: string, step: string | null): Promise<void> {
  const exprs = [node.where_clause, node.having, node.qualify, ...asArray(node.select_list)].filter(Boolean) as Node[];
  const equals: string[] = [];
  const notInLiteral: number[] = [];
  const subqueries: { subquery: Node; child: Node | null }[] = [];
  for (const e of exprs) {
    walkExpr(e, (n) => {
      if (n.class === 'COMPARISON' && str(n.type) !== 'COMPARE_DISTINCT_FROM' && str(n.type) !== 'COMPARE_NOT_DISTINCT_FROM' && (isNullConstant(asNode(n.left)) || isNullConstant(asNode(n.right)))) {
        equals.push(str(n.type));
      }
      if (n.type === 'COMPARE_NOT_IN' && asArray(n.children).slice(1).some((x) => isNullConstant(asNode(x)))) notInLiteral.push(1);
      if (n.type === 'OPERATOR_NOT') {
        const child = asNode(asArray(n.children)[0]);
        if (child?.class === 'SUBQUERY' && child.subquery_type === 'ANY') {
          const q = asNode(asNode(child.subquery)?.node);
          if (q) subqueries.push({ subquery: q, child: asNode(child.child) });
        }
      }
    });
  }
  c.covered('comparisons with NULL and NOT IN with NULL values');
  if (equals.length) {
    const op = equals[0] === 'COMPARE_NOTEQUAL' ? '<>' : '=';
    c.find({ code: 'compares-to-null', category: 'suspicious', step, title: `Comparing with NULL using ${op} never matches`, detail: `In ${scope}, a value is compared with NULL using ${op}. The result is always unknown, so the condition never selects a row.`, suggestion: op === '=' ? 'Use IS NULL.' : 'Use IS NOT NULL.' });
  }
  if (notInLiteral.length) c.find({ code: 'not-in-null', category: 'suspicious', step, title: 'NOT IN a list that contains NULL is never true', detail: `In ${scope}, a NOT IN list contains NULL, so no row can satisfy it.`, suggestion: 'Remove NULL from the list.' });
  for (const { subquery } of subqueries) {
    await c.attempt(`NOT IN subquery in ${scope} (it may refer to the outer query)`, async () => {
      const sql = await c.probe.sql(subquery, ctes);
      const cols = await c.probe.describe(sql);
      if (cols.length !== 1) return;
      const nulls = BigInt((await c.probe.scalar(`SELECT count(*) FILTER (WHERE __qv_v IS NULL)::VARCHAR FROM (\n${sql}\n) AS __qv_s(__qv_v)`)) ?? '0');
      if (nulls > 0n) c.find({ code: 'not-in-null', category: 'suspicious', step, title: 'NOT IN met a NULL, so it can never be true', detail: `The subquery inside NOT IN returns ${plural(nulls, 'NULL value')}. In SQL, x NOT IN (…, NULL) is never true, so rows are silently excluded and the result is often empty.`, suggestion: 'Add WHERE column IS NOT NULL inside the subquery, or use NOT EXISTS.' });
    });
  }
}

const MAX_CASTS = 12;

interface Cast {
  readonly node: Node;
  readonly place: 'SELECT' | 'WHERE';
}

/** TRY_CAST nodes of an expression; `conditional` when only some rows evaluate it (CASE, COALESCE, IF). */
function castsIn(v: unknown, conditional: boolean, out: { node: Node; conditional: boolean }[]): void {
  if (Array.isArray(v)) return v.forEach((x) => castsIn(x, conditional, out));
  const n = asNode(v as Node);
  if (!n || n.class === 'SUBQUERY') return;
  if (n.class === 'CAST' && n.try_cast === true) out.push({ node: n, conditional });
  const lazy = n.class === 'CASE' || n.type === 'OPERATOR_COALESCE' || ['if', 'iif', 'coalesce', 'ifnull'].includes(str(n.function_name).toLowerCase());
  for (const x of Object.values(n)) castsIn(x, conditional || lazy, out);
}

/**
 * TRY_CAST values that could not be converted and silently became NULL, measured on the rows that
 * reach the expression: after WHERE for the SELECT list, before it for WHERE itself. Anything not
 * measured that way is listed as not checked.
 */
export async function checkCasts(c: Collector, node: Node, from: Node, where: Node | null, sources: readonly Source[], ctes: readonly CteEntry[], aggregates: ReadonlySet<string>, scope: string, step: string | null): Promise<void> {
  const found: Cast[] = [];
  const seen = new Set<string>();
  const skip = (what: string) => c.skip(`TRY_CAST ${what} in ${scope}`);
  const others: { node: Node; conditional: boolean }[] = [];
  for (const part of [node.having, node.qualify, node.group_expressions, node.modifiers]) castsIn(part, false, others);
  for (const j of joins(from)) castsIn(j.condition, false, others);
  if (others.length) skip('outside the SELECT list and WHERE');
  for (const [place, part] of [['WHERE', node.where_clause], ['SELECT', node.select_list]] as const) {
    const list: { node: Node; conditional: boolean }[] = [];
    castsIn(part, false, list);
    for (const { node: cast, conditional } of list) {
      const child = asNode(cast.child);
      if (!child) continue;
      let aggregated = false;
      walkExpr(child, (n) => {
        if (n.class === 'FUNCTION' && aggregates.has(str(n.function_name).toLowerCase())) aggregated = true;
        if (n.class === 'WINDOW') aggregated = true;
      });
      if (conditional) skip('inside CASE, COALESCE or IF');
      else if (aggregated) skip('of an aggregate or window result');
      else if (!columnRefs(child).length) continue;
      else if (!sourcesIn(child, sources)) skip('of a value the checks cannot resolve');
      else {
        const key = `${place}${shapeOf(cast)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ node: cast, place });
      }
    }
  }
  if (found.length > MAX_CASTS) skip(`beyond the first ${MAX_CASTS}`);
  for (const { node: cast, place } of found.slice(0, MAX_CASTS)) {
    await c.attempt('values TRY_CAST could not convert', async () => {
      const child = asNode(cast.child) as Node;
      const t = await c.probe.template('SELECT __qv_v AS v, __qv_t AS t FROM __qv_f');
      const rows = fill(t, { __qv_f: from }, { __qv_v: child, __qv_t: cast });
      rows.where_clause = place === 'SELECT' && where ? clone(where) : null;
      const sql = await c.probe.sql(rows, ctes);
      const failed = `SELECT v FROM (\n${sql}\n) AS __qv_c WHERE v IS NOT NULL AND t IS NULL`;
      const count = await c.probe.countSql(failed);
      c.covered(`values TRY_CAST turned into NULL (${place === 'SELECT' ? 'in the SELECT list, after WHERE' : 'in WHERE'})`);
      if (!count) return;
      const text = await c.probe.text(cast, 60);
      const evidence = await c.table(async () => `SELECT ${cut('f.v')}, CAST(count(*) AS VARCHAR) FROM (\n${failed}\n) AS f GROUP BY f.v ORDER BY count(*) DESC, 1`, ['Value', 'Rows'], `Values ${text} did not convert`);
      c.find({ code: 'cast-became-null', category: 'suspicious', step, title: `${text} turned ${plural(count, 'value')} into NULL`, detail: `In the ${place === 'SELECT' ? 'rows the query keeps' : 'WHERE clause'}, these values are not valid for the target type, so they are quietly left out of sums, averages and comparisons.`, suggestion: 'Clean the source values, or handle the NULLs explicitly.', ...(evidence ? { evidence } : {}) });
    });
  }
}
