// What the table map draws, from the measured relationships only (P-143). Pure.
import type { Relationship } from '../../core/insight/relationships';
import { layered } from '../../ui/graph/layout';

const HEADER = 34;
const ROW = 26;

export interface TableCard {
  readonly name: string;
  readonly columns: readonly { readonly name: string; readonly unique: boolean }[];
  readonly x: number;
  readonly y: number;
}

export interface TableLink {
  readonly id: string;
  readonly source: string;
  readonly sourceColumn: string;
  readonly target: string;
  readonly targetColumn: string;
  /** The measured cardinality, read from source to target. */
  readonly label: string;
  /** Neither side is unique: joining them multiplies rows (drawn dashed). */
  readonly multiplies: boolean;
}

export function mapOf(relationships: readonly Relationship[], width: number): { readonly tables: readonly TableCard[]; readonly links: readonly TableLink[]; readonly height: number } {
  const columns = new Map<string, Map<string, boolean>>();
  const reads = new Map<string, Set<string>>();
  for (const r of relationships) {
    for (const side of [r.left, r.right]) {
      const of = columns.get(side.table) ?? new Map<string, boolean>();
      of.set(side.column, side.unique);
      columns.set(side.table, of);
    }
    // The right-hand table is drawn to the right of the left-hand one, so connections run forward.
    if (r.left.table !== r.right.table) reads.set(r.right.table, new Set([...(reads.get(r.right.table) ?? []), r.left.table]));
  }
  const height = (table: string) => HEADER + ROW * columns.get(table)!.size;
  const layout = layered([...columns.keys()].map((name) => ({ id: name, inputs: [...(reads.get(name) ?? [])], height: height(name) })), { width, columnGap: 130, rowGap: 24 });
  return {
    tables: [...columns].map(([name, of]) => ({ name, columns: [...of].map(([column, unique]) => ({ name: column, unique })), ...layout.positions.get(name)! })),
    links: relationships.map((r) => ({
      id: `${r.left.table}.${r.left.column}-${r.right.table}.${r.right.column}`,
      source: r.left.table,
      sourceColumn: r.left.column,
      target: r.right.table,
      targetColumn: r.right.column,
      label: r.cardinality,
      multiplies: r.cardinality === 'many-to-many',
    })),
    height: layout.height,
  };
}
