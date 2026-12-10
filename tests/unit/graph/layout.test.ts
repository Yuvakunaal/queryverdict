import { describe, expect, it } from 'vitest';
import { layered, type LayoutNode } from '../../../src/ui/graph/layout';

const size = { width: 100, columnGap: 20, rowGap: 10 };
const node = (id: string, ...inputs: string[]): LayoutNode => ({ id, inputs, height: 40 });
const overlaps = (nodes: readonly LayoutNode[]) => {
  const { positions } = layered(nodes, size);
  return nodes.some((a, i) => nodes.slice(i + 1).some((b) => {
    const p = positions.get(a.id)!;
    const q = positions.get(b.id)!;
    return p.x === q.x && Math.abs(p.y - q.y) < 40;
  }));
};

describe('layered diagram layout', () => {
  it('puts each node after what it reads, centred between two inputs', () => {
    const { positions, width, height } = layered([node('a'), node('b'), node('join', 'a', 'b'), node('result', 'join')], size);
    expect(positions.get('a')).toEqual({ x: 0, y: 0 });
    expect(positions.get('b')).toEqual({ x: 0, y: 50 });
    expect(positions.get('join')).toEqual({ x: 120, y: 25 });
    expect(positions.get('result')).toEqual({ x: 240, y: 25 });
    expect([width, height]).toEqual([340, 90]);
  });

  it('moves a late source next to its reader', () => {
    const { positions } = layered([node('a'), node('where', 'a'), node('group', 'where'), node('t'), node('join', 'group', 't')], size);
    expect(positions.get('t')!.x).toBe(positions.get('group')!.x);
  });

  it('keeps nodes apart when two readers share one source, and survives loops and unknown inputs', () => {
    expect(overlaps([node('cte'), node('r1', 'cte'), node('r2', 'cte'), node('join', 'r1', 'r2')])).toBe(false);
    expect(overlaps([node('a', 'b'), node('b', 'a'), node('c', 'missing'), node('d')])).toBe(false);
    expect(layered([node('a', 'a')], size).positions.get('a')).toEqual({ x: 0, y: 0 });
    expect(layered([], size)).toMatchObject({ width: 0, height: 0 });
  });
});
