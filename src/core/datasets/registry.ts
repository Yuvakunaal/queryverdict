// Catalog-reconciled dataset registry (docs/ARCHITECTURE.md §10.4, QV-ENG-011). The inventory is
// recomputed from the live engine catalog after every data-epoch change and engine recovery; the
// registry only remembers which tables it imported (and their File, for re-import). Nothing is
import { DEFAULT_SCHEMA } from '../query/folderGuard';
// persisted and lost tables are never restored automatically.
import { RefusedError } from '../util/errors';
import { createStore } from '../util/store';
import type { EngineSession } from '../engine/session';
import type { OperationBounds, OperationHandle, OperationResult } from '../engine/types';
import type { ReleaseProfile } from '../profile/profile';
import { detectFormat } from './admission';
import { FileImporter, type ImportRecorder } from './importer';
import { quoteIdent } from './naming';
import { mergeCatalog } from './reconcile';
import { beginOwnTransaction } from './transaction';
import { relocateOperation, type Moved, type Relocation } from './relocate';
import type { CatalogColumn, CatalogObject, CatalogSnapshot, DatasetEntry, DatasetFormat, DatasetRegistry, FileOrigin, FolderSummary, PastedDelimiter, TrackedImport } from './types';

const OBJECTS_SQL = `SELECT 'table'::VARCHAR, database_name::VARCHAR, schema_name::VARCHAR, table_name::VARCHAR, table_oid::VARCHAR, temporary::VARCHAR, (coalesce(sql, '') ILIKE '%GENERATED%')::VARCHAR FROM duckdb_tables() WHERE NOT internal
UNION ALL SELECT 'view', database_name::VARCHAR, schema_name::VARCHAR, view_name::VARCHAR, view_oid::VARCHAR, temporary::VARCHAR, 'false' FROM duckdb_views() WHERE NOT internal`;
const COLUMNS_SQL = `SELECT database_name::VARCHAR, schema_name::VARCHAR, table_name::VARCHAR, column_name::VARCHAR, data_type::VARCHAR, is_nullable::VARCHAR FROM duckdb_columns() WHERE NOT internal ORDER BY database_name, schema_name, table_name, column_index`;
const CURRENT_SQL = 'SELECT current_database()::VARCHAR, current_schema()::VARCHAR';
/** Folders (P-136): the schemas of the in-memory database, without DuckDB's own. */
const SCHEMAS_SQL = `SELECT schema_name::VARCHAR FROM duckdb_schemas() WHERE database_name = current_database() AND NOT internal AND schema_name NOT IN ('information_schema', 'pg_catalog') ORDER BY 1`;
/** Imports are kept per folder: the same table name can exist in several folders (P-136). */
const keyOf = (schema: string, relation: string) => `${schema.toLowerCase()}\u0000${relation.toLowerCase()}`;
const MAX_OBJECTS = 10_000;
const MAX_COLUMNS = 100_000;

export interface Datasets {
  readonly importer: FileImporter;
  readonly registry: DatasetRegistry & { dispose(): void };
}

class Registry implements DatasetRegistry, ImportRecorder {
  private readonly store = createStore<readonly DatasetEntry[]>([]);
  private readonly tracked = new Map<string, TrackedImport>();
  private catalog: CatalogSnapshot | null = null;
  private inFlight: Promise<void> | null = null;
  private again = false;
  private readonly off: () => void;
  importer!: FileImporter;

  constructor(
    private readonly session: EngineSession,
    private readonly profile: ReleaseProfile,
  ) {
    this.off = session.subscribe((e) => {
      if (e.type === 'epoch' || e.type === 'ready') void this.reconcile();
      if (e.type === 'state' && (e.state.kind === 'failed' || e.state.kind === 'recovering')) this.publish(null);
    });
  }

  getSnapshot = () => this.store.getSnapshot();
  subscribe = (l: () => void) => this.store.subscribe(l);

  dispose() {
    this.off();
  }

  private bounds(): OperationBounds {
    const b = this.profile.bounds;
    return { queueWaitMs: b.queueWaitMs, runMs: b.queueWaitMs, cancelGraceMs: b.cancelRequestMs, cleanupMs: b.cleanupMs };
  }

  /** Recomputes entries from a catalog snapshot (null: engine unavailable) and the tracked imports. */
  private publish(catalog: CatalogSnapshot | null) {
    this.catalog = catalog;
    this.store.set(mergeCatalog({ catalog, tracked: [...this.tracked.values()], generation: this.session.generation, epoch: this.session.epoch, folder: this.session.activeFolder }));
  }

  fileOf(relation: string, folder = this.session.activeFolder): { readonly file: File; readonly format: DatasetFormat; readonly origin: FileOrigin; readonly delimiter?: PastedDelimiter } | null {
    const t = this.tracked.get(keyOf(folder, relation));
    return t ? { file: t.file, format: t.source.format, origin: t.origin ?? 'imported', ...(t.source.delimiter ? { delimiter: t.source.delimiter } : {}) } : null;
  }

  folders(): readonly FolderSummary[] {
    const c = this.catalog;
    // No live catalog (engine starting, recovering or failed): nothing is known, so nothing is
    // listed; callers must not read an empty list as "every table was removed".
    if (!c) return [];
    const active = this.session.activeFolder;
    const names = new Set<string>([DEFAULT_SCHEMA, ...(c?.schemas ?? []).filter((x) => x !== 'main' && !x.startsWith('__qv')), active]);
    return [...names]
      .sort((a, b) => (a === DEFAULT_SCHEMA ? -1 : b === DEFAULT_SCHEMA ? 1 : a.localeCompare(b)))
      .map((schema) => ({
        schema,
        active: schema === active,
        tables: (c?.objects ?? [])
          .filter((o) => !o.temporary && o.database === c?.currentDatabase && o.schema === schema && !o.name.toLowerCase().startsWith('__qv_'))
          .map((o) => {
            const t = this.tracked.get(keyOf(schema, o.name));
            const tracked = t && t.identity.oid === o.oid && t.generation === this.session.generation;
            return { name: o.name, kind: o.kind, origin: tracked ? (t.origin ?? 'imported') : ('sql' as const), ...(tracked && t.rowCountEpoch === this.session.epoch ? { rowCount: t.rowCount } : {}) };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      }));
  }

  importedBytes(): number {
    let n = 0;
    for (const t of this.tracked.values()) if (t.generation === this.session.generation && !t.failure) n += t.source.bytes;
    return n;
  }

  /** Records a committed import, then reads the catalog so the returned entry reflects it. */
  async record(t: TrackedImport): Promise<DatasetEntry> {
    // The import's only change was creating its own table: counts that were exact just before it
    // are still exact. Anything else that changed data in between leaves them hidden.
    if (t.epochBefore !== undefined) {
      for (const [k, other] of this.tracked) {
        if (other.generation === t.generation && other.rowCountEpoch === t.epochBefore) this.tracked.set(k, { ...other, rowCountEpoch: t.rowCountEpoch });
      }
    }
    this.tracked.set(keyOf(t.identity.schema, t.relation), t);
    await this.reconcile();
    // If the catalog could not be read (engine replaced meanwhile), report what was imported
    // without claiming eligibility; the next reconcile corrects the inventory.
    const origin = t.origin ?? 'imported';
    return this.getSnapshot().find((e) => e.origin === origin && e.relation === t.relation) ?? {
      relation: t.relation, kind: 'table', origin, state: 'ready', source: t.source, identity: t.identity, rowCount: t.rowCount, verdictEligible: false,
    };
  }

  /** One reconcile at a time; requests during a run are coalesced into one follow-up run. */
  reconcile(): Promise<void> {
    if (this.inFlight) {
      this.again = true;
      return this.inFlight;
    }
    const run = this.readCatalog().finally(() => {
      this.inFlight = null;
      if (this.again) {
        this.again = false;
        void this.reconcile();
      }
    });
    this.inFlight = run;
    return run;
  }

  private async readCatalog(): Promise<void> {
    const kind = this.session.state.kind;
    if (kind === 'failed' || kind === 'disposed') {
      this.publish(null);
      return;
    }
    const epochAtStart = this.session.epoch;
    const h = this.session.submit('catalog', async (l) => {
      const [current] = await l.query(CURRENT_SQL, { columns: 2, maxRows: 1, exactRows: 1 });
      const objects = await l.query(OBJECTS_SQL, { columns: 7, maxRows: MAX_OBJECTS });
      const columns = await l.query(COLUMNS_SQL, { columns: 6, maxRows: MAX_COLUMNS });
      const schemas = await l.query(SCHEMAS_SQL, { columns: 1, maxRows: MAX_OBJECTS });
      const snapshot: CatalogSnapshot = {
        currentDatabase: current?.[0] ?? '',
        currentSchema: current?.[1] ?? '',
        schemas: schemas.map((r) => r[0] ?? '').filter(Boolean),
        objects: objects.map((r): CatalogObject => ({ kind: r[0] === 'view' ? 'view' : 'table', database: r[1] ?? '', schema: r[2] ?? '', name: r[3] ?? '', oid: r[4] ?? '', temporary: r[5] === 'true', generated: r[6] === 'true' })),
        columns: columns.map((r): CatalogColumn => ({ database: r[0] ?? '', schema: r[1] ?? '', relation: r[2] ?? '', name: r[3] ?? '', type: r[4] ?? '', nullable: decodeNullable(r[5]) })),
      };
      return snapshot;
    }, this.bounds(), 'dataset list');
    const r = await h.result;
    // A snapshot taken on a replaced engine, or before data changed again, is never published.
    if (r.terminal.status !== 'ok' || !r.value || r.generation !== this.session.generation || this.session.epoch !== epochAtStart) {
      const now = this.session.state.kind as string; // may have changed while the operation ran
      if (now === 'failed' || now === 'disposed') this.publish(null);
      else if (r.terminal.status === 'ok') this.again = true;
      return;
    }
    this.publish(r.value);
  }

  remove(relation: string, target?: RemoveTarget): OperationHandle<void> {
    const lowerName = relation.toLowerCase();
    const matches = this.getSnapshot().filter((e) => e.relation.toLowerCase() === lowerName && (!target || (e.origin === target.origin && e.identity?.database === target.database && e.identity?.schema === target.schema && e.identity?.oid === target.oid)));
    if (!matches.length) return settled({ terminal: { status: 'refused', reason: `No dataset named "${relation}" matches the selection. It may have been removed or replaced; refresh the list.` }, generation: null });
    if (matches.length > 1) return settled({ terminal: { status: 'refused', reason: `More than one dataset is named "${relation}"; choose the exact one to remove.` }, generation: null });
    const entry = matches[0] as DatasetEntry;
    const forget = () => {
      // Only a file-imported entry (the user's or the demo's) owns the import record (a SQL table can share its name).
      if (entry.origin !== 'sql') this.tracked.delete(keyOf(entry.identity?.schema ?? this.session.activeFolder, entry.relation));
      this.publish(this.catalog);
    };
    if (entry.state !== 'ready' && entry.state !== 'changed') {
      // Nothing exists in the engine: forget the record (and its File) only.
      forget();
      return settled({ terminal: { status: 'ok' }, generation: this.session.generation });
    }
    const id = entry.identity;
    if (!id) return settled({ terminal: { status: 'refused', reason: `"${relation}" has no catalog identity.` }, generation: null });
    const h = this.session.submit('remove', async (l) => {
      await beginOwnTransaction(l, 'removing a dataset');
      try {
        // Inside the lease: the object at this exact place must still be the one that was selected.
        const lit = (x: string) => `'${x.replaceAll("'", "''")}'`;
        const where = `database_name = ${lit(id.database)} AND schema_name = ${lit(id.schema)}`;
        const now = await l.query(
          `SELECT table_oid::VARCHAR FROM duckdb_tables() WHERE ${where} AND table_name = ${lit(entry.relation)} UNION ALL SELECT view_oid::VARCHAR FROM duckdb_views() WHERE ${where} AND view_name = ${lit(entry.relation)}`,
          { columns: 1, maxRows: 4 },
        );
        if (now.length !== 1 || now[0]?.[0] !== id.oid) throw new RefusedError(`"${entry.relation}" in ${id.database}.${id.schema} was replaced or removed after it was selected; nothing was dropped. Refresh the list and try again.`);
        await l.query(`DROP ${entry.kind === 'view' ? 'VIEW' : 'TABLE'} ${quoteIdent(id.database)}.${quoteIdent(id.schema)}.${quoteIdent(entry.relation)}`, { maxRows: 1 });
        await l.query('COMMIT', { maxRows: 1 });
        l.forgetCleanup('ROLLBACK');
      } finally {
        this.session.markDataChanged();
      }
    }, this.bounds(), entry.relation);
    const result = h.result.then((r) => {
      if (r.terminal.status === 'ok' && r.generation === this.session.generation) forget();
      return r;
    });
    return { id: h.id, kind: h.kind, get generation() { return h.generation; }, result, cancel: () => h.cancel() };
  }

  /**
   * Deletes a folder (P-136): its schema and every table in it, in one transaction. Never the
   * Default folder. The imports recorded for it are forgotten.
   */
  dropFolder(schema: string): OperationHandle<void> {
    if (schema.toLowerCase() === DEFAULT_SCHEMA || schema.toLowerCase() === 'main') return settled({ terminal: { status: 'refused', reason: 'The Default folder cannot be deleted.' }, generation: null });
    const h = this.session.submit('remove', async (l) => {
      await beginOwnTransaction(l, 'deleting a folder');
      try {
        if (this.session.activeFolder.toLowerCase() === schema.toLowerCase()) await l.query(`USE ${quoteIdent(DEFAULT_SCHEMA)}`, { maxRows: 1 });
        await l.query(`DROP SCHEMA IF EXISTS ${quoteIdent(schema)} CASCADE`, { maxRows: 1 });
        await l.query('COMMIT', { maxRows: 1 });
        l.forgetCleanup('ROLLBACK');
      } finally {
        this.session.invalidateFolders();
        this.session.markDataChanged();
      }
    }, this.bounds(), `folder ${schema}`);
    const result = h.result.then((r) => {
      if (r.terminal.status === 'ok') {
        for (const [k, t] of this.tracked) if (t.identity.schema.toLowerCase() === schema.toLowerCase()) this.tracked.delete(k);
        this.publish(this.catalog);
      }
      return r;
    });
    return { id: h.id, kind: h.kind, get generation() { return h.generation; }, result, cancel: () => h.cancel() };
  }

  /**
   * Renames a folder or moves one table (P-140), keeping each imported table's File record with it.
   * `onCommitted` runs synchronously after the commit, before the next operation.
   */
  relocate(r: Relocation, onCommitted: (moved: readonly Moved[]) => void): OperationHandle<readonly Moved[]> {
    const epochBefore = () => this.session.epoch;
    let before = epochBefore();
    return relocateOperation(this.session, this.bounds(), r, (moved) => {
      before = epochBefore();
      for (const m of moved) {
        const key = keyOf(r.from, m.relation);
        const t = this.tracked.get(key);
        if (!t || t.identity.oid !== m.previousOid) continue;
        this.tracked.delete(key);
        // The copy holds the same rows: a count that was exact stays exact after the data epoch advances.
        this.tracked.set(keyOf(m.schema, m.relation), { ...t, identity: { database: m.database, schema: m.schema, oid: m.oid }, rowCountEpoch: t.rowCountEpoch === before ? ((before + 1) as typeof before) : t.rowCountEpoch });
      }
      onCommitted(moved);
    });
  }

  reimport(relation: string): OperationHandle<DatasetEntry> {
    const key = keyOf(this.session.activeFolder, relation);
    const t = this.tracked.get(key);
    const entry = this.getSnapshot().find((e) => e.relation.toLowerCase() === relation.toLowerCase());
    if (!t || !entry || entry.origin === 'sql') return settled({ terminal: { status: 'refused', reason: `"${relation}" was not imported from a file.` }, generation: null });
    if (entry.state === 'ready') return settled({ terminal: { status: 'refused', reason: `"${relation}" is already available.` }, generation: null });
    const format = detectFormat(t.file.name) ?? t.source.format;
    const h = this.importer.run(t.file, format, t.relation, undefined, t.origin ?? 'imported');
    const result = h.result.then((r) => {
      if (r.terminal.status !== 'ok') {
        const reason = r.terminal.status === 'error' ? r.terminal.message : r.terminal.status === 'refused' ? r.terminal.reason : `re-import ${r.terminal.status}`;
        // Keep the record (and File) so the user can retry or choose the file again.
        const current = this.tracked.get(key);
        if (current) this.tracked.set(key, { ...current, failure: reason });
        this.publish(this.catalog);
      }
      return r;
    });
    return { id: h.id, kind: h.kind, get generation() { return h.generation; }, result, cancel: () => h.cancel() };
  }
}

/** The exact entry to remove: names can repeat across origins, databases and schemas. */
export interface RemoveTarget {
  readonly origin: DatasetEntry['origin'];
  readonly database: string;
  readonly schema: string;
  readonly oid: string;
}

/** duckdb_columns().is_nullable is a BOOLEAN ('true'/'false' as text); information_schema uses YES/NO. */
export function decodeNullable(v: string | null | undefined): boolean | null {
  if (v === 'true' || v === 'YES') return true;
  if (v === 'false' || v === 'NO') return false;
  return null;
}

function settled<T>(result: OperationResult<T>): OperationHandle<T> {
  return { id: `local-${Math.random().toString(36).slice(2, 10)}` as OperationHandle<T>['id'], kind: 'catalog', generation: null, result: Promise.resolve(result), cancel: () => undefined };
}

/** Creates the importer and registry for one session. */
export function createDatasets(session: EngineSession, profile: ReleaseProfile): Datasets {
  const registry = new Registry(session, profile);
  const importer = new FileImporter(session, profile, registry);
  registry.importer = importer;
  return { importer, registry };
}
