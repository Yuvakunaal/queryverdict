// Transactional CSV/TSV/JSON/NDJSON/Parquet import into DuckDB-managed tables (docs/ARCHITECTURE.md §10.2–§10.3,
// P-046, P-047). One engine operation per file, through the session queue and lease (M02):
//   checking  → admission already passed; file readable; name resolved against the live catalog
//   reading   → file registered under /qv-local/ (session drops it if the operation ends early),
//               own transaction (refused, untouched, when a user transaction is open), CREATE TABLE … AS SELECT * FROM read_*
//   committing→ COMMIT; the deferred ROLLBACK is forgotten; the file is unregistered
// Any failure or cancellation before COMMIT leaves no table (ROLLBACK) and no registered file.
// File names never reach SQL: the virtual path is a random id and the relation name is quoted.
import { ImportError, RefusedError } from '../util/errors';
import { beginOwnTransaction } from './transaction';
import { createStore, type Store } from '../util/store';
import type { EngineSession } from '../engine/session';
import type { DataEpoch, Generation, Lease, OperationBounds, OperationHandle, OperationResult } from '../engine/types';
import { LOCAL_FILE_DIR, sqlString } from '../engine/lockdown';
import type { ReleaseProfile } from '../profile/profile';
import { admit, isReadable } from './admission';
import { invalidRequestedName, normaliseName, quoteIdent, resolveName } from './naming';
import type { DatasetEntry, DatasetFormat, FileOrigin, ImportOptions, ImportProgress, ImportRequest, Importer, PastedDelimiter, TrackedImport } from './types';

/**
 * CSV options (P-047, evidence in DECISIONS): explicit comma dialect with a header and no
 * auto-detected skipped rows (the sniffer otherwise skipped "inconsistent" leading rows and
 * silently misparsed a ragged file); strict parsing (malformed quotes and wrong column counts
 * fail instead of being repaired); "" stays an empty string while an empty field is NULL; and no
 * DOUBLE type candidate, so large integers and decimals are never silently rounded (they stay
 * exact VARCHAR text unless they fit BIGINT).
 */
const delimitedOptions = (delim: string) =>
  `header = true, delim = '${delim}', quote = '"', escape = '"', skip = 0, allow_quoted_nulls = false, strict_mode = true, ` +
  "null_padding = false, ignore_errors = false, auto_type_candidates = ['BOOLEAN', 'BIGINT', 'DATE', 'TIMESTAMP', 'TIME', 'VARCHAR']";

export const CSV_OPTIONS = delimitedOptions(',');

/**
 * TSV: the same strict policy as CSV (P-047/P-068), with a tab delimiter. The SQL literal holds a
 * real tab character (U+0009), so nothing depends on how DuckDB interprets a "\t" escape.
 * Fields may still be quoted with '"' (a tab, newline or quote inside a field needs quoting,
 * with "" for a literal quote); an unterminated quote or a wrong column count fails the import.
 */
export const TSV_OPTIONS = delimitedOptions('\t');

/**
 * v1.1.0, pasted data: semicolon- and pipe-separated text. The smallest safe extension is an
 * optional separator on a 'csv' import (ImportRequest.delimiter): the same strict option set with
 * only `delim` changed, so the text is read by the engine exactly as pasted and never rewritten
 * by a hand-written converter. Only these two characters are accepted (they are interpolated into
 * the SQL literal, so anything else is refused before it gets there).
 */
export const isPastedDelimiter = (d: unknown): d is PastedDelimiter => d === ';' || d === '|';
export const delimiterOptions = (delimiter: PastedDelimiter) => {
  if (!isPastedDelimiter(delimiter)) throw new RangeError('Unsupported separator.');
  return delimitedOptions(delimiter);
};

/**
 * JSON and NDJSON (DuckDB v1.5.4 read_json; source: extension/json at tag v1.5.4):
 * - `format` is explicit ('array' for .json, 'newline_delimited' for .ndjson/.jsonl), so a file
 *   is never re-interpreted in another layout; `records = 'true'` requires every top-level value
 *   to be an object (keys become columns; a missing key is NULL; anything else fails the bind).
 * - `sample_size = -1` detects types from every value, not the first 20,480, so no value later
 *   in the file can fail (or be nulled) against a type guessed from a prefix.
 * - `maximum_depth = -1`: nested objects become STRUCT and arrays LIST, at every depth.
 * - `map_inference_threshold = -1` turns off MAP inference (which also gates the
 *   field_appearance_threshold rule), so objects are always STRUCTs with every key that appears.
 * - `convert_strings_to_integers = false`: JSON strings stay strings (except the engine's
 *   DATE/TIME/TIMESTAMP/UUID detection of string values, like CSV's DATE/TIMESTAMP/TIME candidates);
 *   "00123" stays text.
 * - `ignore_errors = false`: malformed JSON fails the import; no row is dropped.
 *
 * PRECISION (cannot be prevented with read_json options in v1.5.4; disclose in the UI):
 * - Integers that fit 64 bits are exact: BIGINT, or HUGEINT when a value exceeds the signed
 *   64-bit range (and possibly when negative and non-negative values meet: the engine's numeric
 *   merge rule reads that way; the e2e test accepts either type). The values are exact either way.
 * - A number with a fraction or exponent (12.5, 1e3) is parsed as an IEEE-754 double: the column
 *   is DOUBLE and keeps about 15–17 significant digits (12345678901234567.89 →
 *   1.2345678901234568e+16). The parser has no exact-decimal mode for such numbers.
 * - An integer beyond the 64-bit unsigned range is typed DOUBLE and rounded
 *   (18446744073709551616 → 1.8446744073709552e+19). Its text is kept internally, but only an
 *   explicit column list could keep it as text, and that would also turn ordinary decimals into
 *   text printed from the already-rounded double, which is worse.
 * - A key whose values mix numbers and strings becomes a JSON-typed column holding JSON text.
 * - The engine's JSON parser also accepts trailing commas and NaN/Infinity literals.
 */
const JSON_OPTIONS =
  "records = 'true', auto_detect = true, sample_size = -1, maximum_depth = -1, map_inference_threshold = -1, " +
  'convert_strings_to_integers = false, ignore_errors = false';

export const JSON_ARRAY_OPTIONS = `format = 'array', ${JSON_OPTIONS}`;
export const NDJSON_OPTIONS = `format = 'newline_delimited', ${JSON_OPTIONS}`;

export function readerSql(format: DatasetFormat, path: string, delimiter?: PastedDelimiter): string {
  const file = sqlString(path);
  // v1.1.0: a semicolon or pipe separator applies to CSV only (checked before the import starts).
  if (delimiter !== undefined && format !== 'csv') throw new RangeError('A semicolon or pipe separator applies only to CSV text.');
  switch (format) {
    case 'csv':
      return `read_csv(${file}, ${delimiter !== undefined ? delimiterOptions(delimiter) : CSV_OPTIONS})`;
    case 'tsv':
      return `read_csv(${file}, ${TSV_OPTIONS})`;
    case 'json':
      return `read_json(${file}, ${JSON_ARRAY_OPTIONS})`;
    case 'ndjson':
      return `read_json(${file}, ${NDJSON_OPTIONS})`;
    case 'parquet':
      return `read_parquet(${file})`;
  }
}

/** What the importer needs from the registry. */
export interface ImportRecorder {
  importedBytes(): number;
  /** Called only for imports whose result is current (same engine generation). */
  record(t: TrackedImport): Promise<DatasetEntry>;
}

interface InternalResult {
  readonly tracked: TrackedImport;
}

/** Names taken in the active folder (P-136: the same name may exist in other folders), and temporary objects. */
const NAMES_SQL = `SELECT lower(name)::VARCHAR FROM (SELECT table_name AS name FROM duckdb_tables() WHERE temporary OR (database_name = current_database() AND schema_name = current_schema()) UNION ALL SELECT view_name AS name FROM duckdb_views() WHERE temporary OR (database_name = current_database() AND schema_name = current_schema()))`;
const RESERVED_SQL = `SELECT lower(keyword_name)::VARCHAR FROM duckdb_keywords() WHERE keyword_category = 'reserved'`;
const MAX_CATALOG_ROWS = 100_000;

/** A handle that is already settled (admission refusals never reach the engine). */
function settledHandle<T>(result: OperationResult<T>): OperationHandle<T> {
  return { id: `refused-${Math.random().toString(36).slice(2, 10)}` as OperationHandle<T>['id'], kind: 'import', generation: null, result: Promise.resolve(result), cancel: () => undefined };
}

export class FileImporter implements Importer {
  /**
   * v1.1.0: the separator each pasted semicolon/pipe File was imported with, so a re-import of the
   * same File (registry.reimport after an engine restart) reads it the same way.
   */
  private readonly delimiters = new WeakMap<File, PastedDelimiter>();

  constructor(
    private readonly session: EngineSession,
    private readonly profile: ReleaseProfile,
    private readonly recorder: ImportRecorder,
  ) {}

  private bounds(): OperationBounds {
    const b = this.profile.bounds;
    return { queueWaitMs: b.queueWaitMs, runMs: b.importMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
  }

  import(reqs: readonly ImportRequest[], options: ImportOptions = {}): { handles: readonly OperationHandle<DatasetEntry>[]; progress: Store<readonly ImportProgress[]> } {
    const progress = createStore<readonly ImportProgress[]>([]);
    const admissions = admit(reqs.map((r) => ({ name: r.file.name, size: r.file.size })), this.profile.imports, this.recorder.importedBytes());
    const handles = reqs.map((req, i) => {
      const id = `import-${i}`;
      const set = (stage: ImportProgress['stage'], extra: { relation?: string; reason?: string } = {}) =>
        progress.set([...progress.getSnapshot().filter((p) => p.id !== id), { id, fileName: req.file.name, stage, ...extra }].sort((a, b) => a.id.localeCompare(b.id)));
      const admission = admissions[i];
      // v1.1.0: a separator is accepted only for CSV text and only as ';' or '|'.
      const badDelimiter = req.delimiter !== undefined && (!isPastedDelimiter(req.delimiter) || (admission?.ok && admission.format !== 'csv'));
      if (!admission || !admission.ok || badDelimiter) {
        const reason = admission && !admission.ok ? admission.reason : badDelimiter ? 'A semicolon or pipe separator applies only to CSV text.' : 'not admitted';
        set('failed', { reason });
        return settledHandle<DatasetEntry>({ terminal: { status: 'refused', reason }, generation: null });
      }
      set('queued');
      return this.run(req.file, admission.format, req.requestedName, set, options.origin, undefined, req.delimiter);
    });
    return { handles, progress };
  }

  /** Imports one file (also used by re-import with the original relation name). */
  /**
   * Imports one file as a table of the active folder, or of `folder` (P-136: restoring a kept
   * dataset into its own folder). For another folder the operation switches to it for the import
   * and the session re-applies the active folder before the next operation, whatever happened.
   */
  run(file: File, format: DatasetFormat, requestedName: string | undefined, set: (stage: ImportProgress['stage'], extra?: { relation?: string; reason?: string }) => void = () => undefined, origin: FileOrigin = 'imported', folder?: string, delimiter?: PastedDelimiter): OperationHandle<DatasetEntry> {
    // v1.1.0: an explicit separator is remembered for this File; without one, a remembered one applies.
    if (delimiter !== undefined) this.delimiters.set(file, delimiter);
    const delim = format === 'csv' ? (delimiter ?? this.delimiters.get(file)) : undefined;
    const other = folder !== undefined && folder !== this.session.activeFolder ? folder : null;
    const inner = this.session.submit('import', async (lease) => {
      if (!other) return this.body(lease, file, format, requestedName, set, origin, delim);
      this.session.invalidateFolders();
      await lease.query(`USE ${quoteIdent(other)}`, { maxRows: 1 });
      try {
        return await this.body(lease, file, format, requestedName, set, origin, delim);
      } finally {
        this.session.invalidateFolders();
      }
    }, this.bounds(), file.name);
    const result = inner.result.then(async (r): Promise<OperationResult<DatasetEntry>> => {
      // Publish only results from the engine that is still current (stale results are dropped).
      if (r.terminal.status === 'ok' && r.value && r.generation !== null && r.generation === this.session.generation) {
        const entry = await this.recorder.record(r.value.tracked);
        // The engine may have been replaced while the catalog was read: never report Done for a
        // table that recovery has already lost (Codex M10).
        if (r.generation !== this.session.generation) {
          const reason = 'The engine restarted right after this import, so its table was lost. Re-import the file.';
          set('failed', { relation: entry.relation, reason });
          return { terminal: { status: 'stale', reason: 'generation-changed' }, generation: r.generation };
        }
        set('done', { relation: entry.relation });
        return { terminal: r.terminal, value: entry, generation: r.generation, ...(r.cancelRequested ? { cancelRequested: true } : {}) };
      }
      const reason = r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : r.terminal.status === 'ok' ? 'the engine was replaced before the import was published' : r.terminal.status;
      set(r.terminal.status === 'cancelled' ? 'cancelled' : 'failed', { reason });
      return r.terminal.status === 'ok' ? { terminal: { status: 'stale', reason: 'generation-changed' }, generation: r.generation } : { terminal: r.terminal, generation: r.generation };
    });
    return { id: inner.id, kind: inner.kind, get generation() { return inner.generation; }, result, cancel: () => inner.cancel() };
  }

  private async body(lease: Lease, file: File, format: DatasetFormat, requestedName: string | undefined, set: (stage: ImportProgress['stage'], extra?: { relation?: string; reason?: string }) => void, origin: FileOrigin, delimiter?: PastedDelimiter): Promise<InternalResult> {
    set('checking');
    // Authoritative admission, inside the serialized operation and before the file is registered:
    // the combined limit counts every import held by this engine at the moment this one runs, so
    // overlapping batches, re-imports and "choose file again" cannot together exceed it.
    const [admission] = admit([{ name: file.name, size: file.size }], this.profile.imports, this.recorder.importedBytes());
    if (!admission || !admission.ok) throw new RefusedError(admission && !admission.ok ? admission.reason : 'The file was not admitted.');
    if (!(await isReadable(file))) throw new ImportError('checking', 'The browser can no longer read this file. Choose the file again.');
    const reserved = new Set((await lease.query(RESERVED_SQL, { columns: 1, maxRows: 1_000 })).map((r) => r[0] ?? ''));
    const taken = new Set((await lease.query(NAMES_SQL, { columns: 1, maxRows: MAX_CATALOG_ROWS })).map((r) => r[0] ?? ''));
    let relation: string;
    if (requestedName !== undefined) {
      const problem = invalidRequestedName(requestedName, reserved, taken);
      if (problem) throw new RefusedError(`Cannot use the name "${requestedName}": ${problem}`);
      relation = requestedName;
    } else {
      relation = resolveName(normaliseName(file.name, reserved), taken);
    }
    set('reading', { relation });
    const path = `${LOCAL_FILE_DIR}${crypto.randomUUID()}.${format}`;
    await lease.registerFile(path, file);
    lease.deferDropFile(path);
    // Refuses (without touching it) when a user transaction is open; from here until COMMIT the
    // session owns the ROLLBACK (then drops the file) and replaces the engine if it cannot confirm
    // it, so a failed import never leaves a transaction or table behind.
    await beginOwnTransaction(lease, 'importing');
    let epochBefore: DataEpoch | null = null;
    let identity: readonly (string | null)[] | undefined;
    let count: readonly (string | null)[] | undefined;
    try {
      await lease.query(`CREATE TABLE ${quoteIdent(relation)} AS SELECT * FROM ${readerSql(format, path, delimiter)}`, { maxRows: 10 });
      // Identity and row count are read inside the import's own transaction, before COMMIT, so
      // COMMIT is the last engine step: a cancel before it rolls back (no table); after it the
      // import is complete and recorded (Codex M10: the cancellation boundary is the commit).
      [identity] = await lease.query(
        `SELECT database_name::VARCHAR, schema_name::VARCHAR, table_oid::VARCHAR FROM duckdb_tables() WHERE table_name = ${sqlString(relation)} AND database_name = current_database() AND schema_name = current_schema()`,
        { columns: 3, maxRows: 1, exactRows: 1 },
      );
      [count] = await lease.query(`SELECT count(*)::VARCHAR FROM ${quoteIdent(relation)}`, { columns: 1, maxRows: 1, exactRows: 1 });
      set('committing', { relation });
      await lease.query('COMMIT', { maxRows: 1 });
      lease.forgetCleanup('ROLLBACK');
    } finally {
      // Data visible to diagnostics may have changed (or a failed import was rolled back).
      epochBefore = this.session.epoch as DataEpoch;
      this.session.markDataChanged();
    }
    // The registered file is dropped by the session's deferred clean-up (nothing after COMMIT can be revoked).
    const tracked: TrackedImport = {
      relation,
      identity: { database: identity?.[0] ?? '', schema: identity?.[1] ?? '', oid: identity?.[2] ?? '' },
      source: { fileName: file.name, bytes: file.size, format, ...(delimiter !== undefined ? { delimiter } : {}) },
      file,
      ...(origin === 'imported' ? {} : { origin }),
      generation: lease.generation as Generation,
      rowCount: count?.[0] ?? '0',
      rowCountEpoch: this.session.epoch as DataEpoch,
      ...(epochBefore !== null ? { epochBefore } : {}),
    };
    return { tracked };
  }
}
