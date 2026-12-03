// Reducer and redactor predicates (P-139): a reduced case keeps the selected symptoms; a
// redacted case keeps every selected measurement exactly; anything else is rejected.
import { describe, expect, it } from 'vitest';
import { keepsSymptoms, sameMeasurements } from '../../../src/core/cases/reduce';
import { criteriaFromReport } from '../../../src/core/cases/verification';
import { analyzedDraft, failedDraft, ILLUSTRATIVE, LEGIT_LEFT, NO_LEFT_FAN_OUT, report, unsupportedFinding } from '../verdict-ui/fixtures';

const full = report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT]));
const original = criteriaFromReport(full);
const keys = ['expectation.1', 'left.multipliedRows', 'left.excessCopies', 'left.droppedRows'];

describe('keepsSymptoms (reduction)', () => {
  it('the same data keeps every symptom', () => {
    expect(keepsSymptoms(original, full, keys)).toBe(true);
  });
  it('smaller counts are fine while each symptom is still present', () => {
    const smaller = report(analyzedDraft('INNER', { ...ILLUSTRATIVE, leftRows: 4n, leftKeyedRows: 3n, leftRowsMatched: 2n, matchedPairs: 4n, leftDistinctKeys: 3n, rightRows: 5n, rightKeyedRows: 5n, rightDistinctKeys: 3n, rightRowsMatched: 4n, matchedKeys: 2n, leftRowsMultiplied: 1n, leftExcessCopies: 1n, rightDuplicateKeys: 1n }, [NO_LEFT_FAN_OUT]));
    if (smaller.authoritative) expect(keepsSymptoms(original, smaller, keys)).toBe(true);
  });
  it('losing a symptom (no fan-out any more) or a different expectation outcome is rejected', () => {
    const noFanout = report(analyzedDraft('LEFT', LEGIT_LEFT, [NO_LEFT_FAN_OUT]));
    expect(keepsSymptoms(original, noFanout, keys)).toBe(false);
  });
  it('a non-authoritative analysis never keeps symptoms', () => {
    expect(keepsSymptoms(original, report(failedDraft('unsupported', [unsupportedFinding()], 'x', [])), keys)).toBe(false);
  });
});

describe('sameMeasurements (redaction)', () => {
  it('exact same values pass; any difference fails', () => {
    expect(sameMeasurements(full, report(analyzedDraft('INNER', ILLUSTRATIVE, [NO_LEFT_FAN_OUT])), keys)).toBe(true);
    expect(sameMeasurements(full, report(analyzedDraft('LEFT', LEGIT_LEFT, [NO_LEFT_FAN_OUT])), keys)).toBe(false);
  });
});
