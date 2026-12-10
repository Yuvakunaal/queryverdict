// A small layered layout, left to right, for the workspace's diagrams (P-143): each node sits one
// column after the latest node it reads, a node nothing feeds sits just before its first reader,
// and nodes of one column never overlap. Pure, so it is tested without a browser.

export interface LayoutNode {
  readonly id: string;
  /** The ids this node reads. Unknown ids and loops are ignored. */
  readonly inputs: readonly string[];
  readonly height: number;
}

export interface Layout {
  readonly positions: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly width: number;
  readonly height: number;
}

export function layered(nodes: readonly LayoutNode[], size: { readonly width: number; readonly columnGap: number; readonly rowGap: number }): Layout {
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  // Inputs without loops: a link back to a node still being walked is dropped.
  const inputs = new Map<string, string[]>();
  const rank = new Map<string, number>();
  const walking = new Set<string>();
  const visit = (id: string): number => {
    const known = rank.get(id);
    if (known !== undefined) return known;
    walking.add(id);
    const kept: string[] = [];
    let r = 0;
    for (const i of byId.get(id)!.inputs) {
      if (!byId.has(i) || walking.has(i)) continue;
      kept.push(i);
      r = Math.max(r, visit(i) + 1);
    }
    walking.delete(id);
    inputs.set(id, kept);
    rank.set(id, r);
    return r;
  };
  for (const n of nodes) visit(n.id);
  // A node that reads nothing moves next to its first reader.
  for (const n of nodes) {
    if (inputs.get(n.id)!.length) continue;
    const readers = nodes.filter((m) => inputs.get(m.id)!.includes(n.id)).map((m) => rank.get(m.id)!);
    if (readers.length) rank.set(n.id, Math.min(...readers) - 1);
  }
  // Rows: sources take the next free place; a reader sits level with the middle of what it reads.
  const middle = new Map<string, number>();
  let next = 0;
  const place = (id: string): number => {
    const known = middle.get(id);
    if (known !== undefined) return known;
    const from = inputs.get(id)!.map(place);
    const half = byId.get(id)!.height / 2;
    const m = from.length ? from.reduce((a, b) => a + b, 0) / from.length : next + half;
    if (!from.length) next += half * 2 + size.rowGap;
    middle.set(id, m);
    return m;
  };
  // Last nodes first, so each branch of the final result is laid out together.
  const read = new Set([...inputs.values()].flat());
  for (const n of nodes) if (!read.has(n.id)) place(n.id);
  for (const n of nodes) place(n.id);
  const positions = new Map<string, { x: number; y: number }>();
  const columns = new Map<number, LayoutNode[]>();
  for (const n of nodes) columns.set(rank.get(n.id)!, [...(columns.get(rank.get(n.id)!) ?? []), n]);
  let width = 0;
  let height = 0;
  for (const [r, column] of columns) {
    let floor = 0;
    for (const n of [...column].sort((a, b) => middle.get(a.id)! - middle.get(b.id)!)) {
      const x = r * (size.width + size.columnGap);
      const y = Math.max(floor, Math.round(middle.get(n.id)! - n.height / 2));
      positions.set(n.id, { x, y });
      floor = y + n.height + size.rowGap;
      width = Math.max(width, x + size.width);
      height = Math.max(height, y + n.height);
    }
  }
  return { positions, width, height };
}
