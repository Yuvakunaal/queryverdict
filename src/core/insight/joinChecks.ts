// Join checks: rows in and out of every join, unmatched rows on each side (counted with ANTI
// joins of the query's own condition, so any condition works), matched pairs, rows repeated by
// duplicate keys, NULL keys, key type differences and near-miss text keys.
import { num, percent, plural, type Collector } from './collector';
import { cut, usingColumns, type CteEntry } from './probe';
import { isNumericType, isTextType, sourcesIn, sourcesOf, type Source } from './sources';
import { asNode, clone, columnRefs, conjuncts, fill, str, type Node } from './tree';

export interface JoinOutcome {
  /** Source aliases whose rows can appear more than once in this join's output. */
  readonly multiplied: ReadonlySet<string>;
  readonly step: string;
  readonly rows: bigint;
}

interface Key {
  readonly left: Node;
  readonly right: Node;
  readonly leftName: string;
  readonly rightName: string;
}

const describeSide = (sources: readonly Source[]) => sources.map((s) => (s.kind !== 'subquery' && s.name && s.name !== s.alias ? `${s.name} ${s.alias}` : s.alias || 'subquery')).join(', ');

/** An upper bound on a join's pairs: from the key frequencies when it has equality keys, else every row with every row. */
export async function pairBound(c: Collector, join: Node, keys: readonly Key[], leftRows: bigint, rightRows: bigint, ctes: readonly CteEntry[]): Promise<{ pairs: bigint; freqL: string | null; freqR: string | null }> {
  if (!keys.length) return { pairs: leftRows * rightRows, freqL: null, freqR: null };
  const freqL = await c.probe.sql(await frequencies(c, asNode(join.left) as Node, keys.map((k) => k.left)), ctes);
  const freqR = await c.probe.sql(await frequencies(c, asNode(join.right) as Node, keys.map((k) => k.right)), ctes);
  const pairs = BigInt((await c.probe.scalar(`SELECT coalesce(sum(CAST(l.__qv_c AS HUGEINT) * r.__qv_c), 0)::VARCHAR FROM (\n${freqL}\n) AS l JOIN (\n${freqR}\n) AS r ON ${eq(keys.length, 'l', 'r')}`)) ?? '0');
  return { pairs, freqL, freqR };
}

export const joinLabel = (join: Node) => {
  const ref = str(join.ref_type);
  const type = str(join.join_type);
  if (ref === 'CROSS') return 'CROSS JOIN';
  if (ref === 'NATURAL') return `NATURAL ${type} JOIN`;
  if (ref !== 'REGULAR') return `${ref} JOIN`;
  return `${type} JOIN`;
};

async function columnRef(c: Collector, name: string): Promise<Node> {
  const t = await c.probe.template('SELECT __qv_c');
  const ref = clone((t.select_list as Node[])[0] as Node);
  ref.column_names = [name];
  return ref;
}

/**
 * Equality keys of a join condition, each side resolved to one input. `exact` is true when the
 * keys are the whole condition; otherwise rows with equal keys need not pair, so key frequencies
 * only bound the pairs.
 */
export async function keysOf(c: Collector, join: Node, left: readonly Source[], right: readonly Source[]): Promise<{ keys: Key[]; exact: boolean }> {
  let using = usingColumns(join);
  // NATURAL joins match every column name both inputs share.
  if (str(join.ref_type) === 'NATURAL') {
    const names = new Set(right.flatMap((s) => s.columns.map((x) => x.name.toLowerCase())));
    using = [...new Set(left.flatMap((s) => s.columns.map((x) => x.name)).filter((n) => names.has(n.toLowerCase())))];
  }
  if (using.length) return { keys: await Promise.all(using.map(async (u) => ({ left: await columnRef(c, u), right: await columnRef(c, u), leftName: u, rightName: u }))), exact: true };
  const out: Key[] = [];
  const all = [...left, ...right];
  const parts = conjuncts(asNode(join.condition));
  for (const x of parts) {
    if (x.class !== 'COMPARISON' || x.type !== 'COMPARE_EQUAL') continue;
    const a = asNode(x.left) as Node;
    const b = asNode(x.right) as Node;
    const sa = sourcesIn(a, all);
    const sb = sourcesIn(b, all);
    if (!sa?.size || !sb?.size) continue;
    const within = (s: Set<Source>, side: readonly Source[]) => [...s].every((v) => side.includes(v));
    const name = (e: Node) => {
      const refs = columnRefs(e);
      return refs.length === 1 && e.class === 'COLUMN_REF' ? (refs[0] as string[]).join('.') : 'key';
    };
    if (within(sa, left) && within(sb, right)) out.push({ left: a, right: b, leftName: name(a), rightName: name(b) });
    else if (within(sa, right) && within(sb, left)) out.push({ left: b, right: a, leftName: name(b), rightName: name(a) });
  }
  return { keys: out, exact: parts.length > 0 && out.length === parts.length };
}

/** `SELECT k1, k2, count(*) AS __qv_c FROM side WHERE keys NOT NULL GROUP BY ALL`. */
async function frequencies(c: Collector, item: Node, exprs: readonly Node[]): Promise<Node> {
  const t = await c.probe.template('SELECT __qv_keys, count(*) AS __qv_c FROM __qv_f GROUP BY ALL');
  const named = exprs.map((e, i) => {
    const n = clone(e);
    n.alias = `k${i + 1}`;
    return n;
  });
  const n = fill(t, { __qv_f: item }, { __qv_keys: named });
  const test = await c.probe.template('SELECT 1 WHERE __qv_a IS NOT NULL');
  const each = exprs.map((e) => fill(test, {}, { __qv_a: e }).where_clause as Node);
  n.where_clause = each.length === 1 ? (each[0] as Node) : await and(c, each);
  return n;
}

export async function and(c: Collector, parts: readonly Node[]): Promise<Node> {
  const t = await c.probe.template('SELECT 1 WHERE __qv_a AND __qv_b');
  const w = clone(t.where_clause as Node);
  w.children = parts.map((p) => clone(p));
  return w;
}

const eq = (n: number, a: string, b: string) => Array.from({ length: n }, (_, i) => `${a}.k${i + 1} = ${b}.k${i + 1}`).join(' AND ');
const keyText = (n: number, alias: string) => cut(Array.from({ length: n }, (_, i) => `${alias}.k${i + 1}`).reduce((s, k) => (s ? `${s} || ' / ' || CAST(${k} AS VARCHAR)` : `CAST(${k} AS VARCHAR)`), ''));

/** Whether a column looks like the identifier of the table it belongs to (id, orders.order_id …). */
export function looksLikeId(column: string, table: string): boolean {
  const c = column.toLowerCase();
  const t = table.toLowerCase();
  const singular = t.replace(/ies$/, 'y').replace(/(?<!s)s$/, '');
  return c === 'id' || c === `${t}_id` || c === `${singular}_id` || c === `${singular}id`;
}

export async function checkJoin(c: Collector, join: Node, ctes: readonly CteEntry[], scope: string, below: ReadonlySet<string>): Promise<JoinOutcome | null> {
  const { probe } = c;
  const L = asNode(join.left) as Node;
  const R = asNode(join.right) as Node;
  const label = joinLabel(join);
  const type = str(join.join_type);
  const ref = str(join.ref_type);
  return c.attempt(`${label} in ${scope}`, async () => {
    const left = await sourcesOf(probe, L, ctes);
    const right = await sourcesOf(probe, R, ctes);
    const lname = describeSide(left);
    const rname = describeSide(right);
    const leftRows = await probe.count(await probe.selectFrom(L), ctes);
    const rightRows = await probe.count(await probe.selectFrom(R), ctes);
    const { keys, exact } = ref === 'REGULAR' || ref === 'NATURAL' ? await keysOf(c, join, left, right) : { keys: [] as Key[], exact: false };
    // Refuse to count a join whose output would be enormous.
    let freqL: string | null = null;
    let freqR: string | null = null;
    let bound = leftRows * rightRows;
    await c.attempt(`join keys of ${label} (${lname} ⟷ ${rname})`, async () => {
      const b = await pairBound(c, join, keys, leftRows, rightRows, ctes);
      bound = b.pairs;
      freqL = b.freqL;
      freqR = b.freqR;
    });
    if (bound > c.limits.pairRows) {
      c.skip(`${label} (${lname} ⟷ ${rname}): about ${num(bound)} row pairs, more than the ${num(c.limits.pairRows)} the checks count`);
      return null;
    }
    const joinSql = await probe.sql(await probe.selectAll(join), ctes);
    const outRows = await probe.countSql(joinSql);
    const regular = ref === 'REGULAR' || ref === 'NATURAL';
    const filtering = type === 'SEMI' || type === 'ANTI';
    let leftUnmatched: bigint | null = null;
    let rightUnmatched: bigint | null = null;
    let pairs: bigint | null = null;
    let antiL: string | null = null;
    let antiR: string | null = null;
    if (regular && !filtering) {
      const variant = (t: string, swap: boolean) => {
        const j = clone(join);
        j.join_type = t;
        if (swap) {
          j.left = clone(R);
          j.right = clone(L);
        }
        return j;
      };
      pairs = type === 'INNER' ? outRows : await probe.count(await probe.selectAll(variant('INNER', false)), ctes);
      antiL = await probe.sql(await probe.selectAll(variant('ANTI', false)), ctes);
      antiR = await probe.sql(await probe.selectAll(variant('ANTI', true)), ctes);
      leftUnmatched = await probe.countSql(antiL);
      rightUnmatched = await probe.countSql(antiR);
    }
    const matchedLeft = leftUnmatched === null ? null : leftRows - leftUnmatched;
    const matchedRight = rightUnmatched === null ? null : rightRows - rightUnmatched;
    const leftRepeated = pairs !== null && matchedLeft !== null && pairs > matchedLeft;
    const rightRepeated = pairs !== null && matchedRight !== null && pairs > matchedRight;

    const condition = asNode(join.condition);
    const detail = usingColumns(join).length
      ? `USING (${usingColumns(join).join(', ')})`
      : condition
        ? await probe.text(condition)
        : ref === 'CROSS'
          ? 'every row with every row'
          : 'matched on equally named columns';
    const samples = [];
    const output = await c.sample('out', 'Output rows', async () => joinSql, outRows);
    if (output) samples.push(output);
    if (antiL && leftUnmatched) {
      const s = await c.sample('unmatched-left', `Unmatched ${lname}`, async () => antiL as string, leftUnmatched);
      if (s) samples.push(s);
    }
    if (antiR && rightUnmatched) {
      const s = await c.sample('unmatched-right', `Unmatched ${rname}`, async () => antiR as string, rightUnmatched);
      if (s) samples.push(s);
    }
    const step = c.step({ scope, kind: 'join', label: `${label} ${rname}`, detail, rowsIn: leftRows.toString(), rightRows: rightRows.toString(), rowsOut: outRows.toString(), samples });
    c.covered('rows in and out of every join');

    // Which sources have rows that can repeat after this join.
    const multiplied = new Set(below);
    if (leftRepeated) for (const s of left) multiplied.add(s.alias.toLowerCase());
    if (rightRepeated) for (const s of right) multiplied.add(s.alias.toLowerCase());
    if (!regular && ref !== 'CROSS') {
      // Not measured: assume either side may repeat, so aggregates over them are recomputed.
      for (const s of [...left, ...right]) multiplied.add(s.alias.toLowerCase());
      c.skip(`unmatched and repeated rows of ${label} (this join type is only counted)`);
    }

    if (ref === 'CROSS') {
      // Each left row appears once per right row, and the other way round.
      if (leftRows > 0n && rightRows > 1n) for (const s of left) multiplied.add(s.alias.toLowerCase());
      if (rightRows > 0n && leftRows > 1n) for (const s of right) multiplied.add(s.alias.toLowerCase());
      if (leftRows > 1n && rightRows > 1n) {
        c.find({ code: 'cross-product', category: 'observed', step, title: `Every ${lname} row is paired with every ${rname} row`, detail: `${num(leftRows)} × ${num(rightRows)} rows make ${num(outRows)}. This is intended for grids and calendars; with a comma in FROM it only works if the WHERE clause links the tables.` });
      }
      return { multiplied, step, rows: outRows };
    }
    if (filtering) {
      c.find({ code: 'semi-anti', category: 'observed', step, title: `${label} kept ${plural(outRows, 'row')} of ${num(leftRows)}`, detail: `A ${type} join filters ${lname} by ${rname} and never repeats a row.` });
      return { multiplied: new Set(below), step, rows: outRows };
    }

    // Duplicate keys and repeated rows.
    let manyToMany = 0n;
    if (keys.length && freqL && freqR) {
      if (exact) c.covered('repeated join keys and the rows they copy');
      else c.skip(`which repeated keys of ${label} ${rname} copy rows (its condition has parts besides the key equalities)`);
      const n = keys.length;
      // A key that identifies its own table should not repeat there. When it does, that explains
      // the copied rows better than "many-to-many".
      let lookup = false;
      for (const side of ['left', 'right'] as const) {
        const freq = side === 'left' ? freqL : freqR;
        const copiesOther = side === 'left' ? rightRepeated : leftRepeated;
        const names = side === 'left' ? keys.map((k) => k.leftName) : keys.map((k) => k.rightName);
        const srcs = side === 'left' ? left : right;
        const me = side === 'left' ? lname : rname;
        const them = side === 'left' ? rname : lname;
        const single = srcs.length === 1 ? srcs[0] : undefined;
        const idLike = single?.kind === 'table' && n === 1 && looksLikeId((names[0] as string).split('.').pop() as string, single.name);
        if (!exact || !copiesOther || !idLike) continue;
        await c.attempt(`repeated ${me} keys`, async () => {
          const dup = `SELECT * FROM (\n${freq}\n) AS f WHERE f.__qv_c > 1`;
          const count = await probe.countSql(dup);
          if (count === 0n) return;
          lookup = true;
          const evidence = await c.table(async () => `SELECT ${keyText(n, 'd')}, CAST(d.__qv_c AS VARCHAR) FROM (\n${dup}\n) AS d ORDER BY d.__qv_c DESC, 1`, ['Key', 'Times it appears'], `Repeated keys in ${me}`);
          c.find({ code: 'duplicate-lookup-key', category: 'suspicious', step, title: `${me} has repeated ${names.join(', ')} values, so ${them} rows are copied`, detail: `${names.join(', ')} looks like the identifier of ${me}, yet ${plural(count, 'value')} appear more than once. Every match with a repeated value copies the ${them} row.`, suggestion: `Keep one row per key in ${me} (or find out why it repeats) before joining.`, ...(evidence ? { evidence } : {}) });
        });
      }
      if (exact) await c.attempt('many-to-many keys', async () => {
        const both = `SELECT l.*, r.__qv_c AS __qv_r FROM (\n${freqL}\n) AS l JOIN (\n${freqR}\n) AS r ON ${eq(n, 'l', 'r')} WHERE l.__qv_c > 1 AND r.__qv_c > 1`;
        manyToMany = await probe.countSql(both);
        if (manyToMany > 0n && !lookup) {
          const evidence = await c.table(async () => `SELECT ${keyText(n, 'm')}, CAST(m.__qv_c AS VARCHAR), CAST(m.__qv_r AS VARCHAR), CAST(CAST(m.__qv_c AS HUGEINT) * m.__qv_r AS VARCHAR) FROM (\n${both}\n) AS m ORDER BY CAST(m.__qv_c AS HUGEINT) * m.__qv_r DESC, 1`, ['Key', `Rows in ${lname}`, `Rows in ${rname}`, 'Rows produced'], 'Keys repeated on both sides');
          c.find({ code: 'many-to-many-join', category: 'suspicious', step, title: `${label} ${rname}: rows multiply on both sides`, detail: `${plural(manyToMany, 'key value')} repeat in both ${lname} and ${rname}, so each of their rows is paired with every partner. This is intended for bridge tables; otherwise a key column is usually missing or one side should be summarised first.`, suggestion: 'Join on the missing column, or aggregate one side to one row per key before joining.', ...(evidence ? { evidence } : {}) });
        }
      });
      await c.attempt('NULL join keys', async () => {
        const lk = leftRows - BigInt((await probe.scalar(`SELECT coalesce(sum(__qv_c), 0)::VARCHAR FROM (\n${freqL}\n) AS f`)) ?? '0');
        const rk = rightRows - BigInt((await probe.scalar(`SELECT coalesce(sum(__qv_c), 0)::VARCHAR FROM (\n${freqR}\n) AS f`)) ?? '0');
        if (lk > 0n || rk > 0n) c.find({ code: 'null-join-keys', category: 'observed', step, title: `${plural(lk + rk, 'row')} cannot match because a join key is NULL`, detail: `${num(lk)} in ${lname} and ${num(rk)} in ${rname}. NULL never equals anything, not even another NULL.` });
      });
      await c.attempt('join key types', async () => {
        const tl = await probe.describe(freqL as string);
        const tr = await probe.describe(freqR as string);
        keys.forEach((k, i) => {
          const a = tl[i]?.type ?? '';
          const b = tr[i]?.type ?? '';
          if ((isTextType(a) && isNumericType(b)) || (isNumericType(a) && isTextType(b))) {
            c.find({ code: 'join-key-types', category: 'suspicious', step, title: `Join keys have different types: ${k.leftName} ${a}, ${k.rightName} ${b}`, detail: 'DuckDB converts one side to compare them. Text that does not read as a number fails the query or silently stops matching in other databases.', suggestion: 'CAST one side explicitly so both keys have the same type.' });
          }
        });
        c.covered('join key types');
      });
    } else if (regular) c.skip(`duplicate and NULL keys of ${label} ${rname} (its condition has no equality between the two inputs)`);

    if (pairs !== null && matchedLeft !== null && matchedRight !== null) {
      if (leftRepeated && manyToMany === 0n) c.find({ code: 'left-rows-repeated', category: 'observed', step, title: `${lname} rows are repeated by ${label} ${rname}`, detail: `${num(matchedLeft)} matched ${lname} rows appear in ${num(pairs)} pairs. That is expected for a one-to-many relationship; sums over ${lname} columns would count them more than once.` });
      if (rightRepeated && manyToMany === 0n) c.find({ code: 'right-rows-repeated', category: 'observed', step, title: `${rname} rows are repeated by ${label} ${rname}`, detail: `${num(matchedRight)} matched ${rname} rows appear in ${num(pairs)} pairs. Sums over ${rname} columns would count them more than once.` });
    }

    const dropsLeft = (type === 'INNER' || type === 'RIGHT') && !!leftUnmatched;
    const dropsRight = (type === 'INNER' || type === 'LEFT') && !!rightUnmatched;
    if (dropsLeft) {
      const u = leftUnmatched as bigint;
      const few = u * 10n <= leftRows;
      c.find({ code: 'rows-dropped-left', category: few ? 'suspicious' : 'observed', step, title: `${label} dropped ${plural(u, 'row')} of ${lname}`, detail: `${percent(u, leftRows)} of ${lname} have no match in ${rname}.${few ? ' When almost everything matches, the few that do not are often orphaned or mistyped keys.' : ''}`, suggestion: 'Use LEFT JOIN if these rows should stay.', ...(samples.find((s) => s.id === 'unmatched-left') ? { evidence: { ...samples.find((s) => s.id === 'unmatched-left')!, note: 'Rows that did not match' } } : {}) });
    }
    if (dropsRight) {
      const u = rightUnmatched as bigint;
      c.find({ code: 'rows-dropped-right', category: 'observed', step, title: `${plural(u, 'row')} of ${rname} found no partner`, detail: `${percent(u, rightRows)} of ${rname} have no match in ${lname} and do not appear in the result.` });
    }
    if (leftUnmatched === 0n && type === 'INNER') c.covered(`every ${lname} row found a match in ${rname}`);

    // Text keys that would match after trimming spaces and ignoring case.
    if (exact && keys.length === 1 && antiL && leftUnmatched) {
      await c.attempt('near-miss text keys', async () => {
        const k = keys[0] as Key;
        const t = await probe.template('SELECT __qv_k AS k FROM __qv_f');
        const antiJoin = clone(join);
        antiJoin.join_type = 'ANTI';
        const lk = await probe.sql(fill(t, { __qv_f: antiJoin }, { __qv_k: k.left }), ctes);
        const rk = await probe.sql(fill(t, { __qv_f: R }, { __qv_k: k.right }), ctes);
        const types = [(await probe.describe(lk))[0]?.type ?? '', (await probe.describe(rk))[0]?.type ?? ''];
        if (!types.every(isTextType)) return;
        c.covered('unmatched text keys that differ only by case or spaces');
        const near = `SELECT u.k FROM (\n${lk}\n) AS u WHERE u.k IS NOT NULL AND lower(trim(u.k)) IN (SELECT lower(trim(r.k)) FROM (\n${rk}\n) AS r)`;
        const count = await probe.countSql(near);
        if (!count) return;
        const evidence = await c.table(async () => `SELECT ${cut(`'"' || n.k || '"'`)} FROM (\n${near}\n) AS n ORDER BY 1`, [`Unmatched ${k.leftName}`], 'Would match after TRIM and ignoring case');
        c.find({ code: 'near-miss-keys', category: 'suspicious', step, title: `${plural(count, 'unmatched row')} would match after trimming spaces or ignoring case`, detail: `These ${k.leftName} values differ from a ${k.rightName} value only by spaces or capital letters.`, suggestion: 'Compare lower(trim(...)) on both sides, or clean the source column.', ...(evidence ? { evidence } : {}) });
      });
    }
    return { multiplied, step, rows: outRows };
  });
}

