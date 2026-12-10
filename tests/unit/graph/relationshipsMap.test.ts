import { describe, expect, it } from 'vitest';
import type { Relationship } from '../../../src/core/insight/relationships';
import { mapOf } from '../../../src/features/explorer/relationshipsMapModel';

const side = (table: string, column: string, unique: boolean) => ({ table, column, type: 'INTEGER', unique, distinct: '3', matched: '3' }) as Relationship['left'];
const link = (l: Relationship['left'], r: Relationship['right'], cardinality: Relationship['cardinality']) => ({ left: l, right: r, cardinality, typesDiffer: false, sql: '' }) as Relationship;

describe('table map model', () => {
  it('one card per table with only the linked columns, one connection per measured pair', () => {
    const map = mapOf([
      link(side('visits', 'user_id', false), side('users', 'id', true), 'many-to-one'),
      link(side('orders', 'user_id', false), side('users', 'id', true), 'many-to-one'),
      link(side('visits', 'day', false), side('orders', 'day', false), 'many-to-many'),
    ], 190);
    expect(map.tables.map((t) => [t.name, t.columns.map((c) => `${c.name}${c.unique ? '!' : ''}`)])).toEqual([
      ['visits', ['user_id', 'day']],
      ['users', ['id!']],
      ['orders', ['user_id', 'day']],
    ]);
    expect(map.links.map((l) => [l.source, l.target, l.label, l.multiplies])).toEqual([
      ['visits', 'users', 'many-to-one', false],
      ['orders', 'users', 'many-to-one', false],
      ['visits', 'orders', 'many-to-many', true],
    ]);
    const x = Object.fromEntries(map.tables.map((t) => [t.name, t.x]));
    expect(x.visits).toBeLessThan(x.orders!);
    expect(x.orders).toBeLessThan(x.users!);
  });
});
