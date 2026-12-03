// Dataset-level data quality rules (workspace rebuild, "Data quality rules"). These are rules the
// user declares about one column of one dataset (AGENTS.md §8 "Expectation violation"). They are
// separate from the join-stage expectations checked by Analyze (src/core/verdict/expectations.ts),
// which this module neither reads nor changes.
//
// This file is pure: rule shape, validation, applicability by column type, default names and the
// exact SQL used to check a rule. Evaluation on the engine session is in ./evaluate.ts.

export type RuleKind = 'unique' | 'not_null' | 'non_negative' | 'range';

export const RULE_KINDS: readonly RuleKind[] = Object.freeze(['unique', 'not_null', 'non_negative', 'range'] as const);

export interface QualityRule {
  readonly id: string;
  readonly name: string;
  /** Relation name as listed in the dataset registry. */
  readonly dataset: string;
  /** The folder the table is in (P-136); a rule is checked only while that folder is active. */
  readonly folder?: string;
  readonly column: string;
  readonly kind: RuleKind;
  readonly enabled: boolean;
  /** Inclusive lower bound (range only). */
  readonly min?: number;
  /** Inclusive upper bound (range only). */
  readonly max?: number;
}

/** A rule without its id (what the editor submits). */
export type QualityRuleInput = Omit<QualityRule, 'id'>;

export const RULE_KIND_LABEL: Readonly<Record<RuleKind, string>> = Object.freeze({
  unique: 'Unique key',
  not_null: 'Non-NULL column',
  non_negative: 'Non-negative values',
  range: 'Numeric range',
});

export const RULE_KIND_HELP: Readonly<Record<RuleKind, string>> = Object.freeze({
  unique: 'Every value appears once and is non-NULL. NULL values count as violations.',
  not_null: 'No NULL values.',
  non_negative: 'All values are 0 or more. NULL values are not checked by this rule.',
  range: 'All values are between the minimum and maximum, both inclusive. NULL values are not checked by this rule.',
});

export const MAX_RULE_NAME_LENGTH = 200;

// ---------------------------------------------------------------------------------------------
// Column types

const NUMERIC_TYPE = /^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|INT1|INT2|INT4|INT8|FLOAT|FLOAT4|FLOAT8|REAL|DOUBLE|DECIMAL|NUMERIC|VARINT|BIGNUM)(\s*\(\s*\d+\s*(,\s*\d+\s*)?\))?$/i;

/** True for DuckDB numeric column types (integers, unsigned integers, floating point, DECIMAL). */
export function isNumericType(type: string): boolean {
  return NUMERIC_TYPE.test(type.trim());
}

/** Whether a kind can be checked on a column of this type; `reason` explains why not. */
export function kindApplicability(kind: RuleKind, columnType: string | undefined): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  if (kind === 'unique' || kind === 'not_null') return { ok: true };
  if (columnType === undefined) return { ok: false, reason: 'The column type is not known, so a numeric rule cannot be offered.' };
  if (!isNumericType(columnType)) return { ok: false, reason: `Needs a numeric column; this column is ${columnType}.` };
  return { ok: true };
}

// ---------------------------------------------------------------------------------------------
// Bounds

const DECIMAL_TEXT = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Parses a bound typed by the user. '' is "no value". Values must be finite decimal numbers whose
 * magnitude is at most 2^53 − 1 (beyond it a JavaScript number cannot hold every integer exactly).
 */
export function parseBound(text: string): { readonly value?: number; readonly error?: string } {
  const t = text.trim();
  if (t === '') return {};
  if (!DECIMAL_TEXT.test(t)) return { error: 'Enter a number, for example 0, 12.5 or -3.' };
  const n = Number(t);
  if (!Number.isFinite(n)) return { error: 'Enter a finite number.' };
  if (Math.abs(n) > Number.MAX_SAFE_INTEGER) return { error: `Enter a number between -${Number.MAX_SAFE_INTEGER} and ${Number.MAX_SAFE_INTEGER}.` };
  return { value: n === 0 ? 0 : n }; // no negative zero
}

/**
 * SQL text for a validated bound. String(n) of a finite number of this magnitude is a plain or
 * exponent decimal; DuckDB reads plain decimals as exact DECIMAL/INTEGER literals.
 */
export function boundLiteral(n: number): string {
  if (!Number.isFinite(n)) throw new RangeError('bound must be finite');
  const text = String(n === 0 ? 0 : n);
  if (!/^-?\d+(\.\d+)?(e[+-]\d+)?$/.test(text)) throw new RangeError(`unexpected numeric text ${text}`);
  return text;
}

// ---------------------------------------------------------------------------------------------
// Names and validation

/** Generated name, for example "payment_id is unique in payments". */
export function defaultRuleName(rule: Pick<QualityRule, 'dataset' | 'column' | 'kind' | 'min' | 'max'>): string {
  const c = rule.column || 'column';
  const d = rule.dataset || 'dataset';
  switch (rule.kind) {
    case 'unique':
      return `${c} is unique in ${d}`;
    case 'not_null':
      return `${c} is never NULL in ${d}`;
    case 'non_negative':
      return `${c} is non-negative in ${d}`;
    case 'range':
      return `${c} is between ${rule.min ?? '?'} and ${rule.max ?? '?'} in ${d}`;
  }
}

export type RuleField = 'name' | 'dataset' | 'column' | 'kind' | 'min' | 'max';
export type RuleErrors = Partial<Record<RuleField, string>>;

/** What validation knows about the column, when the dataset is listed. */
export interface ColumnContext {
  /** Columns of the selected dataset, or undefined if the dataset is not listed. */
  readonly columns?: readonly { readonly name: string; readonly type: string }[];
}

/**
 * Every problem with a rule, keyed by the field it concerns; an empty object means it is valid.
 * With `context`, the dataset and column must exist and the kind must apply to the column type.
 */
export function validateRule(rule: QualityRuleInput, context?: ColumnContext): RuleErrors {
  const errors: RuleErrors = {};
  if (rule.name.length > MAX_RULE_NAME_LENGTH) errors.name = `Use at most ${MAX_RULE_NAME_LENGTH} characters.`;
  if (!rule.dataset) errors.dataset = 'Choose a dataset.';
  if (!rule.column) errors.column = 'Choose a column.';
  if (!RULE_KINDS.includes(rule.kind)) errors.kind = 'Choose a rule.';
  if (rule.kind === 'range') {
    if (rule.min === undefined) errors.min = 'Enter a minimum.';
    else if (!Number.isFinite(rule.min)) errors.min = 'Enter a finite number.';
    if (rule.max === undefined) errors.max = 'Enter a maximum.';
    else if (!Number.isFinite(rule.max)) errors.max = 'Enter a finite number.';
    if (!errors.min && !errors.max && rule.min !== undefined && rule.max !== undefined && rule.min > rule.max) errors.max = 'The maximum must be at least the minimum.';
  }
  if (context && rule.dataset && !errors.dataset) {
    if (!context.columns) errors.dataset = `Dataset "${rule.dataset}" is not listed.`;
    else if (rule.column && !errors.column) {
      const col = context.columns.find((c) => c.name === rule.column);
      if (!col) errors.column = `Column "${rule.column}" is not in ${rule.dataset}.`;
      else if (!errors.kind) {
        const a = kindApplicability(rule.kind, col.type);
        if (!a.ok) errors.kind = a.reason;
      }
    }
  }
  return errors;
}

export const hasErrors = (e: RuleErrors): boolean => Object.values(e).some((v) => v !== undefined);

/**
 * A key that changes whenever anything that affects the check changes (not the name or enabled
 * flag). A result is shown for a rule only while its key matches.
 */
export function ruleCheckKey(rule: Pick<QualityRule, 'dataset' | 'column' | 'kind' | 'min' | 'max'>): string {
  return JSON.stringify([rule.dataset, rule.column, rule.kind, rule.kind === 'range' ? rule.min ?? null : null, rule.kind === 'range' ? rule.max ?? null : null]);
}

// ---------------------------------------------------------------------------------------------
// SQL

/** Quotes an identifier (same rule as src/core/datasets/naming.ts quoteIdent). */
export const ident = (name: string): string => `"${name.replaceAll('"', '""')}"`;
/** Quotes a string literal. */
export const literal = (s: string): string => `'${s.replaceAll("'", "''")}'`;

/** Where the dataset lives. Without database and schema the name is resolved by the engine's search path. */
export interface RelationRef {
  readonly relation: string;
  readonly database?: string;
  readonly schema?: string;
}

export function qualifiedName(ref: RelationRef): string {
  return ref.database !== undefined && ref.schema !== undefined ? `${ident(ref.database)}.${ident(ref.schema)}.${ident(ref.relation)}` : ident(ref.relation);
}

/** Longest sample value text shown; the engine cuts each value to this many characters plus one. */
export const SAMPLE_CHARS = 200;
/** Most distinct violating values read as samples. */
export const MAX_SAMPLES = 5;

export interface RuleSql {
  /**
   * One row of four VARCHAR columns, every count exact: rows_checked, violating_rows, null_rows,
   * duplicate_groups (NULL unless the rule is `unique`).
   */
  readonly counts: string;
  /** At most MAX_SAMPLES rows of (value text cut to SAMPLE_CHARS + 1, or NULL; exact row count). */
  readonly samples: string;
}

function violation(rule: QualityRule, c: string): string {
  switch (rule.kind) {
    case 'not_null':
      return `${c} IS NULL`;
    case 'non_negative':
      return `${c} < 0`;
    case 'range':
      if (rule.min === undefined || rule.max === undefined) throw new RangeError('range needs min and max');
      return `${c} < ${boundLiteral(rule.min)} OR ${c} > ${boundLiteral(rule.max)}`;
    case 'unique':
      throw new RangeError('unique has no row predicate');
  }
}

/**
 * The exact statements that check `rule` on `ref`. Identifiers are quoted; counts and values are
 * cast to VARCHAR so no number passes through a JavaScript number. Throws on an invalid rule.
 */
export function buildRuleSql(rule: QualityRule, ref: RelationRef): RuleSql {
  const errors = validateRule(rule);
  if (hasErrors(errors)) throw new RangeError(`invalid rule: ${Object.values(errors).join(' ')}`);
  const t = qualifiedName(ref);
  const c = ident(rule.column);
  const cut = (v: string) => `left(CAST(${v} AS VARCHAR), ${SAMPLE_CHARS + 1})`;
  if (rule.kind === 'unique') {
    // One aggregation by value: NULLs form one group (they are violations); a value is a
    // duplicate when its group has more than one row. Every row of a duplicate group violates.
    const groups = `SELECT ${c} AS v, COUNT(*) AS n FROM ${t} GROUP BY 1`;
    return {
      counts:
        `WITH g AS (${groups}) SELECT ` +
        `CAST(COALESCE(SUM(n), 0) AS VARCHAR) AS rows_checked, ` +
        `CAST(COALESCE(SUM(n) FILTER (WHERE v IS NULL OR n > 1), 0) AS VARCHAR) AS violating_rows, ` +
        `CAST(COALESCE(SUM(n) FILTER (WHERE v IS NULL), 0) AS VARCHAR) AS null_rows, ` +
        `CAST(COUNT(*) FILTER (WHERE v IS NOT NULL AND n > 1) AS VARCHAR) AS duplicate_groups ` +
        `FROM g`,
      samples: `WITH g AS (${groups}) SELECT ${cut('v')} AS value, CAST(n AS VARCHAR) AS row_count FROM g WHERE v IS NULL OR n > 1 ORDER BY n DESC, v ASC NULLS FIRST LIMIT ${MAX_SAMPLES}`,
    };
  }
  const p = violation(rule, c);
  return {
    counts:
      `SELECT CAST(COUNT(*) AS VARCHAR) AS rows_checked, ` +
      `CAST(COUNT(*) FILTER (WHERE ${p}) AS VARCHAR) AS violating_rows, ` +
      `CAST(COUNT(*) FILTER (WHERE ${c} IS NULL) AS VARCHAR) AS null_rows, ` +
      `CAST(NULL AS VARCHAR) AS duplicate_groups ` +
      `FROM ${t}`,
    samples: `SELECT ${cut(c)} AS value, CAST(COUNT(*) AS VARCHAR) AS row_count FROM ${t} WHERE ${p} GROUP BY ${c} ORDER BY COUNT(*) DESC, ${c} ASC NULLS FIRST LIMIT ${MAX_SAMPLES}`,
  };
}

/** Reads the catalog row for the dataset's columns (name, type), used to re-check it inside the lease. */
export function catalogSql(ref: RelationRef): string {
  const where =
    ref.database !== undefined && ref.schema !== undefined
      ? `database_name = ${literal(ref.database)} AND schema_name = ${literal(ref.schema)}`
      : `database_name = current_database() AND schema_name = current_schema()`;
  return `SELECT column_name::VARCHAR, data_type::VARCHAR FROM duckdb_columns() WHERE ${where} AND table_name = ${literal(ref.relation)} ORDER BY column_index`;
}
