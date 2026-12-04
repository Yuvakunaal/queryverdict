import type { Moved, Relocation } from './relocate';
// Dataset contracts (docs/ARCHITECTURE.md §10.4, docs/IMPLEMENTATION_PLAN.md M03).
import type { Store } from '../util/store';
import type { DataEpoch, Generation, OperationHandle } from '../engine/types';

/**
 * Import formats (detected from the file extension, src/core/datasets/admission.ts): delimited text
 * (CSV, TSV), JSON (one top-level array of objects), newline-delimited JSON (.ndjson/.jsonl) and
 * Parquet. The release profile decides which of them a build admits.
 */
export type DatasetFormat = 'csv' | 'tsv' | 'json' | 'ndjson' | 'parquet';
/** `case`: restored from a shared CaseLink (P-139); never kept automatically. */
export type DatasetOrigin = 'imported' | 'sql' | 'demo' | 'case';
/** Origins of tables the registry imported from a File (re-importable after an engine restart). */
export type FileOrigin = Exclude<DatasetOrigin, 'sql'>;
/**
 * ready: present and unchanged · needs-reimport: lost when the engine was replaced ·
 * missing: dropped or renamed by SQL · changed: same name, different table identity (replaced by
 * SQL) · failed: a re-import failed (see reason) · importing: reserved for progress (M04 UI).
 */
export type DatasetState = 'importing' | 'ready' | 'needs-reimport' | 'missing' | 'changed' | 'failed';

export interface ColumnInfo {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean | null;
}

export interface DatasetEntry {
  readonly relation: string;
  readonly kind: 'table' | 'view';
  readonly origin: DatasetOrigin;
  readonly state: DatasetState;
  /** `delimiter` (v1.1.0): set when the text was read with a semicolon or pipe separator. */
  readonly source?: { readonly fileName: string; readonly bytes: number; readonly format: DatasetFormat; readonly delimiter?: PastedDelimiter };
  readonly identity?: { readonly database: string; readonly schema: string; readonly oid: string };
  /** Exact row count, only when measured and the data epoch has not changed since. */
  readonly rowCount?: string;
  readonly columns?: readonly ColumnInfo[];
  /** Base or temporary table, current schema, unambiguous name, no generated columns (P-038). */
  readonly verdictEligible: boolean;
  readonly eligibilityReason?: string;
  /** Why the entry is missing, changed or failed. */
  readonly reason?: string;
}

/**
 * v1.1.0 (pasted data): separators beyond the comma ('csv') and tab ('tsv') that delimited text
 * may use. Only valid with a 'csv' file; the importer reads it with the same strict options and
 * this separator instead of the comma (see delimitedOptions in importer.ts).
 */
export type PastedDelimiter = ';' | '|';

export interface ImportRequest {
  readonly file: File;
  readonly requestedName?: string;
  /** v1.1.0: semicolon- or pipe-separated text in a .csv file (pasted data). Omitted: the format's own separator. */
  readonly delimiter?: PastedDelimiter;
}

export type ImportStage = 'queued' | 'checking' | 'reading' | 'committing' | 'done' | 'failed' | 'cancelled';

export interface ImportProgress {
  readonly id: string;
  readonly fileName: string;
  readonly stage: ImportStage;
  readonly relation?: string;
  readonly reason?: string;
}

export interface ImportOptions {
  /** 'demo' for the bundled synthetic demonstration tables (M13); 'imported' (default) for user files. */
  readonly origin?: FileOrigin;
}

export interface Importer {
  import(reqs: readonly ImportRequest[], options?: ImportOptions): { handles: readonly OperationHandle<DatasetEntry>[]; progress: Store<readonly ImportProgress[]> };
}

export interface DatasetRegistry extends Store<readonly DatasetEntry[]> {
  /** Re-reads the catalog and publishes entries (only if the engine state did not change meanwhile). */
  reconcile(): Promise<void>;
  /**
   * Removes one dataset. `target` names the exact entry (origin, database, schema, oid); without
   * it the name must be unambiguous. The object's identity is re-checked inside the operation, so
   * a table replaced after selection is refused, never dropped.
   */
  remove(relation: string, target?: { readonly origin: DatasetOrigin; readonly database: string; readonly schema: string; readonly oid: string }): OperationHandle<void>;
  reimport(relation: string): OperationHandle<DatasetEntry>;
  /** Deletes a folder (schema) and every table in it (P-136). Never Default. */
  dropFolder(schema: string): OperationHandle<void>;
  /** Renames a folder or moves a table between folders (P-140); import records move with the tables. */
  relocate(r: Relocation, onCommitted: (moved: readonly Moved[]) => void): OperationHandle<readonly Moved[]>;
  /** Sum of the source file sizes imported on the current engine (what the combined import limit counts). */
  importedBytes(): number;
  /** The File an imported or demo table was read from (kept by this tab for re-import), if any. Default folder: the active one. */
  fileOf(relation: string, folder?: string): { readonly file: File; readonly format: DatasetFormat; readonly origin: FileOrigin; readonly delimiter?: PastedDelimiter } | null;
  /** Every folder (schema) with its tables, from the last catalog snapshot (P-136); empty while no catalog is known. */
  folders(): readonly FolderSummary[];
}

/** A folder (DuckDB schema; `main` is Default) and what it holds, for the Explorer (P-136). */
export interface FolderSummary {
  readonly schema: string;
  readonly active: boolean;
  readonly tables: readonly { readonly name: string; readonly kind: 'table' | 'view'; readonly origin: DatasetOrigin; readonly rowCount?: string }[];
}

/** Engine catalog as read in one operation (all attached databases and schemas). */
export interface CatalogSnapshot {
  readonly currentDatabase: string;
  readonly currentSchema: string;
  /** Schemas of the current database (folders, P-136), when read. */
  readonly schemas?: readonly string[];
  readonly objects: readonly CatalogObject[];
  readonly columns: readonly CatalogColumn[];
}

export interface CatalogObject {
  readonly kind: 'table' | 'view';
  readonly database: string;
  readonly schema: string;
  readonly name: string;
  readonly oid: string;
  readonly temporary: boolean;
  readonly generated: boolean;
}

export interface CatalogColumn {
  readonly database: string;
  readonly schema: string;
  readonly relation: string;
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean | null;
}

/** What the registry remembers about a completed import (the File is kept for re-import only). */
export interface TrackedImport {
  readonly relation: string;
  readonly identity: { readonly database: string; readonly schema: string; readonly oid: string };
  readonly source: { readonly fileName: string; readonly bytes: number; readonly format: DatasetFormat; readonly delimiter?: PastedDelimiter };
  readonly file: File;
  /** Where the File came from: a user's file (default) or the bundled demo (M13). */
  readonly origin?: FileOrigin;
  readonly generation: Generation;
  readonly rowCount: string;
  readonly rowCountEpoch: DataEpoch;
  /**
   * The data epoch just before this import's own change (read inside its exclusive lease). The
   * import only creates its new table, so other tables' counts measured at exactly this epoch are
   * still exact afterwards (registry.record carries them forward).
   */
  readonly epochBefore?: DataEpoch;
  /** Set when a re-import failed; cleared by a successful one. */
  readonly failure?: string;
}
