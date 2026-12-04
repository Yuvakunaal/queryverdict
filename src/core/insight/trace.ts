// "Where did this row come from?" (P-140): the source rows behind one result row. The query's own
// FROM and WHERE are re-read; a grouped row is traced through its group keys, any other row through
// the values it shows, compared exactly as DuckDB prints them. Tracing refuses wherever it could
// attribute the row wrongly (LIMIT, DISTINCT or window functions without a unique row; set
// operations) and says when several result rows cannot be told apart. Joins are bounded before
// anything is replayed. Source rows are identified by rowid (tables) or a row number (CTEs and
// derived tables), and rows that appear more than once are marked.
import { refuseOpenTransaction } from '../datasets/transaction';
import type { EngineSession } from '../engine/session';
import { sqlString } from '../engine/lockdown';
import type { Lease, OperationHandle } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { checkFolderAccess } from '../query/folderGuard';
import { RefusedError } from '../util/errors';
import { parserQualified } from '../verdict/parser-adapter';
import { aggregateCalls, groupExpressions, hasGrouping } from './aggregateChecks';
import { NotCheckable, preflight, resolveAliases } from './analyse';
import { Collector, num, type Limits } from './collector';
import { replace } from './filterChecks';
import { boundJoins } from './guard';
import { and } from './joinChecks';
import { cut, leaves, Probe, SAMPLE_COLUMNS, type CteEntry, type Querier } from './probe';
import { checksBounds } from './service';
import { sourcesOf, type Source } from './sources';
import { asArray, asNode, clone, cteEntries, fill, modifier, parseSelect, str, walk, type Node } from './tree';

export const TRACE_ROWS = 200;
const ID = '__qv_rid';

/** The clicked result row: one entry per column; null is SQL NULL; undefined is not comparable (cut text). */
export type RowValues = readonly (string | null | undefined)[];

export interface TraceColumn {
  readonly source: string;
  readonly name: string;
}

export interface Trace {
  readonly columns: readonly TraceColumn[];
  readonly rows: readonly {
    readonly values: readonly (string | null)[];
    /** Sources whose row appears more than once among these rows: alias → times. */
    readonly repeated: Readonly<Record<string, number>>;
  }[];
  readonly total: string;
  readonly grouped: boolean;
  /** Several result rows (or groups) show these values: the rows listed are candidates. */
  readonly ambiguous: boolean;
  readonly notes: readonly string[];
}

export class CannotTrace extends Error {}

const emptyMap = () => {
  const m = Object.create(null) as Node;
  m.map = [];
  return m;
};

/** Exact comparison with the engine's own text; no tolerance. */
const matchText = (col: string, v: string | null) => (v === null ? `${col} IS NULL` : `CAST(${col} AS VARCHAR) = ${sqlString(v)}`);

const has = (v: unknown, test: (n: Node) => boolean) => {
  let found = false;
  walk(v as Node, (n) => {
    if (test(n)) found = true;
    return !found && n.class !== 'SUBQUERY';
  });
  return found;
};

interface Identity {
  readonly alias: string;
  readonly column: string;
}

/** Column references to each source's row identity, named __qv_id0, __qv_id1, … */
async function identityRefs(probe: Probe, ids: readonly Identity[]): Promise<Node[]> {
  const template = asArray((await probe.template('SELECT __qv_c')).select_list)[0] as Node;
  return ids.map((id, i) => {
    const ref = clone(template);
    ref.column_names = [id.alias, id.column];
    ref.alias = `__qv_id${i}`;
    return ref;
  });
}

export async function traceRow(querier: Querier, sql: string, values: RowValues, engineVersion: string | null | undefined, limits: Limits): Promise<Trace> {
  const unqualified = parserQualified(engineVersion);
  if (unqualified) throw new CannotTrace(`Row tracing is unavailable: ${unqualified}.`);
  const probe = new Probe(querier);
  const collector = new Collector(probe, limits);
  const node = await parseSelect(probe.scalar, sql);
  let aggregates: ReadonlySet<string>;
  try {
    aggregates = await preflight(collector, node);
  } catch (e) {
    if (e instanceof NotCheckable) throw new CannotTrace(`This row cannot be traced: ${e.message}.`);
    throw e;
  }
  if (node.type !== 'SELECT_NODE') throw new CannotTrace('Rows of UNION, INTERSECT and EXCEPT results cannot be traced back to one source.');
  const from0 = asNode(node.from_table) as Node;
  if (from0.type === 'EMPTY') throw new CannotTrace('This query reads no table.');
  if (asArray(node.group_sets).length > 1) throw new CannotTrace('Rows of ROLLUP, CUBE or GROUPING SETS results are not traced.');
  if (asNode(node.qualify) || has([node.select_list, node.modifiers], (n) => n.class === 'WINDOW')) throw new CannotTrace('Rows of queries with window functions or QUALIFY are not traced: their values depend on other rows.');
  const grouped = hasGrouping(node, aggregates);
  const limited = !!(modifier(node, 'LIMIT_MODIFIER') ?? modifier(node, 'LIMIT_PERCENT_MODIFIER'));
  if (!grouped && limited) throw new CannotTrace('Rows of a query with LIMIT or OFFSET are not traced: rows that were cut off can show the same values. Trace the query without LIMIT.');
  if (!grouped && modifier(node, 'DISTINCT_MODIFIER')) throw new CannotTrace('Rows of a DISTINCT query are not traced: one result row can stand for several rows that DISTINCT merged or discarded.');

  // Nothing is replayed before every join is known to be of bounded size.
  const bound = await boundJoins(collector, node);
  if (bound.exceeded) throw new CannotTrace(`This row cannot be traced: ${bound.exceeded}.`);
  if (bound.unbounded.length) throw new CannotTrace(`This row cannot be traced: a join’s size could not be bounded first (${bound.unbounded[0]}).`);

  const ctes: CteEntry[] = cteEntries(node);
  const bare = clone(node);
  bare.cte_map = emptyMap();
  const from = asNode(bare.from_table) as Node;
  const sources: Source[] = await sourcesOf(probe, from, ctes);
  const declared = asNode(bare.where_clause);
  const where = declared ? resolveAliases(declared, bare, sources) : null;
  bare.where_clause = where;
  const notes: string[] = [];

  // Give every source row an identity: rowid for tables, else a row number added inside it.
  let tree = from;
  const ids: Identity[] = [];
  for (const [i, leaf] of leaves(from).entries()) {
    const s = sources[i] as Source;
    if (!s.alias) throw new CannotTrace('Give every subquery in FROM an alias to trace rows.');
    if (s.kind === 'table' && !s.columns.some((c) => c.name.toLowerCase() === 'rowid')) ids.push({ alias: s.alias, column: 'rowid' });
    else {
      const t = await probe.template(`SELECT *, row_number() OVER () AS ${ID}${i} FROM __qv_f`);
      tree = replace(tree, leaves(tree)[i] as Node, await probe.subquery(fill(t, { __qv_f: leaf }), s.alias));
      ids.push({ alias: s.alias, column: `${ID}${i}` });
    }
  }
  const stripped = (n: Node) => {
    const out = clone(n);
    out.modifiers = asArray(out.modifiers).filter((m) => !['LIMIT_MODIFIER', 'LIMIT_PERCENT_MODIFIER', 'ORDER_MODIFIER', 'DISTINCT_MODIFIER'].includes(str(asNode(m)?.type)));
    return out;
  };
  const uncomparable = values.some((v) => v === undefined);

  if (grouped) {
    const groups = groupExpressions(bare, sources, aggregates);
    const select = asArray(bare.select_list) as Node[];
    let filter: Node | null = null;
    let ambiguous = false;
    if (has(select, (n) => !!asNode(n.filter) && n.class === 'FUNCTION')) notes.push('Aggregates with FILTER use only some of the rows listed.');
    if (!groups.length) notes.push('The query aggregates every row into one, so every row read is behind it.');
    else {
      if (select.some((e) => e.class === 'STAR')) throw new CannotTrace('Name the result columns (instead of *) to trace grouped rows.');
      const keyColumn = select.map((e) => aggregateCalls([e], aggregates).length === 0);
      const useAll = !keyColumn.some(Boolean);
      const base = stripped(bare);
      base.select_list = [...select.map((e) => clone(e)), ...groups.map((g, i) => {
        const n = clone(g);
        n.alias = `__qv_g${i + 1}`;
        return n;
      })];
      const groupSql = await probe.sql(base, ctes);
      const names = select.map((_, i) => `c${i}`);
      const keys = groups.map((_, i) => `__qv_g${i + 1}`);
      const conditions = names.flatMap((n, i) => ((useAll || keyColumn[i]) && values[i] !== undefined ? [matchText(`m.${n}`, values[i] as string | null)] : []));
      if (!conditions.length) throw new CannotTrace('No value of this row can be compared (they are all cut off).');
      const pick = `SELECT ${keys.join(', ')} FROM (\n${groupSql}\n) AS m(${[...names, ...keys].join(', ')}) WHERE ${conditions.join(' AND ')}`;
      const found = await probe.countSql(pick);
      if (found === 0n) throw new CannotTrace(useAll ? 'No group matches these totals exactly (floating-point totals can differ between runs).' : 'No group of the query matches this row. Run the query again.');
      if (found > 1n) {
        if (limited) throw new CannotTrace(`${num(found)} groups show these values and LIMIT kept only some of them, so this row cannot be identified.`);
        ambiguous = true;
        notes.push(`${num(found)} groups show these values.`);
      }
      // EXISTS (SELECT 1 FROM (<matching groups>) m WHERE g1 IS NOT DISTINCT FROM m.g1 …)
      const item = await probe.subquery(await parseSelect(probe.scalar, pick), '__qv_m');
      const clauses: Node[] = [];
      for (const [i, g] of groups.entries()) {
        const one = fill(await probe.template('SELECT 1 WHERE __qv_a IS NOT DISTINCT FROM __qv_m.__qv_b'), {}, { __qv_a: g }).where_clause as Node;
        const ref = asNode(one.right) ?? (asArray(one.children)[1] as Node);
        ref.column_names = ['__qv_m', `__qv_g${i + 1}`];
        clauses.push(one);
      }
      const exists = await probe.template('SELECT 1 WHERE EXISTS (SELECT 1 FROM __qv_p AS __qv_m WHERE __qv_a IS NOT DISTINCT FROM __qv_m.__qv_b)');
      filter = asNode(exists.where_clause) as Node;
      const inner = asNode(asNode(filter.subquery)?.node) as Node;
      inner.from_table = item;
      inner.where_clause = clauses.length === 1 ? (clauses[0] as Node) : await and(collector, clauses);
    }
    const all = await probe.selectAll(tree);
    const filters = [where, filter].filter((x): x is Node => !!x);
    all.where_clause = filters.length === 0 ? null : filters.length === 1 ? (filters[0] as Node) : await and(collector, filters);
    all.select_list = [...asArray(all.select_list), ...(await identityRefs(probe, ids))];
    if (uncomparable) ambiguous = true;
    return present(probe, await probe.sql(all, ctes), ids, sources, true, ambiguous, notes);
  }

  // Not grouped: find the result rows showing exactly these values, then their source rows.
  const original = (await probe.describe(await probe.sql(bare, ctes))).length;
  const base = stripped(bare);
  base.from_table = tree;
  base.select_list = [...asArray(base.select_list), ...(await identityRefs(probe, ids))];
  const matchSql = await probe.sql(base, ctes);
  const types = await probe.describe(matchSql);
  const names = types.map((_, i) => `c${i}`);
  // A * in the query also expands to the row numbers added above; those are not result columns.
  const shown = types.slice(0, types.length - ids.length).flatMap((t, i) => (t.name.startsWith(ID) ? [] : [i]));
  if (shown.length !== original) throw new CannotTrace('The result columns of this query cannot be matched to its sources.');
  const conditions = shown.flatMap((column, k) => (values[k] === undefined ? [] : [matchText(`m.${names[column]}`, values[k] as string | null)]));
  if (!conditions.length) throw new CannotTrace('No value of this row can be compared (they are all cut off).');
  const idn = ids.map((_, i) => `__qv_id${i}`);
  const idColumns = ids.map((_, i) => names[types.length - ids.length + i] as string);
  const picked = `SELECT ${idColumns.map((c, i) => `${c} AS ${idn[i]}`).join(', ')} FROM (\n${matchSql}\n) AS m(${names.join(', ')}) WHERE ${conditions.join(' AND ')}`;
  const found = await probe.countSql(picked);
  if (found === 0n) throw new CannotTrace('No row of the query shows exactly these values. Run the query again.');
  const partial = uncomparable || values.length < shown.length;
  if (partial) notes.push('Some values of this row are cut or not shown, so they were not compared.');
  if (found > 1n) notes.push(`${num(found)} result rows show these values.`);
  const all = await probe.selectAll(tree);
  all.select_list = [...asArray(all.select_list), ...(await identityRefs(probe, ids))];
  const join = idn.map((n) => `a.${n} IS NOT DISTINCT FROM p.${n}`).join(' AND ');
  const rows = `SELECT a.* FROM (\n${await probe.sql(all, ctes)}\n) AS a SEMI JOIN (\n${picked}\n) AS p ON ${join}`;
  return present(probe, rows, ids, sources, false, found > 1n || partial, notes);
}

/** Turns "source columns…, ids…" into labelled rows with repeat marks. */
async function present(probe: Probe, sql: string, ids: readonly Identity[], sources: readonly Source[], grouped: boolean, ambiguous: boolean, notes: string[]): Promise<Trace> {
  const cols = await probe.describe(sql);
  const total = await probe.countSql(sql);
  const width = cols.length - ids.length;
  const shownIndex = Array.from({ length: width }, (_, i) => i).filter((i) => !cols[i]?.name.startsWith(ID));
  const labels: TraceColumn[] = sources.flatMap((s) => s.columns.map((c) => ({ source: s.alias, name: c.name })));
  const columns = shownIndex.slice(0, SAMPLE_COLUMNS).map((i, k) => (labels.length === shownIndex.length ? (labels[k] as TraceColumn) : { source: '', name: cols[i]?.name ?? '' }));
  const alias = cols.map((_, i) => `t${i}`).join(', ');
  const idCols = ids.map((_, i) => `t${width + i}`);
  const select = [
    ...shownIndex.slice(0, SAMPLE_COLUMNS).map((i) => cut(`t${i}`)),
    ...idCols.map((c) => `CASE WHEN ${c} IS NULL THEN '1' ELSE CAST(count(*) OVER (PARTITION BY ${c}) AS VARCHAR) END`),
  ].join(', ');
  const order = idCols.length ? ` ORDER BY ${idCols.join(', ')}` : '';
  const rows = await probe.query(`SELECT ${select} FROM (\n${sql}\n) AS __qv_t(${alias})${order} LIMIT ${TRACE_ROWS}`, { columns: columns.length + ids.length, maxRows: TRACE_ROWS });
  if (shownIndex.length > SAMPLE_COLUMNS) notes.push(`Only the first ${SAMPLE_COLUMNS} source columns are shown.`);
  if (total > BigInt(TRACE_ROWS)) notes.push(`The first ${TRACE_ROWS} of ${num(total)} source rows are shown; repeat marks count all of them.`);
  return {
    columns,
    rows: rows.map((r) => {
      const repeated: Record<string, number> = {};
      ids.forEach((id, i) => {
        const n = Number(r[columns.length + i] ?? '1');
        if (n > 1) repeated[id.alias] = n;
      });
      return { values: r.slice(0, columns.length), repeated };
    }),
    total: total.toString(),
    grouped,
    ambiguous,
    notes,
  };
}

export function traceResultRow(session: EngineSession, profile: ReleaseProfile, sql: string, values: RowValues): OperationHandle<Trace> {
  return session.submit<Trace>(
    'checks',
    async (lease: Lease) => {
      const folders = session.folderContext();
      const refusal = folders ? checkFolderAccess(sql, folders) : null;
      if (refusal) throw new RefusedError(`Not traced: ${refusal.reason}`);
      await refuseOpenTransaction(lease, 'tracing a row');
      try {
        return await traceRow(lease, sql, values, session.info?.duckdb, { pairRows: profile.verdict.executionPairRows, maxInputRows: profile.verdict.maxInputRows });
      } catch (e) {
        if (e instanceof CannotTrace) throw new RefusedError(e.message);
        throw e;
      }
    },
    checksBounds(profile),
    'a result row',
  );
}
