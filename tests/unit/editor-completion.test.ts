// Editor suggestions (P-131): names needing quotes are quoted; tables carry their row count and
// columns their type; keywords are not offered after `name.`.
import { describe, expect, it } from 'vitest';
import { afterDot, identifier, namespaceOf } from '../../src/features/editor/completion';

describe('editor completion', () => {
  it('quotes only names that need it', () => {
    expect(identifier('orders')).toBe('orders');
    expect(identifier('Order_Items')).toBe('Order_Items');
    expect(identifier('order')).toBe('"order"');
    expect(identifier('unit price')).toBe('"unit price"');
    expect(identifier('a"b')).toBe('"a""b"');
    expect(identifier('2024_sales')).toBe('"2024_sales"');
  });
  it('builds tables with row counts and columns with types', () => {
    const ns = namespaceOf([{ relation: 'orders', rows: '8', columns: [{ name: 'order_id', type: 'BIGINT' }, { name: 'group', type: 'VARCHAR' }] }]) as Record<string, { self: { label: string; detail: string }; children: { label: string; detail: string; apply?: string }[] }>;
    expect(ns.orders?.self).toMatchObject({ label: 'orders', detail: '8 rows' });
    expect(ns.orders?.children).toEqual([
      expect.objectContaining({ label: 'order_id', detail: 'bigint' }),
      expect.objectContaining({ label: 'group', detail: 'varchar', apply: '"group"' }),
    ]);
  });
  it('detects a member access before the cursor', () => {
    const ctx = (before: string) => ({ matchBefore: (re: RegExp) => (re.test(before) ? { from: 0, to: before.length, text: before } : null) });
    expect(afterDot(ctx('SELECT o.'))).toBe(true);
    expect(afterDot(ctx('SELECT o.cu'))).toBe(true);
    expect(afterDot(ctx('SELECT cu'))).toBe(false);
    expect(afterDot(ctx('SELECT 1.5'))).toBe(true);
  });
});
