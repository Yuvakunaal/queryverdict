// Query checks orchestration: reads the query's own parse tree block by block (CTEs first, then
// derived tables, joins, WHERE, grouping, HAVING, QUALIFY, DISTINCT, set operations and LIMIT) and
// measures every step with DuckDB. Anything that cannot be measured is listed as not checked.
import { quoteIdent, sqlText } from '../verdict/probes';
import { checkGroups, checkInflation, checkSkippedNulls, groupExpressions, hasGrouping, laterClauses } from './aggregateChecks';
import { Collector, num, plural } from './collector';
import { checkCasts, checkNullTraps, checkWhere } from './filterChecks';
import { checkJoin, type JoinOutcome } from './joinChecks';
import { joins, leaves, leafAlias, type CteEntry } from './probe';
import { resolveRef, sourcesOf, type Source } from './sources';
import { asArray, asNode, clone, cteEntries, functionNames, modifier, str, walk, type Node } from './tree';

const MAX_DEPTH = 8;
const ALLOWED_TABLE_FUNCTIONS = new Set(['range', 'generate_series', 'unnest']);

export class NotCheckable extends Error {}

interface Reads {
  /** Relations that are not a CTE where they are named, so they must be tables. */
  readonly tables: Map<string, { schema: string; name: string }>;
  readonly tableFunctions: Set<string>;
  sampled: boolean;
  /** A CTE name defined again inside its own scope: probes cannot keep the two apart. */
  shadowed: string | null;
}

/**
 * Every relation the query reads, resolved lexically as DuckDB does: a CTE name is visible only
 * inside the query that defines it, after its own definition (and inside itself when recursive).
 */
export function relationsRead(node: Node): Reads {
  const reads: Reads = { tables: new Map(), tableFunctions: new Set(), sampled: false, shadowed: null };
  const visit = (v: unknown, visible: ReadonlySet<string>): void => {
    if (Array.isArray(v)) return v.forEach((x) => visit(x, visible));
    const n = asNode(v as Node);
    if (!n) return;
    if (n.sample !== null && n.sample !== undefined) reads.sampled = true;
    if (n.type === 'TABLE_FUNCTION') reads.tableFunctions.add(str(asNode(n.function)?.function_name).toLowerCase());
    if (n.type === 'BASE_TABLE') {
      const schema = str(n.schema_name);
      const name = str(n.table_name);
      if (schema || !visible.has(name.toLowerCase())) reads.tables.set(`${schema}.${name}`.toLowerCase(), { schema, name });
    }
    let inner = visible;
    if (n.type === 'RECURSIVE_CTE_NODE' && n.cte_name) inner = new Set([...inner, str(n.cte_name).toLowerCase()]);
    for (const cte of cteEntries(n)) {
      const key = cte.key.toLowerCase();
      if (inner.has(key)) reads.shadowed = cte.key;
      visit(cte.value, inner);
      inner = new Set([...inner, key]);
    }
    for (const [k, x] of Object.entries(n)) if (k !== 'cte_map') visit(x, inner);
  };
  visit(node, new Set());
  return reads;
}

/** Refuses queries whose re-execution could differ from the user's run, or that read non-tables. */
export async function preflight(c: Collector, node: Node): Promise<ReadonlySet<string>> {
  const { probe } = c;
  const { tables, tableFunctions, sampled, shadowed } = relationsRead(node);
  if (sampled) throw new NotCheckable('the query uses a random sample, so running its parts again would read different rows');
  if (shadowed) throw new NotCheckable(`the query defines the CTE name ${shadowed} again inside its own scope`);
  const bad = [...tableFunctions].find((f) => !ALLOWED_TABLE_FUNCTIONS.has(f));
  if (bad) throw new NotCheckable(`the table function ${bad}() is not checked`);
  const called = [...functionNames(node)];
  const aggregates = new Set<string>(['count_star']);
  if (called.length) {
    const rows = await probe.query(
      `SELECT lower(function_name), CAST(bool_or(coalesce(stability = 'VOLATILE', false) OR coalesce(has_side_effects, false)) AS VARCHAR), CAST(bool_or(NOT internal AND function_type IN ('macro', 'table_macro')) AS VARCHAR), CAST(bool_or(function_type = 'aggregate') AS VARCHAR) FROM duckdb_functions() WHERE lower(function_name) IN (${called.map(sqlText).join(', ')}) GROUP BY 1`,
      { columns: 4, maxRows: 5_000 },
    );
    for (const [name, volatile, macro, aggregate] of rows) {
      if (volatile === 'true') throw new NotCheckable(`${name}() returns a different value each time, so the checks cannot repeat the query`);
      if (macro === 'true') throw new NotCheckable(`${name}() is a macro, which may hide volatile functions`);
      if (aggregate === 'true' && name) aggregates.add(name);
    }
  }
  for (const t of tables.values()) {
    // Positive identification: exactly a table (never a view, which could be volatile) of the
    // active folder or temporary, or of the named schema.
    const where = t.schema ? `lower(schema_name) = lower(${sqlText(t.schema)}) AND database_name = current_database()` : "(temporary OR (database_name = current_database() AND schema_name = current_schema()))";
    const found = await probe.query(
      `SELECT CAST((SELECT count(*) FROM duckdb_tables() WHERE lower(table_name) = lower(${sqlText(t.name)}) AND ${where}) AS VARCHAR), CAST((SELECT count(*) FROM duckdb_views() WHERE lower(view_name) = lower(${sqlText(t.name)}) AND NOT internal AND ${where}) AS VARCHAR)`,
      { columns: 2, maxRows: 1, exactRows: 1 },
    );
    if (found[0]?.[0] === '0' || found[0]?.[1] !== '0') throw new NotCheckable(`${t.name} is not a table in the active folder (views and files are not checked)`);
    const rows = await probe.countSql(`SELECT 1 FROM ${t.schema ? `${quoteIdent(t.schema)}.` : ''}${quoteIdent(t.name)}`);
    if (rows > c.limits.maxInputRows) throw new NotCheckable(`${t.name} has ${num(rows)} rows, more than the ${num(c.limits.maxInputRows)} the checks read`);
  }
  return aggregates;
}

interface ScopeResult {
  readonly rows: bigint | null;
  /** The step whose rows are this block's output, when it was measured. */
  readonly step: string | null;
}

const without = (node: Node, ...types: string[]): Node => {
  const n = clone(node);
  n.modifiers = asArray(n.modifiers).filter((m) => !types.includes(str(asNode(m)?.type)));
  return n;
};
const LIMITS = ['LIMIT_MODIFIER', 'LIMIT_PERCENT_MODIFIER'];
const emptyMap = () => {
  const m = Object.create(null) as Node;
  m.map = [];
  return m;
};

export async function analyseScope(c: Collector, node: Node, ctes: readonly CteEntry[], scope: string, aggregates: ReadonlySet<string>, depth = 0, outer: ReadonlyMap<string, string> = new Map()): Promise<ScopeResult> {
  const { probe } = c;
  if (depth > MAX_DEPTH) {
    c.skip(`${scope}: nested more than ${MAX_DEPTH} levels`);
    return { rows: null, step: null };
  }
  const visible: CteEntry[] = [...ctes];
  // Output step of each CTE visible here, by name.
  const outputs = new Map(outer);
  for (const cte of cteEntries(node)) {
    const inner = asNode(asNode(cte.value.query)?.node);
    const name = `WITH ${cte.key}`;
    let output: string | null = null;
    if (!inner || inner.type === 'RECURSIVE_CTE_NODE') c.skip(`inside the recursive ${name}`);
    else output = (await analyseScope(c, inner, visible, name, aggregates, depth + 1, outputs)).step;
    visible.push(cte);
    if (output) outputs.set(cte.key.toLowerCase(), output);
    else outputs.delete(cte.key.toLowerCase());
  }
  const bare = clone(node);
  bare.cte_map = emptyMap();

  if (bare.type === 'SET_OPERATION_NODE') {
    const op = `${str(bare.setop_type).replace('_BY_NAME', ' BY NAME')}${bare.setop_all === true ? ' ALL' : ''}`;
    const parts = asArray(bare.children).length ? asArray(bare.children) : [bare.left, bare.right];
    const counts: (bigint | null)[] = [];
    const feeding: (string | null)[] = [];
    for (const [i, part] of parts.entries()) {
      const p = asNode(part);
      if (!p) continue;
      const r = await analyseScope(c, p, visible, `${scope}: part ${i + 1} of ${op}`, aggregates, depth + 1, outputs);
      counts.push(r.rows);
      feeding.push(r.step);
    }
    const out = await c.attempt(`${op} in ${scope}`, () => probe.count(without(bare, ...LIMITS), visible));
    let union: string | null = null;
    if (out !== null && counts.every((x) => x !== null)) {
      const total = (counts as bigint[]).reduce((a, b) => a + b, 0n);
      const step = c.step({ scope, kind: 'union', label: op, detail: `${(counts as bigint[]).map(num).join(' + ')} input rows`, rowsIn: total.toString(), rowsOut: out.toString(), samples: [] });
      c.link(step, feeding);
      union = step;
      c.covered('rows in and out of set operations');
      if (str(bare.setop_type) === 'UNION' && bare.setop_all !== true && out < total) c.find({ code: 'union-removed', category: 'observed', step, title: `UNION removed ${plural(total - out, 'duplicate row')}`, detail: 'UNION removes repeated rows. If both parts should be added together, use UNION ALL.' });
    }
    return limitStep(c, bare, visible, scope, union);
  }
  if (bare.type !== 'SELECT_NODE') {
    c.skip(`${scope}: ${str(bare.type)} queries`);
    return { rows: null, step: null };
  }

  const from = asNode(bare.from_table) as Node;
  // The step that produces the rows of each item of this FROM tree.
  const produced = new Map<Node, string>();
  for (const leaf of leaves(from)) {
    const inner = leaf.type === 'SUBQUERY' ? asNode(asNode(leaf.subquery)?.node) : null;
    if (!inner) continue;
    const r = await analyseScope(c, inner, visible, `Derived table ${leafAlias(leaf) || '(unnamed)'}`, aggregates, depth + 1, outputs);
    if (r.step) produced.set(leaf, r.step);
  }
  if (hasExpressionSubquery(bare)) c.skip(`rows inside subqueries used in expressions of ${scope}`);

  if (from.type === 'EMPTY') {
    await checkNullTraps(c, bare, visible, scope, null);
    return limitStep(c, bare, visible, scope, null);
  }

  const sources = await c.attempt(`the tables read by ${scope}`, () => sourcesOf(probe, from, visible));
  // For example a LATERAL subquery, which cannot be read on its own: still count the result.
  if (!sources) return limitStep(c, bare, visible, scope, null);
  // WHERE may name a select alias (DuckDB allows it); the probes spell the expression out.
  const declared = asNode(bare.where_clause);
  const where = declared ? resolveAliases(declared, bare, sources) : null;
  bare.where_clause = where;
  let lastStep: string | null = null;
  for (const s of sources as Source[]) {
    if (s.kind === 'subquery') continue;
    lastStep = await c.attempt(`rows of ${s.alias}`, async () => {
      const sql = async () => probe.sql(await probe.selectAll(s.item), visible);
      const rows = await probe.countSql(await sql());
      const sample = await c.sample('rows', `First rows of ${s.alias}`, sql, rows);
      return c.step({ scope, kind: 'source', label: `${s.kind === 'cte' ? 'READ' : 'SCAN'} ${s.name || s.alias}${s.name && s.alias !== s.name ? ` ${s.alias}` : ''}`, detail: `${s.columns.length} columns`, rowsIn: null, rowsOut: rows.toString(), samples: sample ? [sample] : [] });
    });
    if (!lastStep) continue;
    produced.set(s.item, lastStep);
    c.link(lastStep, s.kind === 'cte' ? [outputs.get(s.name.toLowerCase())] : []);
  }

  const outcomes = new Map<Node, JoinOutcome | null>();
  for (const join of joins(from)) {
    const below = new Set<string>();
    for (const child of [asNode(join.left), asNode(join.right)]) for (const x of (child && outcomes.get(child))?.multiplied ?? []) below.add(x);
    const o = await checkJoin(c, join, visible, scope, below);
    outcomes.set(join, o);
    if (!o) {
      c.skip(`the rest of ${scope}, which depends on that join`);
      return { rows: null, step: null };
    }
    lastStep = o.step;
    if (o.step) {
      produced.set(join, o.step);
      c.link(o.step, [join.left, join.right].map((x) => produced.get(asNode(x) as Node)));
    }
  }
  const multiplied: ReadonlySet<string> = outcomes.get(from)?.multiplied ?? new Set<string>();

  /** The latest step that carries this block's rows. */
  let chain: string | null = produced.get(from) ?? null;
  const then = (step: string) => {
    c.link(step, [chain]);
    chain = step;
  };
  let current = await c.attempt(`rows read by ${scope}`, async () => probe.count(await probe.selectFrom(from), visible));
  if (where) {
    const w = await checkWhere(c, from, where, sources, visible, scope);
    if (w) {
      if (w.step) then(w.step);
      lastStep = w.step;
      current = w.rowsOut;
    } else current = null;
  }
  await checkNullTraps(c, bare, visible, scope, lastStep);
  await checkCasts(c, bare, from, where, sources, visible, aggregates, scope, lastStep);

  const grouping = hasGrouping(bare, aggregates);
  const hasQualify = !!asNode(bare.qualify);
  const plain = without(bare, ...LIMITS, 'DISTINCT_MODIFIER', 'ORDER_MODIFIER');
  if (grouping) {
    const groups = groupExpressions(bare, sources, aggregates);
    const base = clone(plain);
    base.having = null;
    base.qualify = null;
    const out = await c.attempt(`grouping in ${scope}`, () => probe.count(base, visible));
    if (out !== null && current !== null) {
      const sample = await c.sample('groups', 'Groups', () => probe.sql(base, visible), out);
      const label = groups.length ? 'GROUP BY' : 'AGGREGATE';
      const detail = groups.length
        ? ((await c.attempt('group expressions', async () => {
            const texts: string[] = [];
            for (const g of groups) texts.push(await probe.text(g, 60));
            return texts.join(', ');
          })) ?? '')
        : 'all rows into one';
      lastStep = c.step({ scope, kind: 'group', label, detail, rowsIn: current.toString(), rowsOut: out.toString(), samples: sample ? [sample] : [] });
      then(lastStep);
      c.covered('rows in and groups out of every grouping');
      await checkGroups(c, from, where, groups, visible, lastStep);
      await checkInflation(c, bare, from, where, groups, sources, visible, aggregates, multiplied, lastStep, laterClauses(bare));
      await checkSkippedNulls(c, bare, from, where, aggregates, visible, lastStep);
      current = out;
    }
    if (asNode(bare.having)) {
      const withHaving = clone(plain);
      withHaving.qualify = null;
      const kept = await c.attempt(`HAVING in ${scope}`, () => probe.count(withHaving, visible));
      if (kept !== null && current !== null) {
        const sample = await c.sample('kept', 'Groups kept', () => probe.sql(withHaving, visible), kept);
        lastStep = c.step({ scope, kind: 'having', label: 'HAVING', detail: (await c.attempt('HAVING', () => probe.text(asNode(bare.having) as Node))) ?? '', rowsIn: current.toString(), rowsOut: kept.toString(), samples: sample ? [sample] : [] });
        then(lastStep);
        current = kept;
      }
    }
  }
  if (hasQualify) {
    const kept = await c.attempt(`QUALIFY in ${scope}`, () => probe.count(plain, visible));
    if (kept !== null && current !== null) {
      lastStep = c.step({ scope, kind: 'qualify', label: 'QUALIFY', detail: (await c.attempt('QUALIFY', () => probe.text(asNode(bare.qualify) as Node))) ?? '', rowsIn: current.toString(), rowsOut: kept.toString(), samples: [] });
      then(lastStep);
      current = kept;
    }
  }
  const distinct = modifier(bare, 'DISTINCT_MODIFIER');
  if (distinct) {
    const before = await c.attempt(`rows before DISTINCT in ${scope}`, () => probe.count(without(bare, 'DISTINCT_MODIFIER', 'ORDER_MODIFIER', ...LIMITS), visible));
    const after = await c.attempt(`rows after DISTINCT in ${scope}`, () => probe.count(without(bare, 'ORDER_MODIFIER', ...LIMITS), visible));
    if (before !== null && after !== null) {
      lastStep = c.step({ scope, kind: 'distinct', label: asArray(distinct.distinct_on_targets).length ? 'DISTINCT ON' : 'DISTINCT', detail: '', rowsIn: before.toString(), rowsOut: after.toString(), samples: [] });
      then(lastStep);
      c.covered('rows DISTINCT removed');
      if (after < before) {
        // Blame the join only on evidence: rows DISTINCT removes that are copies of one source row.
        const hides = !grouping && !asArray(distinct.distinct_on_targets).length && !!(await c.attempt(`whether DISTINCT removes copies made by a join in ${scope}`, () => removesCopies(c, bare, sources, visible, multiplied)));
        c.find({ code: hides ? 'distinct-hides-repeats' : 'distinct-removed', category: hides ? 'suspicious' : 'observed', step: lastStep, title: `DISTINCT removed ${plural(before - after, 'repeated row')}`, detail: hides ? 'Some of the removed rows are copies of the same source row made by a join, so DISTINCT is hiding that fan-out instead of avoiding it. A sum or count built on the same join would be inflated.' : 'DISTINCT removed repeated rows from the output.', ...(hides ? { suggestion: 'Filter with EXISTS or IN instead of joining when you only need to test for a match.' } : {}) });
      }
    }
  }
  return limitStep(c, bare, visible, scope, chain);
}

/** Replaces references to select aliases (that name no source column) with their expression. */
export function resolveAliases(expr: Node, node: Node, sources: readonly Source[]): Node {
  const aliases = new Map<string, Node>();
  for (const e of asArray(node.select_list)) {
    const n = asNode(e);
    if (n && n.alias) aliases.set(str(n.alias).toLowerCase(), n);
  }
  if (!aliases.size) return expr;
  const out = clone(expr);
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) return v.forEach(visit);
    const n = asNode(v as Node);
    if (!n || n.class === 'SUBQUERY') return;
    for (const [k, x] of Object.entries(n)) {
      const child = asNode(x);
      if (child?.class === 'COLUMN_REF') {
        const names = asArray(child.column_names);
        const hit = names.length === 1 ? aliases.get(str(names[0]).toLowerCase()) : undefined;
        if (hit && !resolveRef(names.map(str), sources)) {
          const copy = clone(hit);
          copy.alias = '';
          n[k] = copy;
          continue;
        }
      }
      if (Array.isArray(x)) {
        x.forEach((y, i) => {
          const c2 = asNode(y);
          const names = c2?.class === 'COLUMN_REF' ? asArray(c2.column_names) : [];
          const hit = names.length === 1 ? aliases.get(str(names[0]).toLowerCase()) : undefined;
          if (hit && !resolveRef(names.map(str), sources)) {
            const copy = clone(hit);
            copy.alias = '';
            x[i] = copy;
          } else visit(y);
        });
      } else visit(x);
    }
  };
  const holder = Object.create(null) as Node;
  holder.w = out;
  visit(holder);
  return holder.w as Node;
}

/** A subquery anywhere inside this block's expressions, including join conditions (not derived tables). */
function hasExpressionSubquery(node: Node): boolean {
  let found = false;
  const look = (v: unknown) => walk(v as Node, (n) => {
    if (n.class === 'SUBQUERY') found = true;
    return !found;
  });
  for (const part of [node.select_list, node.where_clause, node.having, node.qualify, node.group_expressions, node.modifiers]) look(part);
  for (const j of joins(asNode(node.from_table) ?? node)) look(j.condition);
  return found;
}

/** Whether DISTINCT removes rows that are copies of one source row a join repeated. */
async function removesCopies(c: Collector, node: Node, sources: readonly Source[], ctes: readonly CteEntry[], multiplied: ReadonlySet<string>): Promise<boolean> {
  const rows = without(node, 'DISTINCT_MODIFIER', 'ORDER_MODIFIER', ...LIMITS);
  for (const s of sources) {
    if (s.kind !== 'table' || !multiplied.has(s.alias.toLowerCase()) || s.columns.some((x) => x.name.toLowerCase() === 'rowid')) continue;
    const ref = clone(asArray((await c.probe.template('SELECT __qv_c')).select_list)[0] as Node);
    ref.column_names = [s.alias, 'rowid'];
    ref.alias = '__qv_copy_of';
    const variant = clone(rows);
    variant.select_list = [...asArray(variant.select_list), ref];
    const sql = await c.probe.sql(variant, ctes);
    const [all, distinct] = (await c.probe.query(`WITH __qv_r AS MATERIALIZED (SELECT * FROM (\n${sql}\n) AS __qv_i WHERE __qv_copy_of IS NOT NULL) SELECT CAST((SELECT count(*) FROM __qv_r) AS VARCHAR), CAST((SELECT count(*) FROM (SELECT DISTINCT * FROM __qv_r)) AS VARCHAR)`, { columns: 2, maxRows: 1, exactRows: 1 }))[0] as string[];
    if (BigInt(distinct!) < BigInt(all!)) return true;
  }
  return false;
}

/** The LIMIT step, when there is one; returns the block's final row count and output step. */
async function limitStep(c: Collector, node: Node, ctes: readonly CteEntry[], scope: string, chain: string | null): Promise<ScopeResult> {
  const { probe } = c;
  const limit = LIMITS.map((t) => modifier(node, t)).find((x) => !!x);
  const after = await c.attempt(`the rows ${scope} returns`, () => probe.count(node, ctes));
  if (!limit) return { rows: after, step: chain };
  const before = await c.attempt(`rows before LIMIT in ${scope}`, () => probe.count(without(node, ...LIMITS), ctes));
  if (before === null || after === null) return { rows: after, step: null };
  const ordered = !!modifier(node, 'ORDER_MODIFIER');
  const step = c.step({ scope, kind: 'limit', label: asNode(limit.offset) ? 'LIMIT / OFFSET' : 'LIMIT', detail: ordered ? 'after ORDER BY' : 'without ORDER BY', rowsIn: before.toString(), rowsOut: after.toString(), samples: [] });
  c.link(step, [chain]);
  c.covered('LIMIT without ORDER BY');
  if (!ordered && after < before) c.find({ code: 'limit-without-order', category: 'suspicious', step, title: 'LIMIT without ORDER BY returns arbitrary rows', detail: `The ${plural(after, 'row')} kept are not “the first” or “the top” of anything: nothing defines which of the ${num(before)} rows come out, and another run or engine may choose others.`, suggestion: 'Add ORDER BY with a tie-breaker.' });
  return { rows: after, step };
}

/** The whole query's result step, duplicate column names and where an empty result emptied. */
export async function finish(c: Collector, sql: () => Promise<string>, rows: bigint | null, from: string | null = null): Promise<void> {
  if (rows === null) return;
  const sample = await c.sample('result', 'Result', sql, rows);
  const step = c.step({ scope: 'Result', kind: 'result', label: 'RESULT', detail: 'what the query returns', rowsIn: null, rowsOut: rows.toString(), samples: sample ? [sample] : [] });
  c.link(step, [from]);
  await c.attempt('duplicate column names', async () => {
    const cols = await c.probe.describe(await sql());
    const count = new Map<string, number>();
    for (const x of cols) count.set(x.name.toLowerCase(), (count.get(x.name.toLowerCase()) ?? 0) + 1);
    const dup = [...count].filter(([, n]) => n > 1).map(([k]) => k);
    c.covered('result columns that share a name');
    if (dup.length) c.find({ code: 'duplicate-columns', category: 'observed', step, title: `The result has columns with the same name: ${dup.join(', ')}`, detail: 'Joined tables share these names, which confuses exports and later queries. Select the columns you need and give them aliases.' });
  });
  if (rows === 0n) {
    // Only steps of the main query itself: a step in a CTE or derived table may not feed the result.
    const emptied = c.steps.find((s) => (s.scope === 'Main query' || s.scope.startsWith('Main query: ')) && s.rowsOut === '0' && s.rowsIn !== null && s.rowsIn !== '0');
    if (emptied) c.find({ code: 'empty-result', category: 'observed', step: emptied.id, title: `The result is empty: ${emptied.label} in the main query removed every row`, detail: `${num(emptied.rowsIn as string)} rows entered that step and none left it.` });
    else c.find({ code: 'empty-result', category: 'observed', step, title: 'The result is empty', detail: 'No measured step of the main query removed its last rows: an input it reads may already be empty. Open the row flow to see each step.' });
    c.covered('where an empty result lost its last rows');
  }
}
