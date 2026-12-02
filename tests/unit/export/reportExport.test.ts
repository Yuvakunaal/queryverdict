// Report export (Markdown, JSON): privacy defaults, opt-ins, bigint safety and labelling of
// non-authoritative and unsupported reports. Reports are built with the real M08 functions.
import { describe, expect, it } from 'vitest';
import { analyzedDraft, failedDraft, ILLUSTRATIVE, ILLUSTRATIVE_WITNESSES, LEGIT_LEFT, NO_LEFT_FAN_OUT, report, unsupportedFinding } from '../verdict-ui/fixtures';
import { finding } from '../../../src/core/verdict/findings';
import type { VerdictReport } from '../../../src/core/verdict/types';
import { mdCode, reportDocument, reportFilename, reportToJson, reportToMarkdown, stringifyExact } from '../../../src/features/export/reportExport';

const violated = () => report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT], ILLUSTRATIVE_WITNESSES));
const healthy = () => report(analyzedDraft('LEFT', LEGIT_LEFT, []));
const unsupportedReport = () => report(failedDraft('unsupported', [unsupportedFinding()], 'the query is outside the diagnostic scope', [NO_LEFT_FAN_OUT]));

/** Strings that must never appear without an opt-in (from the fixture's SQL and identifiers). */
const SECRETS = ['orders', 'customers', 'customer_id', 'SELECT', 'region', 'aaaaaaaaaaaaaaaa'];

describe('privacy defaults', () => {
  it('leaves out SQL, the hash, names and witness keys by default, and says so', () => {
    const r = violated();
    for (const out of [reportToMarkdown(r), reportToJson(r)]) {
      for (const s of SECRETS) expect(out).not.toContain(s);
      expect(out).not.toContain('102');
      expect(out).not.toContain(r.id);
      expect(out).toContain('the analysed SQL text and its hash');
      expect(out).toContain('witness key values');
    }
    const md = reportToMarkdown(r);
    expect(md).toContain('- SQL text: left out.');
    expect(md).toContain('INNER JOIN of the left table and the right table on 1 key column (INTEGER).');
    expect(md).toContain('- Witness keys: 4 recorded (values left out).');
  });

  it('keeps free-text evidence out by default (it can quote SQL), counting what was left out', () => {
    const doc = reportDocument(unsupportedReport());
    const f = doc.findings.find((x) => x.label === 'Unsupported');
    expect(f?.evidence).toEqual({});
    expect(f?.evidenceLeftOut).toBe(2);
    expect(f?.message).toBeUndefined();
    expect(JSON.stringify(doc)).not.toContain('post-join filter');
  });

  it('replaces the free-text reason in the join-not-checked coverage line', () => {
    const doc = reportDocument(unsupportedReport());
    expect(doc.coverage.notChecked).toContain('join statistics and expectations (reason left out)');
    expect(JSON.stringify(doc)).not.toContain('outside the diagnostic scope)');
  });

  it('drops coverage lines outside the fixed set and counts them', () => {
    const base = healthy();
    const r: VerdictReport = { ...base, coverage: { checked: [...base.coverage.checked, 'table "secret_table" was scanned'], notChecked: base.coverage.notChecked } };
    const doc = reportDocument(r);
    expect(doc.coverage.linesLeftOut).toBe(1);
    expect(JSON.stringify(doc)).not.toContain('secret_table');
    expect(reportToMarkdown(r)).toContain('1 further coverage line is in the app');
  });
});

describe('opt-ins', () => {
  it('adds the SQL in a fence, the hash, names and witness keys when asked', () => {
    const r = violated();
    const md = reportToMarkdown(r, { includeSql: true, includeIdentifiers: true, includeWitnesses: true });
    expect(md).toContain('```sql\nSELECT o.order_id');
    expect(md).toContain('`orders` AS `o` INNER JOIN `customers` AS `c` ON `o.customer_id` = `c.customer_id`');
    expect(md).toContain('| fan-out | 102 | 1 | 2 | 2 |');
    expect(md).toContain('can contain table and column names');
    const doc = JSON.parse(reportToJson(r, { includeSql: true, includeIdentifiers: true, includeWitnesses: true }));
    expect(doc.query.sql).toBe(r.identity.sqlText);
    expect(doc.query.queryHash).toBe(r.identity.queryHash);
    expect(doc.query.inputs[0].relation).toBe('orders');
    expect(doc.join.witnesses[0]).toEqual({ kind: 'fan-out', key: ['102'], leftRows: '1', rightRows: '2', outputRows: '2' });
    expect(doc.leftOut).toEqual(['the report id, catalog ids and the analysis time']);
  });

  it('a SQL fence cannot be closed by backticks in the SQL', () => {
    const base = healthy();
    const r: VerdictReport = { ...base, identity: { ...base.identity, sqlText: 'SELECT 1 -- ```\n# heading' } };
    const md = reportToMarkdown(r, { includeSql: true });
    expect(md).toContain('````sql\nSELECT 1 -- ```\n# heading\n````');
    expect(mdCode('a`b')).toBe('`` a`b ``');
  });
});

describe('content', () => {
  it('includes status, authority, exact join counts, findings, expectations, coverage and the disclaimer', () => {
    const r = violated();
    const md = reportToMarkdown(r);
    expect(md).toContain('**1 expectation violation and 1 suspicious pattern found in these checks.**');
    expect(md).toContain('Evidence: expectation 1, side left, rowsMultiplied 2, excessCopies 2.');
    expect(md).toContain('- Status: `analyzed`');
    expect(md).toContain('- Authority: Authoritative within the supported join-stage checks');
    expect(md).toContain('| Input rows | 8 | 9 |');
    expect(md).toContain('| Extra copies in the output | 2 | 0 |');
    expect(md).toContain('- Output rows: 8.');
    expect(md).toMatch(/\*\*Expectation violation\*\*: the declared no-fan-out expectation does not hold\. Category `expectation-violation`/);
    expect(md).toContain('- 1. no left rows multiplied: **violated**.');
    expect(md).toContain('key frequencies of both inputs (exact counts)');
    expect(md).toContain('whether the query expresses the intended business logic');
    expect(md).toContain('No issues found in these checks is not proof that the query is correct.');
    const doc = JSON.parse(reportToJson(r));
    expect(doc.join.counts.left.rows).toBe('8');
    expect(doc.join.measurements).toBe('validated');
    expect(doc.expectations[0]).toMatchObject({ number: 1, declared: 'no left rows multiplied', outcome: 'violated' });
  });

  it('a healthy authoritative report says "no issues found in these checks", never "pass"', () => {
    const md = reportToMarkdown(healthy());
    expect(md).toContain('No issues found in these checks. See coverage: this is not proof that the query is correct.');
    expect(md.toLowerCase()).not.toMatch(/\bpass(ed|ing)?\b/);
  });

  it('labels a historical report and its outcomes', () => {
    const md = reportToMarkdown(violated(), { current: false, historicalReason: 'query changed' });
    expect(md).toContain('- Report: historical: the query in the editor changed since this analysis.');
    expect(md).toContain('**violated (historical)**');
    expect(md).toContain('now historical');
  });
});

describe('non-authoritative and unsupported labelling', () => {
  it('an unsupported report is labelled unavailable and never as passing', () => {
    const r = unsupportedReport();
    const md = reportToMarkdown(r);
    expect(md).toContain('**Verdict unavailable for this query: it is outside the diagnostic scope, so nothing was measured. This is not a pass.**');
    expect(md).toContain('- Authority: Not authoritative.');
    expect(md).toContain('- 1. no left rows multiplied: **unchecked**.');
    expect(md).not.toMatch(/No issues found in (these checks\. See|the checks that ran)/);
    const doc = JSON.parse(reportToJson(r));
    expect(doc.status.code).toBe('unsupported');
    expect(doc.authority.authoritative).toBe(false);
    expect(doc.authority.reasonsLeftOut).toBeGreaterThan(0);
  });

  it('a partially analysed report says not every check ran and is not authoritative', () => {
    const r = report(analyzedDraft('LEFT', LEGIT_LEFT, [{ kind: 'row-count', min: 1 }, { kind: 'bogus' }]));
    expect(r.authoritative).toBe(false);
    const md = reportToMarkdown(r);
    expect(md).toContain('not every check ran');
    expect(md).toContain('The report is not authoritative.');
    expect(md).not.toContain('No issues found in these checks. See coverage');
  });

  it('an inconclusive report gives no verdict', () => {
    const r = report(failedDraft('inconclusive', [finding('inconclusive', 'invariant-violated', 'x')], 'evidence withdrawn', []));
    expect(reportDocument(r).headline).toMatch(/^Analysis incomplete \(inconclusive\)\. No verdict is given/);
  });
});

describe('exactness', () => {
  it('writes a bigint anywhere as a decimal string', () => {
    expect(stringifyExact({ a: 9007199254740993n })).toBe('{\n  "a": "9007199254740993"\n}');
    const base = healthy();
    const stats = { ...base.join!.stats!, leftRows: 12345678901234567890n as unknown as string };
    const r: VerdictReport = { ...base, join: { ...base.join!, stats } };
    expect(JSON.parse(reportToJson(r)).join.counts.left.rows).toBe('12345678901234567890');
  });

  it('names files by enumerated status only', () => {
    expect(reportFilename(healthy(), 'md')).toBe('queryverdict-report-analyzed.md');
    expect(reportFilename(unsupportedReport(), 'json')).toBe('queryverdict-report-unsupported.json');
  });
});
