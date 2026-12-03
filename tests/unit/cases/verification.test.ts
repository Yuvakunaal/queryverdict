// Independent verification (P-139): reported vs measured, exact text, precise statuses.
import { describe, expect, it } from 'vitest';
import { criteriaFromReport, defaultCriteriaKeys, verify } from '../../../src/core/cases/verification';
import { analyzedDraft, failedDraft, ILLUSTRATIVE, LOSS_ONLY, NO_LEFT_FAN_OUT, report, unsupportedFinding } from '../verdict-ui/fixtures';

const fanout = report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT]));

describe('criteria from an authoritative report', () => {
  it('lists exact measurements and expectation outcomes; defaults select what went wrong', () => {
    const c = criteriaFromReport(fanout);
    const by = Object.fromEntries(c.map((x) => [x.key, x.reported]));
    expect(by['output.rows']).toBe('8');
    expect(by['left.multipliedRows']).toBe('2');
    expect(by['left.excessCopies']).toBe('2');
    expect(by['expectation.1']).toBe('violated');
    const keys = defaultCriteriaKeys(c);
    expect(keys).toEqual(expect.arrayContaining(['output.rows', 'expectation.1', 'left.multipliedRows', 'left.excessCopies']));
    expect(keys).not.toContain('right.excessCopies'); // zero, so not a symptom
  });
  it('a non-authoritative report has no criteria', () => {
    expect(criteriaFromReport(report(failedDraft('unsupported', [unsupportedFinding()], 'x', [])))).toEqual([]);
  });
});

describe('verify', () => {
  const reported = criteriaFromReport(fanout).filter((c) => defaultCriteriaKeys(criteriaFromReport(fanout)).includes(c.key));
  it('not yet verified before any analysis', () => {
    expect(verify(reported, null).status).toBe('not-verified');
  });
  it('reproduced when every criterion has the same exact value', () => {
    const v = verify(reported, report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT])));
    expect(v.status).toBe('reproduced');
    expect(v.checks.every((c) => c.matches)).toBe(true);
  });
  it('partially reproduced when some values differ; not reproduced when none match', () => {
    const partly = verify(reported, report(analyzedDraft('INNER', LOSS_ONLY, [NO_LEFT_FAN_OUT])));
    expect(['partially-reproduced', 'not-reproduced']).toContain(partly.status);
    const n = partly.checks.filter((c) => c.matches).length;
    expect(partly.status).toBe(n === 0 ? 'not-reproduced' : 'partially-reproduced');
    const none = verify([{ key: 'output.rows', label: 'Join output rows', reported: '999' }], fanout);
    expect(none).toMatchObject({ status: 'not-reproduced' });
    expect(none.checks[0]).toMatchObject({ measured: '8', matches: false });
  });
  it('inconclusive when the analysis here is not authoritative, or measured nothing selected', () => {
    expect(verify(reported, report(failedDraft('unsupported', [unsupportedFinding()], 'x', []))).status).toBe('inconclusive');
    expect(verify([{ key: 'expectation.9', label: 'x', reported: 'held' }], fanout).status).toBe('inconclusive');
  });
});
