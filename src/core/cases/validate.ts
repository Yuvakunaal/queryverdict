// Strict runtime validation of a case header (P-139). A case is untrusted input: the parsed JSON
// is checked field by field and COPIED into fresh objects, so unknown fields, prototype keys
// (`__proto__`, `constructor`) and wrong types never reach the app. TypeScript types alone are
// not trusted. Expectations and rules are checked with the same validators the app uses.
import { invalidExpectation } from '../verdict/expectations';
import { validateRule, type QualityRuleInput } from '../quality/rules';
import { CASE_LIMITS as L } from './limits';
import { CASE_FORMAT, CASE_VERSION, type CaseColumn, type CaseCriterion, type CaseDataset, type CaseInvestigation, type CaseQuery, type CaseResult, type CaseV1 } from './types';

export class CaseFormatError extends Error {
  override readonly name = 'CaseFormatError';
}

const fail = (path: string, what: string): never => {
  throw new CaseFormatError(`${path}: ${what}`);
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** Deepest nesting of arrays and objects (JSON.parse output). */
export function depthOf(v: unknown, limit: number = L.maxDepth): number {
  let max = 0;
  const stack: [unknown, number][] = [[v, 0]];
  while (stack.length) {
    const [x, d] = stack.pop() as [unknown, number];
    if (d > max) max = d;
    if (max > limit) return max;
    if (Array.isArray(x)) for (const y of x) stack.push([y, d + 1]);
    else if (x !== null && typeof x === 'object') for (const y of Object.values(x)) stack.push([y, d + 1]);
  }
  return max;
}

function obj(v: unknown, path: string, keys: readonly string[], optional: readonly string[] = []): Obj {
  if (!isObj(v)) fail(path, 'must be an object');
  const o = v as Obj;
  for (const k of Object.keys(o)) if (!keys.includes(k) && !optional.includes(k)) fail(path, `unexpected field "${k.slice(0, 40)}"`);
  for (const k of keys) if (!Object.prototype.hasOwnProperty.call(o, k)) fail(path, `missing field "${k}"`);
  return o;
}
function str(v: unknown, path: string, max: number, opts: { min?: number } = {}): string {
  if (typeof v !== 'string') fail(path, 'must be text');
  const s = v as string;
  if (s.length > max) fail(path, `longer than ${max.toLocaleString('en-US')} characters`);
  if (s.length < (opts.min ?? 0)) fail(path, 'must not be empty');
  return s;
}
function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(path, 'must be true or false');
  return v as boolean;
}
function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(path, `must be a whole number from ${min} to ${max}`);
  return v as number;
}
function arr(v: unknown, path: string, max: number): unknown[] {
  if (!Array.isArray(v)) fail(path, 'must be a list');
  if ((v as unknown[]).length > max) fail(path, `has more than ${max} entries`);
  return v as unknown[];
}
const count = (v: unknown, path: string) => {
  const s = str(v, path, 24);
  if (!/^(0|[1-9][0-9]*)$/.test(s)) fail(path, 'must be a whole number as text');
  return s;
};
const name = (v: unknown, path: string) => {
  const s = str(v, path, L.maxNameChars, { min: 1 });
  if (/[\u0000-\u001f]/.test(s)) fail(path, 'contains control characters');
  return s;
};
const oneOf = <T extends string>(v: unknown, path: string, values: readonly T[]): T => {
  if (typeof v !== 'string' || !values.includes(v as T)) fail(path, `must be one of ${values.join(', ')}`);
  return v as T;
};

function column(v: unknown, path: string): CaseColumn {
  const o = obj(v, path, ['name', 'type']);
  return { name: name(o.name, `${path}.name`), type: str(o.type, `${path}.type`, 512, { min: 1 }) };
}

function dataset(v: unknown, path: string, blobCount: number): CaseDataset {
  const o = obj(v, path, ['name', 'columns', 'data'], ['sourceRows']);
  const columns = arr(o.columns, `${path}.columns`, L.maxColumns).map((c, i) => column(c, `${path}.columns[${i}]`));
  if (!columns.length) fail(`${path}.columns`, 'must list at least one column');
  const d = obj(o.data, `${path}.data`, ['kind'], ['blob', 'rows', 'limited', 'origin']);
  const kind = oneOf(d.kind, `${path}.data.kind`, ['schema', 'rows'] as const);
  const data: CaseDataset['data'] = kind === 'schema'
    ? (Object.keys(d).length === 2 ? { kind, blob: int(d.blob, `${path}.data.blob`, 0, Math.max(0, blobCount - 1)) } : fail(`${path}.data`, 'a schema-only dataset has no rows'))
    : {
        kind,
        blob: int(d.blob, `${path}.data.blob`, 0, Math.max(0, blobCount - 1)),
        rows: count(d.rows, `${path}.data.rows`),
        limited: bool(d.limited, `${path}.data.limited`),
        origin: oneOf(d.origin, `${path}.data.origin`, ['snapshot', 'reduced', 'redacted', 'reduced-redacted'] as const),
      };
  if (blobCount === 0) fail(`${path}.data.blob`, 'refers to a missing data part');
  return { name: name(o.name, `${path}.name`), columns, ...(o.sourceRows !== undefined ? { sourceRows: count(o.sourceRows, `${path}.sourceRows`) } : {}), data };
}

function result(v: unknown, path: string, queries: number): CaseResult {
  const o = obj(v, path, ['query', 'sql', 'columns', 'rows', 'truncated'], ['error']);
  const columns = arr(o.columns, `${path}.columns`, L.maxColumns).map((c, i) => column(c, `${path}.columns[${i}]`));
  const rows = arr(o.rows, `${path}.rows`, L.maxResultRows).map((r, i) => {
    const cells = arr(r, `${path}.rows[${i}]`, columns.length);
    if (cells.length !== columns.length) fail(`${path}.rows[${i}]`, 'has the wrong number of cells');
    return cells.map((c, j) => (c === null ? null : str(c, `${path}.rows[${i}][${j}]`, L.maxCellChars)));
  });
  if (rows.length * columns.length > L.maxResultCells) fail(`${path}.rows`, 'has too many cells');
  return {
    query: int(o.query, `${path}.query`, 0, Math.max(0, queries - 1)),
    sql: str(o.sql, `${path}.sql`, L.maxSqlChars),
    columns, rows, truncated: bool(o.truncated, `${path}.truncated`),
    ...(o.error !== undefined ? { error: str(o.error, `${path}.error`, L.maxTextChars) } : {}),
  };
}

function investigation(v: unknown, path: string): CaseInvestigation {
  const o = obj(v, path, ['sql', 'headline', 'reportStatus', 'findings', 'criteria', 'notes']);
  return {
    sql: str(o.sql, `${path}.sql`, L.maxSqlChars, { min: 1 }),
    headline: str(o.headline, `${path}.headline`, L.maxTextChars),
    reportStatus: str(o.reportStatus, `${path}.reportStatus`, 64),
    findings: arr(o.findings, `${path}.findings`, L.maxFindings).map((f, i) => {
      const x = obj(f, `${path}.findings[${i}]`, ['label', 'title', 'message']);
      return { label: str(x.label, `${path}.findings[${i}].label`, 128), title: str(x.title, `${path}.findings[${i}].title`, 256), message: str(x.message, `${path}.findings[${i}].message`, L.maxTextChars) };
    }),
    criteria: arr(o.criteria, `${path}.criteria`, L.maxCriteria).map((c, i): CaseCriterion => {
      const x = obj(c, `${path}.criteria[${i}]`, ['key', 'label', 'reported']);
      const key = str(x.key, `${path}.criteria[${i}].key`, 64, { min: 1 });
      if (!/^[a-z][A-Za-z0-9_.]*$/.test(key)) fail(`${path}.criteria[${i}].key`, 'has an invalid form');
      return { key, label: str(x.label, `${path}.criteria[${i}].label`, 256), reported: str(x.reported, `${path}.criteria[${i}].reported`, 128) };
    }),
    notes: str(o.notes, `${path}.notes`, L.maxTextChars),
  };
}

/** Validates a parsed header and returns a clean copy. Throws CaseFormatError with the first problem. */
export function validateCase(raw: unknown): CaseV1 {
  if (depthOf(raw) > L.maxDepth) fail('case', `is nested more than ${L.maxDepth} levels deep`);
  const keys = ['format', 'version', 'app', 'engine', 'mode', 'title', 'description', 'datasets', 'queries', 'activeQuery', 'result', 'expectations', 'rules', 'investigation', 'blobs'] as const;
  if (!isObj(raw)) fail('case', 'is not a QueryVerdict case');
  const r = raw as Obj;
  if (r.format !== CASE_FORMAT) fail('case', 'is not a QueryVerdict case');
  if (r.version !== CASE_VERSION) fail('case.version', typeof r.version === 'number' && r.version > CASE_VERSION ? `version ${r.version} needs a newer QueryVerdict` : 'is not a supported version');
  const o = obj(r, 'case', keys);
  const app = obj(o.app, 'case.app', ['version']);
  const engine = obj(o.engine, 'case.engine', ['duckdb', 'wasm']);
  const blobs = arr(o.blobs, 'case.blobs', L.maxDatasets).map((b, i) => {
    const x = obj(b, `case.blobs[${i}]`, ['bytes', 'sha256']);
    const sha256 = str(x.sha256, `case.blobs[${i}].sha256`, 64);
    if (!/^[0-9a-f]{64}$/.test(sha256)) fail(`case.blobs[${i}].sha256`, 'is not a SHA-256 hex digest');
    return { bytes: int(x.bytes, `case.blobs[${i}].bytes`, 1, L.maxExpandedBytes), sha256 };
  });
  const queries = arr(o.queries, 'case.queries', L.maxQueries).map((q, i): CaseQuery => {
    const x = obj(q, `case.queries[${i}]`, ['name', 'sql']);
    return { name: name(x.name, `case.queries[${i}].name`), sql: str(x.sql, `case.queries[${i}].sql`, L.maxSqlChars) };
  });
  const datasets = arr(o.datasets, 'case.datasets', L.maxDatasets).map((d, i) => dataset(d, `case.datasets[${i}]`, blobs.length));
  const seen = new Set<string>();
  for (const d of datasets) {
    if (seen.has(d.name.toLowerCase())) fail('case.datasets', `lists ${d.name} twice`);
    seen.add(d.name.toLowerCase());
  }
  const used = datasets.map((d) => d.data.blob);
  if (new Set(used).size !== used.length || used.length !== blobs.length) fail('case.blobs', 'do not match the datasets');
  const expectations = arr(o.expectations, 'case.expectations', L.maxExpectations).map((e, i) => {
    const bad = invalidExpectation(e);
    if (bad) fail(`case.expectations[${i}]`, bad);
    return JSON.parse(JSON.stringify(e)) as unknown; // a fresh, plain copy
  });
  const rules = arr(o.rules, 'case.rules', L.maxRules).map((v, i) => {
    const x = obj(v, `case.rules[${i}]`, ['name', 'dataset', 'column', 'kind', 'enabled'], ['min', 'max']);
    const rule: QualityRuleInput = {
      name: str(x.name, `case.rules[${i}].name`, 200),
      dataset: name(x.dataset, `case.rules[${i}].dataset`),
      column: name(x.column, `case.rules[${i}].column`),
      kind: oneOf(x.kind, `case.rules[${i}].kind`, ['unique', 'not_null', 'non_negative', 'range'] as const),
      enabled: bool(x.enabled, `case.rules[${i}].enabled`),
      ...(typeof x.min === 'number' && Number.isFinite(x.min) ? { min: x.min } : {}),
      ...(typeof x.max === 'number' && Number.isFinite(x.max) ? { max: x.max } : {}),
    };
    const errors = validateRule(rule);
    if (Object.keys(errors).length) fail(`case.rules[${i}]`, Object.values(errors).join(' '));
    return rule;
  });
  if ((o.mode === 'investigation') !== (o.investigation !== null)) fail('case.investigation', o.mode === 'investigation' ? 'is required for an investigation' : 'is only allowed for an investigation');
  return {
    format: CASE_FORMAT,
    version: CASE_VERSION,
    app: { version: str(app.version, 'case.app.version', 32) },
    engine: { duckdb: str(engine.duckdb, 'case.engine.duckdb', 32), wasm: str(engine.wasm, 'case.engine.wasm', 48) },
    mode: oneOf(o.mode, 'case.mode', ['workspace', 'investigation'] as const),
    title: str(o.title, 'case.title', 200),
    description: str(o.description, 'case.description', L.maxTextChars),
    datasets,
    queries,
    activeQuery: queries.length ? int(o.activeQuery, 'case.activeQuery', 0, queries.length - 1) : int(o.activeQuery, 'case.activeQuery', 0, 0),
    result: o.result === null ? null : result(o.result, 'case.result', queries.length),
    expectations,
    rules,
    investigation: o.investigation === null ? null : investigation(o.investigation, 'case.investigation'),
    blobs,
  };
}
