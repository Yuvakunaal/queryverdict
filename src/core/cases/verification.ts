// Independent verification of a shared investigation (P-139). The sender's REPORTED evidence and
// the recipient's newly MEASURED evidence are kept apart and compared value by value, as exact
// text (decimal counts, relationship words, expectation outcomes): never display text, never
// screenshots, never JavaScript numbers.
//
// Statuses:
//  - not-verified: no analysis has run on the recipient's side yet.
//  - reproduced: the recipient's analysis is authoritative and every selected criterion has the
//    reported value.
//  - partially-reproduced: authoritative, and some but not all criteria have the reported value.
//  - not-reproduced: authoritative, and no criterion has the reported value.
//  - inconclusive: the recipient's analysis is not authoritative (unsupported, failed, cancelled,
//    stopped at a limit, stale) or measured none of the criteria, so nothing reliable can be said.
// A successful query run is never a reproduction: only Analyze's validated evidence counts.
import type { VerdictReport } from '../verdict/types';
import type { CaseCriterion } from './types';

export type VerificationStatus = 'not-verified' | 'reproduced' | 'partially-reproduced' | 'not-reproduced' | 'inconclusive';

export interface CriterionCheck {
  readonly key: string;
  readonly label: string;
  readonly reported: string;
  /** The recipient's measured value, or null when it was not measured. */
  readonly measured: string | null;
  readonly matches: boolean;
}

export interface Verification {
  readonly status: VerificationStatus;
  readonly checks: readonly CriterionCheck[];
  /** Why the status is what it is, in words. */
  readonly reason: string;
}

const SIDES = ['left', 'right'] as const;

/** Comparable measurements of an authoritative report; empty for any other report. */
export function criteriaFromReport(report: VerdictReport): CaseCriterion[] {
  const j = report.join;
  if (!report.authoritative || !j?.stats || !j.derived) return [];
  const s = j.stats;
  const d = j.derived;
  const out: CaseCriterion[] = [
    { key: 'output.rows', label: 'Join output rows', reported: d.outputRows },
    { key: 'output.matchedPairs', label: 'Matched pairs', reported: s.matchedPairs },
    { key: 'output.relationship', label: 'Whole-input relationship', reported: d.relationship },
  ];
  for (const side of SIDES) {
    const L = side === 'left' ? 'Left' : 'Right';
    out.push(
      { key: `${side}.inputRows`, label: `${L} input rows`, reported: side === 'left' ? s.leftRows : s.rightRows },
      { key: `${side}.nullKeyRows`, label: `${L} NULL-key rows`, reported: side === 'left' ? s.leftNullKeyRows : s.rightNullKeyRows },
      { key: `${side}.duplicateKeys`, label: `${L} duplicate key groups`, reported: side === 'left' ? s.leftDuplicateKeys : s.rightDuplicateKeys },
      { key: `${side}.matchedRows`, label: `${L} rows matched`, reported: side === 'left' ? s.leftRowsMatched : s.rightRowsMatched },
      { key: `${side}.multipliedRows`, label: `${L} rows multiplied`, reported: side === 'left' ? s.leftRowsMultiplied : s.rightRowsMultiplied },
      { key: `${side}.excessCopies`, label: `${L} excess copies`, reported: side === 'left' ? s.leftExcessCopies : s.rightExcessCopies },
      { key: `${side}.droppedRows`, label: `${L} rows dropped`, reported: side === 'left' ? d.leftRowsDropped : d.rightRowsDropped },
    );
  }
  for (const o of report.expectations) {
    out.push({ key: `expectation.${o.index + 1}`, label: `Expectation ${o.index + 1} outcome`, reported: o.outcome });
  }
  return out;
}

/** The criteria a sender selects by default: the ones that describe what went wrong (or held). */
export function defaultCriteriaKeys(criteria: readonly CaseCriterion[]): string[] {
  const nonZero = (k: string) => criteria.find((c) => c.key === k && c.reported !== '0');
  const keys = ['output.rows', ...criteria.filter((c) => c.key.startsWith('expectation.')).map((c) => c.key)];
  for (const side of SIDES) for (const m of ['multipliedRows', 'excessCopies', 'droppedRows', 'nullKeyRows'] as const) if (nonZero(`${side}.${m}`)) keys.push(`${side}.${m}`);
  return keys;
}

/** Compares the reported criteria with what the recipient's report measured. */
export function verify(reported: readonly CaseCriterion[], measuredReport: VerdictReport | null): Verification {
  if (!measuredReport) return { status: 'not-verified', checks: reported.map((c) => ({ ...c, measured: null, matches: false })), reason: 'Not yet verified: analyze the shared query to measure the evidence independently.' };
  const measured = new Map(criteriaFromReport(measuredReport).map((c) => [c.key, c.reported]));
  const checks = reported.map((c): CriterionCheck => {
    const m = measured.get(c.key) ?? null;
    return { key: c.key, label: c.label, reported: c.reported, measured: m, matches: m !== null && m === c.reported };
  });
  if (!measuredReport.authoritative) {
    return { status: 'inconclusive', checks, reason: `Inconclusive: the analysis here is not authoritative (${measuredReport.status}), so it cannot confirm or contradict the reported evidence.` };
  }
  if (!reported.length || checks.every((c) => c.measured === null)) {
    return { status: 'inconclusive', checks, reason: 'Inconclusive: none of the reported measurements were measured here.' };
  }
  const n = checks.filter((c) => c.matches).length;
  if (n === checks.length) return { status: 'reproduced', checks, reason: `Reproduced: all ${checks.length} reported measurements were measured here with the same values.` };
  if (n === 0) return { status: 'not-reproduced', checks, reason: `Not reproduced: none of the ${checks.length} reported measurements has the same value here.` };
  return { status: 'partially-reproduced', checks, reason: `Partially reproduced: ${n} of ${checks.length} reported measurements have the same value here.` };
}
