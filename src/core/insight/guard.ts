// A size guard run before a query is replayed: every join anywhere in it (CTE bodies, derived
// tables, set operations and subqueries in expressions) is bounded, innermost first, from its key
// frequencies or the product of its inputs, before anything counts or reads the join itself.
import { errorText } from '../engine/errors';
import { LeaseRevokedError } from '../util/errors';
import { num, type Collector } from './collector';
import { joinLabel, keysOf, pairBound } from './joinChecks';
import { TooManyProbes, type CteEntry } from './probe';
import { sourcesOf } from './sources';
import { asArray, asNode, cteEntries, str, walk, type Node } from './tree';

export interface Bound {
  /** A join whose pairs may exceed the limit, in words. */
  readonly exceeded: string | null;
  /** Joins that could not be bounded (for example a correlated subquery), in words. */
  readonly unbounded: readonly string[];
}

export async function boundJoins(c: Collector, node: Node): Promise<Bound> {
  const unbounded: string[] = [];
  let exceeded: string | null = null;

  const expressions = (n: Node): Node[] => {
    const out: Node[] = [];
    const visit = (v: unknown) => walk(v as Node, (x) => {
      if (x.class !== 'SUBQUERY') return true;
      const q = asNode(asNode(x.subquery)?.node);
      if (q) out.push(q);
      visit(x.child);
      return false;
    });
    for (const part of [n.select_list, n.where_clause, n.having, n.qualify, n.group_expressions, n.modifiers]) visit(part);
    const conditions = (f: Node | null) => {
      if (f?.type !== 'JOIN') return;
      visit(f.condition);
      conditions(asNode(f.left));
      conditions(asNode(f.right));
    };
    conditions(asNode(n.from_table));
    return out;
  };

  const from = async (item: Node | null, ctes: readonly CteEntry[]): Promise<void> => {
    if (!item || exceeded) return;
    if (item.type === 'SUBQUERY') {
      const q = asNode(asNode(item.subquery)?.node);
      if (q) await query(q, ctes);
      return;
    }
    if (item.type !== 'JOIN') return;
    await from(asNode(item.left), ctes);
    await from(asNode(item.right), ctes);
    if (exceeded) return;
    const label = joinLabel(item);
    try {
      const L = asNode(item.left) as Node;
      const R = asNode(item.right) as Node;
      const ref = str(item.ref_type);
      const { keys } = ref === 'REGULAR' || ref === 'NATURAL' ? await keysOf(c, item, await sourcesOf(c.probe, L, ctes), await sourcesOf(c.probe, R, ctes)) : { keys: [] };
      const rows = async (side: Node) => c.probe.count(await c.probe.selectFrom(side), ctes);
      // With keys the frequencies alone bound the pairs; without them, the product of the inputs.
      const bound = await pairBound(c, item, keys, keys.length ? 0n : await rows(L), keys.length ? 0n : await rows(R), ctes);
      if (bound.pairs > c.limits.pairRows) exceeded = `${label}: about ${num(bound.pairs)} row pairs, more than the ${num(c.limits.pairRows)} the checks count`;
    } catch (e) {
      if (e instanceof LeaseRevokedError || e instanceof TooManyProbes) throw e;
      unbounded.push(`the size of a ${label}: ${errorText(e).split('\n')[0]}`);
    }
  };

  const query = async (n: Node, outer: readonly CteEntry[]): Promise<void> => {
    const ctes: CteEntry[] = [...outer];
    for (const cte of cteEntries(n)) {
      const inner = asNode(asNode(cte.value.query)?.node);
      if (inner && inner.type !== 'RECURSIVE_CTE_NODE') await query(inner, ctes);
      ctes.push(cte);
    }
    if (n.type === 'SET_OPERATION_NODE') {
      const parts = asArray(n.children).length ? asArray(n.children) : [n.left, n.right];
      for (const p of parts) {
        const q = asNode(p);
        if (q) await query(q, ctes);
      }
      return;
    }
    await from(asNode(n.from_table), ctes);
    for (const q of expressions(n)) await query(q, ctes);
  };

  await query(node, []);
  return { exceeded, unbounded };
}
