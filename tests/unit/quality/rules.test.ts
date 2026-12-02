// Data quality rules: SQL generation per kind (quoting, casts, exact counts as text), bounds,
// validation, type applicability and default names.
import { describe, expect, it } from 'vitest';
import {
  boundLiteral, buildRuleSql, catalogSql, defaultRuleName, hasErrors, isNumericType, kindApplicability, parseBound, qualifiedName, ruleCheckKey, validateRule,
  type QualityRule,
} from '../../../src/core/quality/rules';

const rule = (over: Partial<QualityRule> = {}): QualityRule => ({ id: 'r1', name: 'n', dataset: 'payments', column: 'payment_id', kind: 'unique', enabled: true, ...over });
const ref = { relation: 'pay"ments', database: 'memory', schema: 'main' };

describe('buildRuleSql', () => {
  it('unique: one grouping by value; NULL group and every row of a duplicate group violate; all counts cast to VARCHAR', () => {
    const sql = buildRuleSql(rule({ column: 'pay"id' }), ref);
    const g = 'SELECT "pay""id" AS v, COUNT(*) AS n FROM "memory"."main"."pay""ments" GROUP BY 1';
    expect(sql.counts).toBe(
      `WITH g AS (${g}) SELECT CAST(COALESCE(SUM(n), 0) AS VARCHAR) AS rows_checked, ` +
        'CAST(COALESCE(SUM(n) FILTER (WHERE v IS NULL OR n > 1), 0) AS VARCHAR) AS violating_rows, ' +
        'CAST(COALESCE(SUM(n) FILTER (WHERE v IS NULL), 0) AS VARCHAR) AS null_rows, ' +
        'CAST(COUNT(*) FILTER (WHERE v IS NOT NULL AND n > 1) AS VARCHAR) AS duplicate_groups FROM g',
    );
    expect(sql.samples).toBe(`WITH g AS (${g}) SELECT left(CAST(v AS VARCHAR), 201) AS value, CAST(n AS VARCHAR) AS row_count FROM g WHERE v IS NULL OR n > 1 ORDER BY n DESC, v ASC NULLS FIRST LIMIT 5`);
  });

  it('not_null counts NULL rows', () => {
    const sql = buildRuleSql(rule({ kind: 'not_null', column: 'email' }), { relation: 'customers' });
    expect(sql.counts).toBe(
      'SELECT CAST(COUNT(*) AS VARCHAR) AS rows_checked, CAST(COUNT(*) FILTER (WHERE "email" IS NULL) AS VARCHAR) AS violating_rows, ' +
        'CAST(COUNT(*) FILTER (WHERE "email" IS NULL) AS VARCHAR) AS null_rows, CAST(NULL AS VARCHAR) AS duplicate_groups FROM "customers"',
    );
    expect(sql.samples).toBe('SELECT left(CAST("email" AS VARCHAR), 201) AS value, CAST(COUNT(*) AS VARCHAR) AS row_count FROM "customers" WHERE "email" IS NULL GROUP BY "email" ORDER BY COUNT(*) DESC, "email" ASC NULLS FIRST LIMIT 5');
  });

  it('non_negative: values below 0 violate; NULLs are counted separately, not as violations', () => {
    const sql = buildRuleSql(rule({ kind: 'non_negative', column: 'amount' }), ref);
    expect(sql.counts).toContain('CAST(COUNT(*) FILTER (WHERE "amount" < 0) AS VARCHAR) AS violating_rows');
    expect(sql.counts).toContain('CAST(COUNT(*) FILTER (WHERE "amount" IS NULL) AS VARCHAR) AS null_rows');
    expect(sql.samples).toContain('WHERE "amount" < 0 GROUP BY "amount"');
  });

  it('range: inclusive bounds as exact literals (no float formatting of plain decimals)', () => {
    const sql = buildRuleSql(rule({ kind: 'range', column: 'amount', min: -2.5, max: 100 }), ref);
    expect(sql.counts).toContain('FILTER (WHERE "amount" < -2.5 OR "amount" > 100) AS VARCHAR) AS violating_rows');
    expect(buildRuleSql(rule({ kind: 'range', column: 'a', min: 0.1, max: 0.3 }), ref).counts).toContain('"a" < 0.1 OR "a" > 0.3');
  });

  it('refuses to build SQL for an invalid rule', () => {
    expect(() => buildRuleSql(rule({ kind: 'range', column: 'a', min: 5, max: 1 }), ref)).toThrow(/invalid rule/);
    expect(() => buildRuleSql(rule({ kind: 'range', column: 'a' }), ref)).toThrow(/invalid rule/);
    expect(() => buildRuleSql(rule({ column: '' }), ref)).toThrow(/invalid rule/);
  });

  it('qualifies the relation only when database and schema are known; catalog read is literal-quoted', () => {
    expect(qualifiedName({ relation: 'a"b' })).toBe('"a""b"');
    expect(qualifiedName(ref)).toBe('"memory"."main"."pay""ments"');
    expect(catalogSql({ relation: "o'brien", database: 'memory', schema: 'main' })).toBe(
      "SELECT column_name::VARCHAR, data_type::VARCHAR FROM duckdb_columns() WHERE database_name = 'memory' AND schema_name = 'main' AND table_name = 'o''brien' ORDER BY column_index",
    );
    expect(catalogSql({ relation: 't' })).toContain('database_name = current_database() AND schema_name = current_schema()');
  });
});

describe('bounds', () => {
  it('parses finite decimals and rejects everything else', () => {
    expect(parseBound('')).toEqual({});
    expect(parseBound(' 12.5 ')).toEqual({ value: 12.5 });
    expect(parseBound('-3')).toEqual({ value: -3 });
    expect(parseBound('-0')).toEqual({ value: 0 });
    expect(parseBound('1e3')).toEqual({ value: 1000 });
    expect(parseBound('abc').error).toMatch(/Enter a number/);
    expect(parseBound('Infinity').error).toMatch(/Enter a number/);
    expect(parseBound('1e400').error).toMatch(/finite/);
    expect(parseBound('0x10').error).toMatch(/Enter a number/);
    expect(parseBound('9007199254740993').error).toMatch(/between/);
  });
  it('literal text is a plain decimal and never NaN or Infinity', () => {
    expect(boundLiteral(-0)).toBe('0');
    expect(boundLiteral(1e-7)).toBe('1e-7');
    expect(() => boundLiteral(Number.NaN)).toThrow();
    expect(() => boundLiteral(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('validateRule', () => {
  const cols = { columns: [{ name: 'payment_id', type: 'BIGINT' }, { name: 'note', type: 'VARCHAR' }] };
  it('accepts a valid rule', () => {
    expect(validateRule(rule(), cols)).toEqual({});
    expect(validateRule(rule({ kind: 'range', min: 0, max: 0 }), cols)).toEqual({});
  });
  it('keys each error to its field', () => {
    expect(validateRule(rule({ kind: 'range', min: 3, max: 1 }))).toEqual({ max: 'The maximum must be at least the minimum.' });
    expect(validateRule(rule({ kind: 'range' }))).toEqual({ min: 'Enter a minimum.', max: 'Enter a maximum.' });
    expect(validateRule(rule({ kind: 'range', min: Number.NaN, max: Number.POSITIVE_INFINITY }))).toEqual({ min: 'Enter a finite number.', max: 'Enter a finite number.' });
    expect(validateRule(rule({ dataset: '', column: '' }))).toEqual({ dataset: 'Choose a dataset.', column: 'Choose a column.' });
    expect(validateRule(rule({ name: 'x'.repeat(201) })).name).toMatch(/at most 200/);
    expect(validateRule(rule({ kind: 'nope' as never })).kind).toBe('Choose a rule.');
  });
  it('with context: dataset listed, column present, kind applicable to the column type', () => {
    expect(validateRule(rule(), {}).dataset).toMatch(/not listed/);
    expect(validateRule(rule({ column: 'missing' }), cols).column).toMatch(/not in payments/);
    expect(validateRule(rule({ column: 'note', kind: 'non_negative' }), cols).kind).toBe('Needs a numeric column; this column is VARCHAR.');
    expect(hasErrors(validateRule(rule({ column: 'note', kind: 'not_null' }), cols))).toBe(false);
  });
});

describe('column types and names', () => {
  it('recognises DuckDB numeric types only', () => {
    for (const t of ['INTEGER', 'BIGINT', 'HUGEINT', 'UBIGINT', 'DOUBLE', 'FLOAT', 'DECIMAL(18,3)', 'decimal(5, 2)', 'NUMERIC', 'TINYINT']) expect(isNumericType(t), t).toBe(true);
    for (const t of ['VARCHAR', 'DATE', 'TIMESTAMP', 'BOOLEAN', 'INTERVAL', 'INTEGER[]', 'STRUCT(a INTEGER)', 'BLOB', 'UUID']) expect(isNumericType(t), t).toBe(false);
  });
  it('unique and not_null apply to every column; numeric kinds need a known numeric type', () => {
    expect(kindApplicability('unique', 'VARCHAR').ok).toBe(true);
    expect(kindApplicability('not_null', undefined).ok).toBe(true);
    expect(kindApplicability('range', 'DATE')).toEqual({ ok: false, reason: 'Needs a numeric column; this column is DATE.' });
    expect(kindApplicability('non_negative', undefined).ok).toBe(false);
    expect(kindApplicability('range', 'DOUBLE').ok).toBe(true);
  });
  it('generates readable default names', () => {
    expect(defaultRuleName({ dataset: 'payments', column: 'payment_id', kind: 'unique' })).toBe('payment_id is unique in payments');
    expect(defaultRuleName({ dataset: 'orders', column: 'total', kind: 'range', min: 0, max: 500 })).toBe('total is between 0 and 500 in orders');
    expect(defaultRuleName({ dataset: 'c', column: 'email', kind: 'not_null' })).toBe('email is never NULL in c');
  });
  it('check key ignores name and enabled, but not the checked definition', () => {
    expect(ruleCheckKey(rule({ name: 'a' }))).toBe(ruleCheckKey(rule({ name: 'b', enabled: false })));
    expect(ruleCheckKey(rule({ kind: 'range', min: 0, max: 1 }))).not.toBe(ruleCheckKey(rule({ kind: 'range', min: 0, max: 2 })));
    expect(ruleCheckKey(rule())).not.toBe(ruleCheckKey(rule({ column: 'other' })));
  });
});
