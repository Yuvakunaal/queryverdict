// CaseLink case format, version 1 (P-139). A case is a versioned, self-contained snapshot of
// selected workspace contents: datasets (schema only, or an exact Parquet snapshot exported by
// DuckDB), SQL worksheets, optionally the last result, expectations, data quality rules and, for
// an investigation, the sender's reported evidence and the criteria a recipient's independent
// analysis must meet. It never references transient UI state.
//
// Every field is plain JSON except dataset rows, which travel as binary blobs (Parquet bytes)
// after the JSON header in the same container (codec.ts). Exact values in the JSON are strings
// (DuckDB's own text), never JavaScript numbers.

export const CASE_FORMAT = 'queryverdict-case';
export const CASE_VERSION = 1;

export type CaseMode = 'workspace' | 'investigation';

export interface CaseColumn {
  readonly name: string;
  /** DuckDB type name as DuckDB reports it (display and compatibility checks only; never executed). */
  readonly type: string;
}

export type CaseDataKind =
  /** Schema only: `blob` is a zero-row Parquet file carrying the exact column types. */
  | { readonly kind: 'schema'; readonly blob: number }
  | {
      readonly kind: 'rows';
      /** Index into `blobs`: a Parquet file with exactly these columns. */
      readonly blob: number;
      /** Rows in the blob (exact decimal text). */
      readonly rows: string;
      /** Only the first rows of the table were included. */
      readonly limited: boolean;
      /** How the rows were produced from the sender's table. */
      readonly origin: 'snapshot' | 'reduced' | 'redacted' | 'reduced-redacted';
    };

export interface CaseDataset {
  readonly name: string;
  readonly columns: readonly CaseColumn[];
  /** Rows in the sender's table when the case was made (exact decimal text), if known. */
  readonly sourceRows?: string;
  readonly data: CaseDataKind;
}

export interface CaseQuery {
  readonly name: string;
  readonly sql: string;
}

/** The last Run SQL outcome the sender chose to include (reported, not re-run). */
export interface CaseResult {
  readonly query: number;
  readonly sql: string;
  readonly columns: readonly CaseColumn[];
  /** Cell text exactly as shown (null is SQL NULL). */
  readonly rows: readonly (readonly (string | null)[])[];
  /** Rows were cut by a limit on the sender's side. */
  readonly truncated: boolean;
  readonly error?: string;
}

/** A measurement the recipient's analysis must reproduce (exact text comparison). */
export interface CaseCriterion {
  /** Stable key, e.g. `left.multipliedRows`, `output.rows`, `expectation.1`. */
  readonly key: string;
  readonly label: string;
  /** The sender's measured value: exact decimal text or an outcome word. */
  readonly reported: string;
}

export interface CaseInvestigation {
  /** The analysed SQL (one statement). */
  readonly sql: string;
  /** Sender's answer headline, shown as reported evidence. */
  readonly headline: string;
  readonly reportStatus: string;
  /** Reported findings (labels and messages only). */
  readonly findings: readonly { readonly label: string; readonly title: string; readonly message: string }[];
  /** Reported measurements, each comparable on the recipient's side. */
  readonly criteria: readonly CaseCriterion[];
  readonly notes: string;
}

export interface CaseV1 {
  readonly format: typeof CASE_FORMAT;
  readonly version: typeof CASE_VERSION;
  readonly app: { readonly version: string };
  readonly engine: { readonly duckdb: string; readonly wasm: string };
  readonly mode: CaseMode;
  readonly title: string;
  readonly description: string;
  readonly datasets: readonly CaseDataset[];
  readonly queries: readonly CaseQuery[];
  readonly activeQuery: number;
  readonly result: CaseResult | null;
  /** Join expectations (validated with the Verdict expectation validator). */
  readonly expectations: readonly unknown[];
  /** Data quality rules (validated with the rules validator). */
  readonly rules: readonly unknown[];
  readonly investigation: CaseInvestigation | null;
  /** Binary parts after the header: byte length and SHA-256 (corruption check, not authenticity). */
  readonly blobs: readonly { readonly bytes: number; readonly sha256: string }[];
}

/** A decoded case and its binary parts. */
export interface DecodedCase {
  readonly header: CaseV1;
  readonly blobs: readonly Uint8Array[];
  /** Sizes measured while decoding. */
  readonly sizes: { readonly compressed: number; readonly expanded: number };
}
