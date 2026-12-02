// Diagnostic report export (Markdown and JSON) of one VerdictReport. Pure: the caller hands the
// text to downloadText() from a user action.
//
// Privacy follows the copyable summary (src/features/verdict/summary.ts): the document is built
// from an ALLOWLIST. By default it holds fixed sentences, exact counts, enumerated values (status,
// categories, join type, key types, relationship names, expectation kinds) and coverage lines from
// the analyser's fixed set. It leaves out the SQL text and query hash, table, alias and column
// names, witness key values, and free text (finding messages, non-numeric evidence, reasons and
// unrecognised coverage lines), which can quote names, SQL fragments, key values or engine errors.
// Each can be added with an explicit option, and the document says what it left out. It never
// includes the report id, catalog ids or the analysis time. It is not anonymous: the counts and
// outcomes describe the data.
//
// A report that is not authoritative is labelled so, and an unsupported or failed analysis is
// never presented as passing. Counts are exact decimal text; a bigint anywhere becomes a string.
import { RELATIONSHIPS, type ExpectationOutcome, type Finding, type JoinEvidence, type ReportStatus, type VerdictReport } from '../../core/verdict/types';

export const MARKDOWN_MIME = 'text/markdown;charset=utf-8';
export const REPORT_JSON_MIME = 'application/json;charset=utf-8';

export interface ReportExportOptions {
  /** Whether the report is current for the live workspace (from the report store). Default true. */
  readonly current?: boolean;
  /** Why it is historical (the report store's reason); mapped to fixed text. */
  readonly historicalReason?: string;
  /** Add the analysed SQL text and its hash. */
  readonly includeSql?: boolean;
  /** Add table names, aliases, key column names and free-text details (messages, reasons). */
  readonly includeIdentifiers?: boolean;
  /** Add witness key values and their counts. */
  readonly includeWitnesses?: boolean;
}

const HISTORICAL: Readonly<Record<string, string>> = {
  'engine restarted': 'the engine restarted after this analysis',
  'data may have changed': 'the data may have changed since this analysis',
  'query changed': 'the query in the editor changed since this analysis',
  'expectations changed': 'the declared expectations changed since this analysis',
  'session ended': 'the session ended',
  'newer report': 'a newer analysis replaced this report',
};

const STATUS: Readonly<Record<ReportStatus, string>> = {
  analyzed: 'analysed: every supported check ran and was validated',
  'partially-analyzed': 'partly analysed: the join was measured and validated, but some expectations were not checked',
  inconclusive: 'inconclusive: the measurements could not be validated and are withheld',
  unsupported: 'unsupported: the query is outside the diagnostic scope, so nothing was measured',
  'query-failed': 'query failed: the query cannot be parsed, bound or resolved',
  'diagnostic-failed': 'diagnostic failed: a diagnostic step failed (this does not mean the query fails)',
  'budget-exhausted': 'stopped at a limit: the analysis reached a resource or time limit before completing',
  cancelled: 'cancelled before it completed',
  stale: 'stale: the engine or data changed during the analysis',
};

/** Fixed titles by finding code (the summary's wording); anything else gets a neutral title. */
const FINDING: Readonly<Record<string, string>> = {
  'join-cardinality': 'join size measured',
  'left-rows-multiplied': 'left rows appear more than once in the output',
  'right-rows-multiplied': 'right rows appear more than once in the output',
  'unmatched-rows-dropped': 'rows without a match are not in the output',
  'unmatched-left-rows-preserved': 'unmatched left rows are kept with empty right-side columns',
  'null-join-keys': 'rows with a NULL key cannot match',
  'many-to-many-join': 'matched keys are duplicated on both sides',
  'loss-and-fan-out': 'rows are lost and duplicated on the same side',
  'relationship-violated': 'the declared relationship does not hold',
  'no-row-loss-violated': 'the declared no-row-loss expectation does not hold',
  'no-fan-out-violated': 'the declared no-fan-out expectation does not hold',
  'row-count-violated': 'the declared row-count range does not hold',
  'expectation-unchecked': 'an expectation was not checked',
  'analysis-cancelled': 'the analysis was cancelled',
  'deadline-reached': 'the analysis reached its time limit',
  'stale-analysis': 'the analysis is stale',
  'analysis-failed': 'the analysis did not complete',
  'budget-exhausted': 'a resource limit stopped part of the analysis',
  'diagnostic-failed': 'a diagnostic statement failed',
  'parser-output': 'the parser output could not be read',
  'parser-not-qualified': 'the SQL parser is not qualified for this engine version',
  'transaction-unavailable': 'a user transaction was open',
  'syntax-error': 'the query cannot be parsed',
  'not-a-select': 'the statement is not a single SELECT',
  'unsupported-construct': 'the query uses a construct outside the diagnostic scope',
  'unsupported-relation': 'an input is not a stable managed table',
  'unsupported-key': 'the join keys are outside the supported scope',
  'bind-failed': 'the query cannot be bound',
  'key-resolution': 'the join keys cannot be resolved',
  'input-too-large': 'an input is over the row limit',
  'grouping-over-budget': 'the estimated grouping state is over the budget',
  'invariant-violated': 'the statistics failed their invariants',
  'semantic-mismatch': "the key statistics disagree with the engine's own join",
  'witness-mismatch': 'witness recounts disagree with the key statistics',
  'snapshot-inconsistent': 'the input data changed during the analysis',
};

/** Coverage lines the analyser writes from fixed sentences and integers (src/core/verdict/service.ts). */
const SAFE_COVERAGE: readonly RegExp[] = [
  /^query shape \(one INNER or LEFT join of two named tables on column equalities\)$/,
  /^the query binds \(it was not executed\)$/,
  /^both inputs are stable managed tables \(current schema or temporary, unambiguous, no generated columns\)$/,
  /^join keys: \d+ same-type integer column pair\(s\)$/,
  /^input sizes \(\d+ and \d+ rows\) and estimated grouping state, before any grouping$/,
  /^key frequencies of both inputs \(exact counts\)$/,
  /^mathematical invariants of the statistics$/,
  /^matched rows recounted with the query's own join condition \(SEMI JOIN\)$/,
  /^output rows confirmed by an executed count of the join$/,
  /^\d+ witness key\(s\) re-counted on both inputs and through the join$/,
  /^the same input snapshot at the start and the end \(key-multiset fingerprints and table identities\)$/,
  /^\d+ of \d+ expectation\(s\) evaluated$/,
  /^whether the query expresses the intended business logic$/,
  /^whether the query executes \(it was bound, not run; probes count rows and never evaluate the SELECT list\)$/,
  /^aggregate inflation, metric preservation and grain \(outside the P0 diagnostic scope\)$/,
  /^every check \(the analysis was interrupted, stale or failed\)$/,
];
/** "join statistics and expectations (<reason>)": the reason is free text, so it is replaced. */
const JOIN_NOT_CHECKED = /^join statistics and expectations \(.*\)$/s;

const KEY_TYPES = /^(U?(TINY|SMALL|BIG|HUGE)?INT(EGER)?)$/;
const ENUM_VALUES = new Set<string>([...RELATIONSHIPS, 'no-matches', 'left', 'right', 'INNER', 'LEFT', 'none']);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const text = (v: unknown): string => (typeof v === 'bigint' ? v.toString() : typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
/** Exact integer text, or "?" when the value is not an integer (never a guess). */
const exact = (v: unknown): string => {
  const s = text(v);
  return /^-?\d+$/.test(s) ? s : '?';
};
const oneLine = (s: string) => s.replace(/[\r\n\u2028\u2029]+/g, ' ');

/** A declared expectation in fixed words; anything not well-formed is not echoed. */
export function describeExpectation(e: unknown): string {
  const x = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
  const side = x.side === 'left' || x.side === 'right' ? x.side : null;
  switch (x.kind) {
    case 'relationship':
      return typeof x.expected === 'string' && (RELATIONSHIPS as readonly string[]).includes(x.expected) ? `relationship is ${x.expected}` : 'relationship (not a valid declaration)';
    case 'no-row-loss':
      return side ? `no ${side} rows lost` : 'no row loss (not a valid declaration)';
    case 'no-fan-out':
      return side ? `no ${side} rows multiplied` : 'no fan-out (not a valid declaration)';
    case 'row-count': {
      const min = isInt(x.min) ? x.min : null;
      const max = isInt(x.max) ? x.max : null;
      if ((x.min !== undefined && min === null) || (x.max !== undefined && max === null) || (min === null && max === null)) return 'row count (not a valid declaration)';
      return `output rows ${min !== null && max !== null ? `between ${min} and ${max}` : min !== null ? `at least ${min}` : `at most ${max}`}`;
    }
    default:
      return 'an expectation of an unsupported kind';
  }
}

// ---------------------------------------------------------------------------------------------
// The document model: what both formats contain.

export interface ReportDocument {
  readonly format: 'QueryVerdict diagnostic report';
  /** One sentence that never presents an unsupported, failed or non-authoritative report as passing. */
  readonly headline: string;
  readonly report: { readonly current: boolean; readonly historical?: string };
  readonly status: { readonly code: ReportStatus | 'unknown'; readonly text: string };
  readonly authority: { readonly authoritative: boolean; readonly text: string; readonly reasons?: readonly string[]; readonly reasonsLeftOut?: number };
  readonly engine?: { readonly duckdb: string; readonly package: string };
  readonly query: {
    readonly sql?: string;
    readonly queryHash?: string;
    readonly inputCount: number;
    readonly inputs: readonly { readonly position: number; readonly relation?: string; readonly origin: string; readonly temporary: boolean }[];
  };
  readonly join: null | {
    readonly type: string;
    readonly keyColumns: number;
    readonly keyTypes: readonly string[];
    readonly left?: { readonly name: string; readonly ref: string };
    readonly right?: { readonly name: string; readonly ref: string };
    readonly keys?: readonly { readonly left: string; readonly right: string }[];
    /** 'validated' (authoritative evidence), 'limited' (measured, not every check completed), 'withheld'. */
    readonly measurements: 'validated' | 'limited' | 'withheld';
    readonly counts?: {
      readonly outputRows: string;
      readonly left: Readonly<Record<string, string>>;
      readonly right: Readonly<Record<string, string>>;
      readonly matchedKeys: string;
      readonly matchedPairs: string;
      readonly relationship: string;
      readonly matchedRelationship: string;
    };
    readonly validation: { readonly invariants: string; readonly semiJoin: string; readonly executedCount: string; readonly witnesses: string; readonly snapshot: string };
    readonly witnessCount: number;
    readonly witnesses?: readonly { readonly kind: string; readonly key: readonly string[]; readonly leftRows: string; readonly rightRows: string; readonly outputRows: string }[];
  };
  readonly findings: readonly {
    readonly category: string;
    readonly label: string;
    readonly severity: string;
    readonly confidence: string;
    readonly code: string;
    readonly title: string;
    readonly evidence: Readonly<Record<string, string>>;
    readonly evidenceLeftOut?: number;
    readonly message?: string;
  }[];
  readonly expectations: readonly {
    readonly number: number;
    readonly declared: string;
    readonly outcome: string;
    readonly evidence: Readonly<Record<string, string>>;
    readonly reason?: string;
  }[];
  readonly coverage: { readonly checked: readonly string[]; readonly notChecked: readonly string[]; readonly linesLeftOut: number };
  readonly disclaimer: string;
  /** What this document leaves out, in words. Empty when everything optional is included. */
  readonly leftOut: readonly string[];
  readonly privacyNote: string;
}

const rel = (r: unknown) => {
  const s = text(r);
  return (RELATIONSHIPS as readonly string[]).includes(s) || s === 'no-matches' ? s : 'unknown';
};

function headline(r: VerdictReport): string {
  const s = r.status;
  if (s === 'unsupported') return 'Verdict unavailable for this query: it is outside the diagnostic scope, so nothing was measured. This is not a pass.';
  if (s === 'query-failed') return 'Verdict unavailable: the query cannot be parsed, bound or resolved. This is not a pass.';
  if (s !== 'analyzed' && s !== 'partially-analyzed') return `Analysis incomplete (${STATUS[s]?.split(':')[0] ?? 'unknown status'}). No verdict is given and nothing here is a pass.`;
  const violations = r.findings.filter((f) => f.category === 'expectation-violation').length;
  const suspicious = r.findings.filter((f) => f.category === 'suspicious').length;
  const parts: string[] = [];
  if (violations) parts.push(`${violations} expectation ${violations === 1 ? 'violation' : 'violations'}`);
  if (suspicious) parts.push(`${suspicious} suspicious ${suspicious === 1 ? 'pattern' : 'patterns'}`);
  const auth = r.authoritative ? '' : ' The report is not authoritative.';
  if (parts.length) return `${parts.join(' and ')} found in these checks.${auth}`;
  return r.authoritative
    ? 'No issues found in these checks. See coverage: this is not proof that the query is correct.'
    : `No issues found in the checks that ran, but not every check ran (for example, unchecked expectations).${auth}`;
}

function evidenceOf(ev: Readonly<Record<string, string>> | undefined, free: boolean): { evidence: Record<string, string>; leftOut: number } {
  const evidence: Record<string, string> = {};
  let leftOut = 0;
  for (const [k, v] of Object.entries(ev ?? {})) {
    const s = text(v);
    // A finding's `index` is the 0-based expectation index; the document numbers expectations from 1.
    if (k === 'index' && /^\d+$/.test(s)) evidence.expectation = String(Number(s) + 1);
    else if (/^-?\d+$/.test(s) || ENUM_VALUES.has(s)) evidence[k] = s;
    else if (free) evidence[k] = oneLine(s);
    else leftOut++;
  }
  return { evidence, leftOut };
}

function joinDoc(join: JoinEvidence, report: VerdictReport, o: ReportExportOptions): NonNullable<ReportDocument['join']> {
  const ids = o.includeIdentifiers === true;
  const s = join.stats;
  const d = join.derived;
  const side = (p: 'left' | 'right'): Record<string, string> => {
    if (!s || !d) return {};
    const st = s as unknown as Record<string, unknown>;
    const dv = d as unknown as Record<string, unknown>;
    const out: Record<string, string> = {
      rows: exact(st[`${p}Rows`]),
      nullKeyRows: exact(st[`${p}NullKeyRows`]),
      distinctKeys: exact(st[`${p}DistinctKeys`]),
      duplicateKeys: exact(st[`${p}DuplicateKeys`]),
      maxMultiplicity: exact(st[`${p}MaxMultiplicity`]),
      rowsMatched: exact(st[`${p}RowsMatched`]),
      rowsMultiplied: exact(st[`${p}RowsMultiplied`]),
      excessCopies: exact(st[`${p}ExcessCopies`]),
      unmatchedRows: exact(dv[`${p}UnmatchedRows`]),
      rowsDropped: exact(dv[`${p}RowsDropped`]),
    };
    if (p === 'left') out.rowsPreserved = exact(dv.leftRowsPreserved);
    return out;
  };
  const measured = !!(s && d);
  return {
    type: join.type === 'INNER' || join.type === 'LEFT' ? join.type : 'unknown',
    keyColumns: join.keys.length,
    keyTypes: [...new Set(join.keys.map((k) => (KEY_TYPES.test(k.type) ? k.type : 'integer')))],
    ...(ids
      ? {
          left: { name: join.left.name, ref: join.left.ref },
          right: { name: join.right.name, ref: join.right.ref },
          keys: join.keys.map((k) => ({ left: k.left, right: k.right })),
        }
      : {}),
    measurements: !measured ? 'withheld' : report.authoritative || report.status === 'partially-analyzed' ? 'validated' : 'limited',
    ...(measured && d && s
      ? {
          counts: {
            outputRows: exact(d.outputRows),
            left: side('left'),
            right: side('right'),
            matchedKeys: exact(s.matchedKeys),
            matchedPairs: exact(s.matchedPairs),
            relationship: rel(d.relationship),
            matchedRelationship: rel(d.matchedRelationship),
          },
        }
      : {}),
    validation: {
      invariants: text(join.validation.invariants),
      semiJoin: text(join.validation.semiJoin),
      executedCount: text(join.validation.executedCount),
      witnesses: text(join.validation.witnesses),
      snapshot: text(join.validation.snapshot),
    },
    witnessCount: join.witnesses.length,
    ...(o.includeWitnesses
      ? { witnesses: join.witnesses.map((w) => ({ kind: text(w.kind), key: w.key.map(exact), leftRows: exact(w.leftRows), rightRows: exact(w.rightRows), outputRows: exact(w.outputRows) })) }
      : {}),
  };
}

/** The allowlisted document both formats render. Pure. */
export function reportDocument(report: VerdictReport, o: ReportExportOptions = {}): ReportDocument {
  const ids = o.includeIdentifiers === true;
  const current = o.current !== false;
  const historical = current ? undefined : (HISTORICAL[o.historicalReason ?? ''] ?? 'the workspace changed since this analysis');
  const status = STATUS[report.status] ? report.status : 'unknown';
  const authorityText = report.authoritative
    ? current
      ? 'Authoritative within the supported join-stage checks, for the analysed snapshot of the data.'
      : 'Authoritative when it was produced, within the supported join-stage checks; now historical.'
    : 'Not authoritative. Its values are not a validated answer.';
  const reasons = report.nonAuthoritativeReasons;

  const findings = report.findings.map((f: Finding) => {
    const ev = evidenceOf(f.evidence, ids);
    return {
      category: text(f.category),
      label: text(f.label),
      severity: text(f.severity),
      confidence: text(f.confidence),
      code: FINDING[f.code] ? f.code : 'other',
      title: FINDING[f.code] ?? 'another finding (details are in the app)',
      evidence: ev.evidence,
      ...(ev.leftOut ? { evidenceLeftOut: ev.leftOut } : {}),
      ...(ids ? { message: oneLine(text(f.message)) } : {}),
    };
  });

  const expectations = report.expectations.map((x: ExpectationOutcome) => {
    const outcome = x.outcome === 'held' || x.outcome === 'violated' || x.outcome === 'unchecked' ? x.outcome : 'unknown';
    return {
      number: (isInt(x.index) ? x.index : 0) + 1,
      declared: describeExpectation(x.expectation),
      outcome: !current && outcome !== 'unchecked' ? `${outcome} (historical)` : outcome,
      evidence: evidenceOf(x.evidence, ids).evidence,
      ...(ids && x.reason ? { reason: oneLine(x.reason) } : {}),
    };
  });

  let linesLeftOut = 0;
  const safe = (line: string): string | null => {
    if (ids) return oneLine(line);
    if (SAFE_COVERAGE.some((r) => r.test(line))) return line;
    if (JOIN_NOT_CHECKED.test(line)) return 'join statistics and expectations (reason left out)';
    linesLeftOut++;
    return null;
  };
  const checked = report.coverage.checked.map(safe).filter((l): l is string => l !== null);
  const notChecked = report.coverage.notChecked.map(safe).filter((l): l is string => l !== null);

  const leftOut = [
    !o.includeSql && 'the analysed SQL text and its hash',
    !ids && 'table, alias and column names, finding messages, non-numeric evidence, reasons and unrecognised coverage lines (they can quote names, SQL or key values)',
    !o.includeWitnesses && 'witness key values',
    'the report id, catalog ids and the analysis time',
  ].filter((x): x is string => typeof x === 'string');

  const privacy = [
    o.includeSql ? 'The analysed SQL is included as written, so it can contain table and column names and literal values.' : '',
    'The counts and outcomes describe the data; this report is not anonymous.',
  ].filter(Boolean);

  return {
    format: 'QueryVerdict diagnostic report',
    headline: headline(report),
    report: historical ? { current, historical } : { current },
    status: { code: status, text: STATUS[report.status] ?? 'unknown' },
    authority: {
      authoritative: report.authoritative === true,
      text: authorityText,
      ...(reasons.length ? (ids ? { reasons: reasons.map((r) => oneLine(text(r))) } : { reasonsLeftOut: reasons.length }) : {}),
    },
    ...(report.replay ? { engine: { duckdb: text(report.replay.engine.duckdb), package: text(report.replay.engine.package) } } : {}),
    query: {
      ...(o.includeSql ? { sql: report.identity.sqlText, queryHash: text(report.identity.queryHash) } : {}),
      inputCount: report.identity.inputs.length,
      inputs: report.identity.inputs.map((i, k) => ({ position: k + 1, ...(ids ? { relation: i.relation } : {}), origin: text(i.origin), temporary: i.temporary === true })),
    },
    join: report.join ? joinDoc(report.join, report, o) : null,
    findings,
    expectations,
    coverage: { checked, notChecked, linesLeftOut },
    disclaimer: text(report.disclaimer),
    leftOut,
    privacyNote: privacy.join(' '),
  };
}

// ---------------------------------------------------------------------------------------------
// Rendering.

/** JSON with any bigint written as a decimal string (JSON.stringify throws on bigint otherwise). */
export function stringifyExact(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? x.toString() : x), 2);
}

/** The report as JSON (the allowlisted document; same privacy defaults as Markdown). */
export function reportToJson(report: VerdictReport, opts: ReportExportOptions = {}): string {
  return `${stringifyExact(reportDocument(report, opts))}\n`;
}

/** Markdown-escapes free text (one line). */
export function mdText(s: string): string {
  return oneLine(s).replace(/[\\`*_[\]<>|~]/g, (c) => `\\${c}`);
}
/** Inline code that cannot be broken out of by backticks in the value. */
export function mdCode(s: string): string {
  const v = oneLine(s);
  const run = Math.max(0, ...(v.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(run + 1);
  return `${fence}${run || v.startsWith('`') || v.endsWith('`') ? ` ${v} ` : v}${fence}`;
}
function mdFence(s: string, lang: string): string[] {
  const run = Math.max(0, ...(s.match(/`+/g) ?? []).map((m) => m.length));
  const fence = '`'.repeat(Math.max(3, run + 1));
  return [`${fence}${lang}`, ...s.split(/\r\n|[\r\n\u2028\u2029]/), fence];
}

const LABEL: Readonly<Record<string, string>> = {
  rows: 'Input rows',
  nullKeyRows: 'Rows with a NULL key',
  distinctKeys: 'Distinct keys',
  duplicateKeys: 'Duplicated keys',
  maxMultiplicity: 'Largest key multiplicity',
  rowsMatched: 'Rows matched',
  rowsMultiplied: 'Rows that appear more than once',
  excessCopies: 'Extra copies in the output',
  unmatchedRows: 'Rows without a match',
  rowsDropped: 'Unmatched rows not in the output',
  rowsPreserved: 'Unmatched rows kept with empty columns',
};

/** The report as Markdown. Pure. */
export function reportToMarkdown(report: VerdictReport, opts: ReportExportOptions = {}): string {
  const d = reportDocument(report, opts);
  const L: string[] = ['# QueryVerdict diagnostic report', '', `**${mdText(d.headline)}**`, ''];
  L.push(d.report.historical ? `- Report: historical: ${d.report.historical}. It describes an earlier state, not the current workspace.` : '- Report: current.');
  L.push(`- Status: ${mdCode(d.status.code)} (${d.status.text}).`);
  L.push(`- Authority: ${d.authority.text}`);
  if (d.authority.reasons) for (const r of d.authority.reasons) L.push(`  - ${mdText(r)}`);
  else if (d.authority.reasonsLeftOut) L.push(`  - ${d.authority.reasonsLeftOut} ${d.authority.reasonsLeftOut === 1 ? 'reason is' : 'reasons are'} recorded in the app (left out here: free text).`);
  if (d.engine) L.push(`- Engine: DuckDB ${mdText(d.engine.duckdb)} (duckdb-wasm ${mdText(d.engine.package)}), in the browser tab.`);

  L.push('', '## Query', '');
  if (d.query.sql !== undefined) {
    L.push('Analysed SQL (as written: it can contain table and column names and literal values):', '', ...mdFence(d.query.sql, 'sql'), '');
    L.push(`- Query hash: ${mdCode(d.query.queryHash ?? '')}`);
  } else {
    L.push('- SQL text: left out.');
  }
  L.push(`- Inputs: ${d.query.inputCount} ${d.query.inputCount === 1 ? 'table' : 'tables'}.`);
  for (const i of d.query.inputs) L.push(`  ${i.position}. ${i.relation !== undefined ? `${mdCode(i.relation)}, ` : ''}origin ${mdText(i.origin)}${i.temporary ? ', temporary' : ''}`);

  L.push('', '## Join evidence', '');
  const j = d.join;
  if (!j) {
    L.push('No join was measured.');
  } else {
    if (j.left && j.right && j.keys) {
      const side = (r: { name: string; ref: string }) => (r.ref.toLowerCase() !== r.name.toLowerCase() ? `${mdCode(r.name)} AS ${mdCode(r.ref)}` : mdCode(r.name));
      L.push(`- Join: ${side(j.left)} ${j.type} JOIN ${side(j.right)} ON ${j.keys.map((k) => `${mdCode(`${j.left?.ref}.${k.left}`)} = ${mdCode(`${j.right?.ref}.${k.right}`)}`).join(' AND ')} (${j.keyTypes.join(', ')}).`);
    } else {
      L.push(`- Join: ${j.type} JOIN of the left table and the right table on ${j.keyColumns} key ${j.keyColumns === 1 ? 'column' : 'columns'} (${j.keyTypes.join(', ')}).`);
    }
    L.push(
      `- Measurements: ${j.measurements === 'validated' ? 'validated exact counts' : j.measurements === 'limited' ? 'exact counts, but not every validation check completed (limited evidence)' : 'withheld (none were validated in this run)'}${d.report.historical ? ', historical' : ''}.`,
    );
    if (j.counts) {
      const c = j.counts;
      L.push('', '| Count | Left table | Right table |', '| --- | ---: | ---: |');
      for (const k of Object.keys(LABEL)) L.push(`| ${LABEL[k]} | ${c.left[k] ?? 'n/a'} | ${c.right[k] ?? 'n/a'} |`);
      L.push('', `- Output rows: ${c.outputRows}.`, `- Matched keys: ${c.matchedKeys}; matched pairs: ${c.matchedPairs}.`);
      L.push(`- Relationship: ${c.relationship} by key uniqueness; ${c.matchedRelationship === 'no-matches' ? 'no keys matched' : `${c.matchedRelationship} among matched keys`}.`);
    }
    const v = j.validation;
    L.push(`- Validation: invariants ${mdText(v.invariants)}; semi-join recount ${mdText(v.semiJoin)}; executed count ${mdText(v.executedCount)}; witnesses ${mdText(v.witnesses)}; snapshot ${mdText(v.snapshot)}.`);
    if (j.witnesses) {
      L.push('', `### Witness keys (at most five per kind)`, '');
      if (!j.witnesses.length) L.push('None.');
      else {
        L.push('| Kind | Key | Left rows | Right rows | Output rows |', '| --- | --- | ---: | ---: | ---: |');
        for (const w of j.witnesses) L.push(`| ${mdText(w.kind)} | ${w.key.join(', ')} | ${w.leftRows} | ${w.rightRows} | ${w.outputRows} |`);
      }
    } else if (j.witnessCount) {
      L.push(`- Witness keys: ${j.witnessCount} recorded (values left out).`);
    }
  }

  L.push('', '## Findings', '');
  if (!d.findings.length) L.push('None recorded. This is not proof that the query is correct.');
  for (const f of d.findings) {
    const ev = Object.entries(f.evidence).map(([k, v]) => `${k} ${mdText(v)}`);
    L.push(`- **${mdText(f.label)}**: ${mdText(f.title)}. Category ${mdCode(f.category)}, confidence ${mdText(f.confidence)}.${ev.length ? ` Evidence: ${ev.join(', ')}.` : ''}${f.evidenceLeftOut ? ` (${f.evidenceLeftOut} non-numeric evidence ${f.evidenceLeftOut === 1 ? 'value' : 'values'} left out.)` : ''}`);
    if (f.message !== undefined) L.push(`  - ${mdText(f.message)}`);
  }

  L.push('', '## Expectations', '');
  if (!d.expectations.length) L.push('None declared.');
  for (const x of d.expectations) {
    const ev = Object.entries(x.evidence).map(([k, v]) => `${k} ${mdText(v)}`);
    L.push(`- ${x.number}. ${mdText(x.declared)}: **${mdText(x.outcome)}**.${ev.length ? ` Evidence: ${ev.join(', ')}.` : ''}${x.reason ? ` Reason: ${mdText(x.reason)}` : ''}`);
  }

  L.push('', '## Coverage', '', '### Checked', '');
  if (!d.coverage.checked.length) L.push('Nothing was checked.');
  for (const c of d.coverage.checked) L.push(`- ${mdText(c)}`);
  L.push('', '### Not checked', '');
  for (const c of d.coverage.notChecked) L.push(`- ${mdText(c)}`);
  if (d.coverage.linesLeftOut) L.push('', `${d.coverage.linesLeftOut} further coverage ${d.coverage.linesLeftOut === 1 ? 'line is' : 'lines are'} in the app (left out here: free text).`);

  L.push('', '## Disclaimer', '', mdText(d.disclaimer));
  L.push('', '## What this report leaves out', '');
  for (const x of d.leftOut) L.push(`- ${x}`);
  L.push('', d.privacyNote);
  return `${L.join('\n')}\n`;
}

/** `queryverdict-report-<status>.<ext>` (the status is an enumerated value). */
export function reportFilename(report: VerdictReport, ext: 'md' | 'json'): string {
  const s = STATUS[report.status] ? report.status : 'unknown';
  return `queryverdict-report-${s}.${ext}`;
}
