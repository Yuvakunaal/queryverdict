// Table snapshots for CaseLink (P-139). DuckDB writes each selected table of the active folder as
// a Parquet file in its own virtual directory (the only directory the locked engine may use),
// the bytes are read back and the file is dropped. Parquet keeps every value and type exactly:
// NULL vs empty string, BIGINT and HUGEINT, DECIMAL scale, timestamps and time zones, Unicode,
// BLOBs, nested types and column order. A schema-only dataset is a zero-row Parquet file, so its
// exact column types travel too and the recipient never builds a CREATE TABLE from text.
//
// Every table of one case is read in ONE operation (one consistent snapshot of the data).
import { LOCAL_FILE_DIR, sqlString } from '../engine/lockdown';
import type { EngineSession } from '../engine/session';
import type { Lease, OperationBounds, OperationHandle } from '../engine/types';
import { quoteIdent } from '../datasets/naming';
import { RefusedError } from '../util/errors';

export interface SnapshotRequest {
  readonly relation: string;
  /** 'schema' (no rows), 'all', or the first N rows in the table's own order. */
  readonly rows: 'schema' | 'all' | { readonly first: number };
}

export interface TableSnapshot {
  readonly relation: string;
  readonly columns: readonly { readonly name: string; readonly type: string }[];
  readonly bytes: Uint8Array;
  /** Rows in the snapshot, exact decimal text. */
  readonly rows: string;
  /** Rows in the table, exact decimal text. */
  readonly sourceRows: string;
  readonly limited: boolean;
  /** The first rows AS READ BACK FROM THE PARQUET BYTES (exact text), for the privacy preview. */
  readonly sample: readonly (readonly (string | null)[])[];
}

/** Rows of the privacy preview per table (read from the snapshot itself). */
export const SAMPLE_ROWS = 20;

/** One table to Parquet bytes, on a lease (also used by the reducer and the redactor). */
export async function snapshotOnLease(lease: Lease, from: string, columnsOf: string, rows: SnapshotRequest['rows'], maxBytes: number): Promise<{ bytes: Uint8Array; rows: string; columns: { name: string; type: string }[]; sample: (string | null)[][] }> {
  const path = `${LOCAL_FILE_DIR}qv-case-${crypto.randomUUID()}.parquet`;
  const limit = rows === 'schema' ? ' LIMIT 0' : rows === 'all' ? '' : ` LIMIT ${Math.max(0, Math.floor(rows.first))}`;
  lease.deferDropFile(path);
  await lease.query(`COPY (SELECT * FROM ${from}${limit}) TO ${sqlString(path)} (FORMAT parquet, COMPRESSION zstd)`, { maxRows: 10 });
  try {
    const [count] = await lease.query(`SELECT count(*)::VARCHAR FROM read_parquet(${sqlString(path)})`, { columns: 1, maxRows: 1, exactRows: 1 });
    const columns = (await lease.query(`SELECT column_name::VARCHAR, column_type::VARCHAR FROM (DESCRIBE SELECT * FROM ${columnsOf})`, { columns: 2, maxRows: 10_000 })).map((r) => ({ name: r[0] ?? '', type: r[1] ?? '' }));
    const sample = columns.length
      ? (await lease.query(`SELECT COLUMNS(*)::VARCHAR FROM read_parquet(${sqlString(path)}) LIMIT ${SAMPLE_ROWS}`, { columns: columns.length, maxRows: SAMPLE_ROWS, maxBytes: 4 * 1024 * 1024 })).map((r) => [...r])
      : [];
    const bytes = await lease.readFile(path);
    if (bytes.byteLength > maxBytes) throw new RefusedError(`The data of ${from} is ${(bytes.byteLength / 1024 / 1024).toFixed(1)} MiB as Parquet, more than a case can hold. Include fewer rows.`);
    return { bytes, rows: count?.[0] ?? '0', columns, sample };
  } finally {
    await lease.dropFile(path).catch(() => undefined);
  }
}

/** Snapshots every requested table of the ACTIVE folder in one operation. */
export function snapshotTables(session: EngineSession, requests: readonly SnapshotRequest[], bounds: OperationBounds, maxBytes: number): OperationHandle<TableSnapshot[]> {
  return session.submit('preview', async (lease) => {
    const out: TableSnapshot[] = [];
    for (const r of requests) {
      const t = quoteIdent(r.relation);
      const [total] = await lease.query(`SELECT count(*)::VARCHAR FROM ${t}`, { columns: 1, maxRows: 1, exactRows: 1 });
      const s = await snapshotOnLease(lease, t, t, r.rows, maxBytes);
      const sourceRows = total?.[0] ?? '0';
      out.push({ relation: r.relation, columns: s.columns, bytes: s.bytes, rows: s.rows, sourceRows, limited: r.rows !== 'all' && r.rows !== 'schema' && BigInt(s.rows) < BigInt(sourceRows), sample: s.sample });
    }
    return out;
  }, bounds, 'case snapshot');
}
