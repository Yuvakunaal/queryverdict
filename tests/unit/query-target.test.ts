// Run SQL and Analyze act on the same SQL (P-097, P-132), and a report stays current while the
// statement it analysed is still in the editor, unchanged.
import { describe, expect, it } from 'vitest';
import { containsStatements, targetOf } from '../../src/core/query/sqlText';

const SQL = 'SELECT o.order_id FROM orders AS o INNER JOIN customers AS c ON o.customer_id = c.customer_id;\n\nSELECT *\nFROM customers;\n\nselect c.customer_id from customers as c;\n';

describe('targetOf', () => {
  it('a caret targets the statement it is in', () => {
    expect(targetOf(SQL, { from: 5, to: 5, head: 5 })).toEqual({ statements: [SQL.slice(0, SQL.indexOf(';'))], text: SQL.slice(0, SQL.indexOf(';')) });
    const at = SQL.indexOf('FROM customers;') + 3;
    expect(targetOf(SQL, { from: at, to: at, head: at }).text).toBe('SELECT *\nFROM customers');
    const end = SQL.length;
    expect(targetOf(SQL, { from: end, to: end, head: end }).text).toBe('select c.customer_id from customers as c');
  });
  it('a selection targets its statements; several are analysed as the selected text', () => {
    const from = SQL.indexOf('SELECT *');
    const one = targetOf(SQL, { from, to: SQL.indexOf('customers;') + 9, head: from });
    expect(one).toEqual({ statements: ['SELECT *\nFROM customers'], text: 'SELECT *\nFROM customers' });
    const all = targetOf(SQL, { from: 0, to: SQL.length, head: 0 });
    expect(all.statements).toHaveLength(3);
    expect(all.text).toBe(SQL.trim());
  });
  it('nothing but comments or blanks is an empty target', () => {
    expect(targetOf('-- note\n', { from: 0, to: 0, head: 0 })).toEqual({ statements: [], text: '' });
    expect(targetOf('', null)).toEqual({ statements: [], text: '' });
  });
});

describe('containsStatements', () => {
  const analysed = 'SELECT *\nFROM customers';
  it('is true while the analysed statement is unchanged among others', () => {
    expect(containsStatements(SQL, analysed)).toBe(true);
    expect(containsStatements(`-- added\nSELECT 2;\n${SQL}`, analysed)).toBe(true);
  });
  it('is false once it is edited, extended or removed', () => {
    expect(containsStatements(SQL.replace('FROM customers;', 'FROM customers WHERE 1 = 1;'), analysed)).toBe(false);
    expect(containsStatements(SQL.replace('SELECT *\nFROM customers;', ''), analysed)).toBe(false);
    expect(containsStatements(SQL.replace('SELECT *', 'SELECT  *'), analysed)).toBe(false);
  });
  it('a multi-statement analysis needs the same statements in order', () => {
    expect(containsStatements('SELECT 1; SELECT 2; SELECT 3', 'SELECT 1; SELECT 2')).toBe(true);
    expect(containsStatements('SELECT 2; SELECT 1', 'SELECT 1; SELECT 2')).toBe(false);
  });
});
