// Query checks (P-140): whole-query measurements that sit beside the single-join Verdict. Every
// number is counted by DuckDB itself by re-running pieces of the user's own parse tree; nothing
// is estimated. Findings follow AGENTS.md §8: they are observations or suspicious patterns, never
// confirmed issues (no requirement is declared here), and "no finding" is never a pass: the report
// always lists what was and was not checked.
import type { DataEpoch, Generation } from '../engine/types';

export type CheckCategory = 'suspicious' | 'observed';

/** Exact engine text; null is SQL NULL. */
export type CellValue = string | null;

export interface Table {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly CellValue[])[];
  /** Exact number of rows the table is a sample of, when known. */
  readonly total?: string;
  readonly note?: string;
}

export interface CheckFinding {
  readonly code: string;
  readonly category: CheckCategory;
  readonly title: string;
  readonly detail: string;
  /** What usually fixes it, phrased as a suggestion. */
  readonly suggestion?: string;
  readonly evidence?: Table;
  /** The row-flow step the finding was measured on. */
  readonly step: string | null;
}

export type StepKind = 'source' | 'join' | 'where' | 'group' | 'having' | 'qualify' | 'distinct' | 'union' | 'limit' | 'result';

export interface Sample extends Table {
  readonly id: string;
  readonly label: string;
}

export interface FlowStep {
  readonly id: string;
  /** "Main query", "WITH recent", "Derived table x". */
  readonly scope: string;
  readonly kind: StepKind;
  /** "SCAN orders", "LEFT JOIN", "WHERE" … */
  readonly label: string;
  /** The step's own SQL fragment, in words or as rendered by the engine. */
  readonly detail: string;
  /** Rows entering (null for sources). Exact decimal text. */
  readonly rowsIn: string | null;
  readonly rowsOut: string;
  /** Join steps: the right input's rows. */
  readonly rightRows?: string;
  readonly samples: readonly Sample[];
  /**
   * The steps whose output rows this step reads, as the analysis built them (empty: reads a table,
   * or the step it reads was not measured). Drawn as the row journey's connections.
   */
  readonly inputs?: readonly string[];
}

export type ChecksStatus =
  | 'checked'
  /** Some parts could not be checked (listed in notChecked). */
  | 'partial'
  /** Nothing could be measured. */
  | 'unsupported';

export interface ChecksReport {
  readonly id: string;
  readonly sqlText: string;
  readonly status: ChecksStatus;
  /** Why the status is `unsupported`. */
  readonly reason?: string;
  readonly steps: readonly FlowStep[];
  readonly findings: readonly CheckFinding[];
  readonly checked: readonly string[];
  readonly notChecked: readonly string[];
  /** The result's rows, when counted. */
  readonly resultRows: string | null;
  readonly stamp: { readonly generation: Generation | null; readonly epoch: DataEpoch };
  /** Diagnostic statements sent to the engine. */
  readonly statements: number;
}

export const CHECKS_DISCLAIMER =
  'Query checks count rows at each step of your query. They cannot know what you meant: treat every finding as something to look at, and no finding as “nothing suspicious was measured by these checks”, not as proof the result is right.';
