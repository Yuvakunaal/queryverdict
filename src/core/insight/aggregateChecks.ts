// Grouping checks: rows into groups, HAVING, groups that differ only by case or spaces, and
// aggregates inflated by a join. Inflation is measured exactly: the same aggregate is recomputed
// counting every source row (identified by DuckDB's rowid, or a row number for a CTE or derived
// table) once per group. Both figures are taken from the joined rows that reach the grouping, so
// they are the query's own totals only when nothing later changes them; the wording says so.
import { num, plural, type Collector } from './collector';
import { cut, joins, type CteEntry } from './probe';
import { replace } from './filterChecks';
import { isTextType, sourcesIn, type Source } from './sources';
import { asArray, asNode, clone, fill, modifier, shapeOf, str, walkExpr, type Node } from './tree';
import type { Table } from './types';

const INFLATABLE = new Set(['sum', 'count', 'avg', 'mean']);
const MAX_AGGREGATES = 8;

export function aggregateCalls(exprs: readonly Node[], aggregates: ReadonlySet<string>): Node[] {
  const out: Node[] = [];
  for (const e of exprs) {
    walkExpr(e, (n) => {
      if (n.class === 'FUNCTION' && aggregates.has(str(n.function_name).toLowerCase())) {
        out.push(n);
        return false;
      }
      return true;
    });
  }
  return out;
}

export const hasGrouping = (node: Node, aggregates: ReadonlySet<string>) =>
  asArray(node.group_expressions).length > 0 || node.aggregate_handling === 'FORCE_AGGREGATES' || aggregateCalls([...asArray(node.select_list), node.having].filter(Boolean) as Node[], aggregates).length > 0;

/** The grouping expressions, with positions and select aliases resolved to the expression. */
export function groupExpressions(node: Node, sources: readonly Source[], aggregates: ReadonlySet<string>): Node[] {
  const select = asArray(node.select_list) as Node[];
  if (node.aggregate_handling === 'FORCE_AGGREGATES') return select.filter((e) => aggregateCalls([e], aggregates).length === 0 && e.class !== 'STAR');
  return (asArray(node.group_expressions) as Node[]).flatMap((g) => {
    if (g.class === 'CONSTANT') {
      const i = Number(String(asNode(g.value)?.value ?? ''));
      const hit = select[i - 1];
      return hit ? [hit] : [];
    }
    if (g.class === 'COLUMN_REF' && !sourcesIn(g, sources)) {
      const name = str(asArray(g.column_names).at(-1)).toLowerCase();
      const hit = select.find((e) => str(e.alias).toLowerCase() === name);
      return hit ? [hit] : [g];
    }
    return [g];
  });
}

const named = (exprs: readonly Node[], prefix: string) =>
  exprs.map((e, i) => {
    const n = clone(e);
    n.alias = `${prefix}${i + 1}`;
    return n;
  });

export async function checkGroups(c: Collector, from: Node, where: Node | null, groups: readonly Node[], ctes: readonly CteEntry[], step: string): Promise<void> {
  const { probe } = c;
  for (const [i, g] of groups.entries()) {
    if (g.class !== 'COLUMN_REF' || i >= 6) continue;
    await c.attempt('groups that differ only by case or spaces', async () => {
      const t = await probe.template('SELECT __qv_g AS g FROM __qv_f');
      const n = fill(t, { __qv_f: from }, { __qv_g: g });
      n.where_clause = where ? clone(where) : null;
      const sql = await probe.sql(n, ctes);
      if (!isTextType((await probe.describe(sql))[0]?.type ?? '')) return;
      const variants = `SELECT lower(trim(v.g)) AS k, count(DISTINCT v.g) AS n, string_agg(DISTINCT '"' || v.g || '"', ', ') AS ex, count(*) AS r FROM (\n${sql}\n) AS v WHERE v.g IS NOT NULL GROUP BY 1 HAVING count(DISTINCT v.g) > 1`;
      const count = await probe.countSql(variants);
      c.covered('groups whose text values differ only by case or spaces');
      if (!count) return;
      const name = await probe.text(g, 60);
      const evidence = await c.table(async () => `SELECT ${cut('x.ex')}, CAST(x.n AS VARCHAR), CAST(x.r AS VARCHAR) FROM (\n${variants}\n) AS x ORDER BY x.r DESC, x.k`, ['Spellings', 'Groups', 'Rows'], `Values of ${name} that are the same apart from case or spaces`);
      c.find({ code: 'group-variants', category: 'suspicious', step, title: `Groups of ${name} differ only by case or spaces`, detail: `${plural(count, 'value is', 'values are')} spelled in more than one way, so each spelling gets its own group and every group shows only part of the total.`, suggestion: `Group by lower(trim(${name})), or clean the column once.`, ...(evidence ? { evidence } : {}) });
    });
  }
}

/** AVG(column) and COUNT(column) silently leave NULLs out; says how many. */
export async function checkSkippedNulls(c: Collector, node: Node, from: Node, where: Node | null, aggregates: ReadonlySet<string>, ctes: readonly CteEntry[], step: string): Promise<void> {
  const calls = aggregateCalls([...asArray(node.select_list), node.having].filter(Boolean) as Node[], aggregates);
  const seen = new Set<string>();
  for (const call of calls.slice(0, MAX_AGGREGATES)) {
    const fn = str(call.function_name).toLowerCase();
    const args = asArray(call.children) as Node[];
    const arg = args[0];
    if (!['avg', 'mean', 'count'].includes(fn) || args.length !== 1 || !arg || arg.class !== 'COLUMN_REF' || asNode(call.filter) || seen.has(shapeOf(call))) continue;
    seen.add(shapeOf(call));
    await c.attempt('NULLs skipped by AVG and COUNT', async () => {
      const t = await c.probe.template('SELECT __qv_v AS v FROM __qv_f');
      const rows = fill(t, { __qv_f: from }, { __qv_v: arg });
      rows.where_clause = where ? clone(where) : null;
      const sql = await c.probe.sql(rows, ctes);
      const [total, nulls] = (await c.probe.query(`SELECT CAST(count(*) AS VARCHAR), CAST(count(*) - count(v) AS VARCHAR) FROM (\n${sql}\n) AS __qv_n`, { columns: 2, maxRows: 1, exactRows: 1 }))[0] as string[];
      c.covered('NULLs that AVG and COUNT(column) leave out');
      if (nulls === '0') return;
      const text = await c.probe.text(call, 80);
      c.find({
        code: 'aggregate-skips-nulls', category: 'observed', step,
        title: `${text} leaves out ${plural(BigInt(nulls!), 'NULL')} of ${num(total!)} rows`,
        detail: fn === 'count' ? 'COUNT(column) does not count NULLs; COUNT(*) counts rows.' : 'AVG ignores NULLs, so it averages fewer rows than the group holds. If a missing value should count as zero, that is a different number.',
        ...(fn === 'count' ? {} : { suggestion: 'Use AVG(COALESCE(column, 0)) if NULL means zero.' }),
      });
    });
  }
}

/** The clauses that run after grouping and can drop or change what these checks measured. */
export function laterClauses(node: Node): string[] {
  return [
    ...(asNode(node.having) ? ['HAVING'] : []),
    ...(asNode(node.qualify) ? ['QUALIFY'] : []),
    ...(modifier(node, 'DISTINCT_MODIFIER') ? ['DISTINCT'] : []),
    ...(modifier(node, 'LIMIT_MODIFIER') || modifier(node, 'LIMIT_PERCENT_MODIFIER') ? ['LIMIT'] : []),
  ];
}

const NOT_FINITE = /^[-+]?(inf|infinity|nan)$/i;

/**
 * Recomputes each SUM, COUNT and AVG counting every source row once per group. `later` names the
 * clauses of this SELECT that run after the measured rows.
 */
export async function checkInflation(c: Collector, node: Node, from: Node, where: Node | null, groups: readonly Node[], sources: readonly Source[], ctes: readonly CteEntry[], aggregates: ReadonlySet<string>, multiplied: ReadonlySet<string>, step: string, later: readonly string[] = []): Promise<void> {
  if (!joins(from).length) return;
  const { probe } = c;
  if (asArray(node.group_sets).length > 1) {
    c.skip('inflated aggregates with ROLLUP, CUBE or GROUPING SETS');
    return;
  }
  const calls = aggregateCalls([...asArray(node.select_list), node.having].filter(Boolean) as Node[], aggregates);
  const seen = new Set<string>();
  let checked = 0;
  for (const call of calls) {
    const fn = str(call.function_name).toLowerCase();
    const args = asArray(call.children) as Node[];
    const text = await probe.text(call, 80);
    const key = shapeOf(call);
    if (seen.has(key)) continue;
    seen.add(key);
    if (fn === 'count_star') {
      if (multiplied.size) c.find({ code: 'count-joined-rows', category: 'observed', step, title: 'COUNT(*) counts joined rows', detail: 'The joins of this query can repeat rows, and COUNT(*) counts every copy. Use COUNT(DISTINCT key) to count source rows.' });
      continue;
    }
    if (!INFLATABLE.has(fn)) continue;
    if (call.distinct === true) {
      c.covered(`${text} ignores repeated values (DISTINCT)`);
      continue;
    }
    const filter = asNode(call.filter);
    if (args.length !== 1 || asArray(asNode(call.order_bys)?.orders).length) {
      c.skip(`inflation of ${text}`);
      continue;
    }
    const arg = args[0] as Node;
    const read = new Set<Source>();
    let unresolved = false;
    for (const part of [arg, ...(filter ? [filter] : [])]) {
      const s = sourcesIn(part, sources);
      if (!s) unresolved = true;
      else for (const x of s) read.add(x);
    }
    if (unresolved || read.size !== 1) {
      c.skip(`inflation of ${text} (it ${read.size > 1 ? 'mixes columns of several tables' : 'reads no single table'})`);
      continue;
    }
    const source = [...read][0] as Source;
    if (!multiplied.has(source.alias.toLowerCase())) {
      c.covered(`${text} counts each ${source.name || source.alias} row once (no join repeats them)`);
      continue;
    }
    if (source.columns.some((x) => x.name.toLowerCase() === 'rowid')) {
      c.skip(`inflation of ${text} (${source.alias} has its own rowid column)`);
      continue;
    }
    if (++checked > MAX_AGGREGATES) {
      c.skip(`inflation of ${text} (only the first ${MAX_AGGREGATES} aggregates are recomputed)`);
      continue;
    }
    await c.attempt(`inflation of ${text}`, async () => {
      // The source row's identity: rowid for a table, else a row number added inside it.
      let tree = from;
      let ridColumn = 'rowid';
      if (source.kind !== 'table') {
        const t = await probe.template('SELECT *, row_number() OVER () AS __qv_rid FROM __qv_f');
        const inner = fill(t, { __qv_f: source.item });
        tree = replace(from, source.item, await probe.subquery(inner, source.alias));
        ridColumn = '__qv_rid';
      }
      const rid = clone(asArray((await probe.template('SELECT __qv_c')).select_list)[0] as Node);
      rid.column_names = [source.alias, ridColumn];
      let value: Node = arg;
      if (filter) {
        const t = await probe.template('SELECT CASE WHEN __qv_p THEN __qv_x ELSE NULL END');
        value = asArray(fill(t, {}, { __qv_p: filter, __qv_x: arg }).select_list)[0] as Node;
      }
      const t = await probe.template('SELECT __qv_g, __qv_r AS __qv_rid_, __qv_v AS __qv_v FROM __qv_f');
      const rows = fill(t, { __qv_f: tree }, { __qv_g: named(groups, '__qv_g'), __qv_r: rid, __qv_v: value });
      rows.where_clause = where ? clone(where) : null;
      const rowsSql = await probe.sql(rows, ctes);
      const g = groups.map((_, i) => `__qv_g${i + 1}`);
      const list = (prefix = '') => g.map((x) => `${prefix}${x}`).join(', ');
      const agg = fn === 'mean' ? 'avg' : fn;
      const head = g.length ? `${list()}, ` : '';
      const groupBy = g.length ? ` GROUP BY ${list()}` : '';
      const base = `WITH __qv_rows AS MATERIALIZED (\n${rowsSql}\n),\n__qv_naive AS (SELECT ${head}${agg}(__qv_v) AS n, count(*) AS nc FROM __qv_rows${groupBy}),\n__qv_dedup AS (SELECT ${head}${agg}(__qv_v) AS d, count(*) AS dc FROM (SELECT DISTINCT ${head}__qv_rid_, __qv_v FROM __qv_rows WHERE __qv_rid_ IS NOT NULL UNION ALL SELECT ${head}__qv_rid_, __qv_v FROM __qv_rows WHERE __qv_rid_ IS NULL) AS u${groupBy})`;
      const pairs = g.length ? `SELECT ${list('a.')}, a.n, b.d, a.nc, b.dc FROM __qv_naive AS a JOIN __qv_dedup AS b ON ${g.map((x) => `a.${x} IS NOT DISTINCT FROM b.${x}`).join(' AND ')}` : 'SELECT a.n, b.d, a.nc, b.dc FROM __qv_naive AS a, __qv_dedup AS b';
      // Integers and decimals are compared exactly. Floating-point results are compared within one
      // part in 10^12 (summing in another order can change the last digits); NULL, NaN and
      // infinities are compared exactly. A group whose rows have no copies cannot differ.
      const type = (await probe.describe(`${base} SELECT n FROM __qv_naive`))[0]?.type ?? '';
      const floating = /^(DOUBLE|FLOAT|REAL)/i.test(type);
      const differs = `p.nc > p.dc AND p.n IS DISTINCT FROM p.d${floating ? ' AND NOT coalesce(isfinite(p.n) AND isfinite(p.d) AND abs(p.n - p.d) <= 1e-12 * greatest(abs(p.n), abs(p.d)), false)' : ''}`;
      const summable = agg !== 'avg';
      const [totalGroups, hit, naive, dedup] = (
        await probe.query(
          `${base} SELECT CAST(count(*) AS VARCHAR), CAST(count(*) FILTER (WHERE ${differs}) AS VARCHAR), ${summable ? 'CAST(sum(p.n) AS VARCHAR), CAST(sum(p.d) AS VARCHAR)' : 'NULL, NULL'} FROM (${pairs}) AS p`,
          { columns: 4, maxRows: 1, exactRows: 1 },
        )
      )[0] as (string | null)[];
      c.covered(`${text} recomputed with each ${source.name || source.alias} row counted once${floating ? ' (floating point compared within 1 part in 10^12)' : ''}`);
      if (!hit || hit === '0') return;
      const what = source.name || source.alias;
      const columns = [...(await Promise.all(groups.map((x) => probe.text(x, 40)))), 'Joined rows', `Each ${what} row once`];
      // A total that is not a finite number (NaN, infinity, overflow) is not reported as a total.
      const totals = summable && naive !== null && dedup !== null && !NOT_FINITE.test(naive!) && !NOT_FINITE.test(dedup!);
      const select = [...g.map((x) => cut(`p.${x}`)), 'CAST(p.n AS VARCHAR)', 'CAST(p.d AS VARCHAR)'].join(', ');
      const rowsTable: Table | undefined = await c.table(async () => `${base} SELECT ${select} FROM (${pairs}) AS p WHERE ${differs} ORDER BY abs(coalesce(TRY_CAST(p.n AS DOUBLE), 0) - coalesce(TRY_CAST(p.d AS DOUBLE), 0)) DESC`, columns, totals ? `Every group added up, before later clauses: joined rows ${naive}, each ${what} row once ${dedup}` : 'Groups where the two differ, before later clauses');
      const ratio = totals ? Number(naive) / Number(dedup) : null;
      const times = ratio && Number.isFinite(ratio) && ratio > 1 ? (ratio < 1.095 ? ` (${((ratio - 1) * 100).toFixed(1)}% higher)` : ` (${ratio.toFixed(2)}× as much)`) : '';
      c.find({
        code: 'inflated-aggregate', category: 'suspicious', step,
        title: `${text} counts some ${what} rows more than once`,
        detail: `A join repeats ${what} rows before ${agg.toUpperCase()} runs. Measured on the joined rows that reach the grouping (after WHERE): ${num(hit)} of ${num(totalGroups ?? '0')} group(s) differ from counting each ${what} row once.${totals ? ` Added up over every group, the joined rows give ${naive}, each row once gives ${dedup}${times}.` : summable ? ' The totals are not finite numbers (NaN, infinity or overflow), so none is shown.' : ''}${later.length ? ` ${later.join(' and ')} ${later.length === 1 ? 'is' : 'are'} not applied to these figures, so the result can hold different groups and a different total.` : ''}`,
        suggestion: `Summarise ${what} before joining, or filter with EXISTS instead of joining when you only need to test for a match.`,
        ...(rowsTable ? { evidence: rowsTable } : {}),
      });
    });
  }
}
