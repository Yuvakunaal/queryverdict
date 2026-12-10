// The Verdict's summary line and findings list (P-141): notes about what was not analysed are
// shown, and never counted as findings.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { finding } from '../../../src/core/verdict/findings';
import { FindingsBrowser, findingsLine } from '../../../src/features/verdict/Diagnostics';
import { analyzedDraft, failedDraft, ILLUSTRATIVE, ILLUSTRATIVE_WITNESSES, NO_LEFT_FAN_OUT, report, unsupportedFinding } from './fixtures';

const unsupported = () => report(failedDraft('unsupported', [unsupportedFinding(), finding('unsupported', 'unsupported-construct', 'GROUP BY is outside the scope.', { construct: 'GROUP BY' })], 'the query is outside the supported diagnostic scope', []));
const render = (r: ReturnType<typeof report>) => renderToStaticMarkup(createElement(FindingsBrowser, { report: r, current: true })).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('findings line', () => {
  it('says nothing was checked for an unsupported query, whatever the number of notes', () => {
    expect(findingsLine(unsupported())).toBe('Unsupported by Verdict, so nothing was checked.');
  });

  it('counts measurements and violations of an analysed join', () => {
    const r = report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT], ILLUSTRATIVE_WITNESSES));
    const counted = r.findings.filter((f) => ['observed', 'suspicious', 'expectation-violation'].includes(f.category)).length;
    expect(counted).toBeGreaterThan(0);
    expect(findingsLine(r)).toBe(`${counted} findings from deterministic checks`);
  });

  it('does not count an inconclusive note', () => {
    const r = report(failedDraft('inconclusive', [finding('inconclusive', 'input-too-large', 'Over the limit.')], 'validation incomplete', []));
    expect(findingsLine(r)).toBe('No findings: nothing was measured.');
  });
});

describe('findings list', () => {
  it('shows coverage notes under their own heading and leaves them out of All', () => {
    const text = render(unsupported());
    expect(text).toContain('All 0');
    expect(text).toContain('Coverage notes 2');
    expect(text).toContain('No findings.');
    expect(text).toContain('Coverage notes (not findings)');
    expect(text).toContain('GROUP BY is outside the scope.');
  });
});
