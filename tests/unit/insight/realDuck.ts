// The shipped DuckDB-WASM engine, run synchronously in Node, behind the Querier contract of the
// session lease: every returned cell must be text or NULL, and row limits are enforced. Correctness
// tests therefore measure real engine behaviour with known answers.
import { createRequire } from 'node:module';
import type { QueryShape, Rows } from '../../../src/core/engine/types';
import type { Querier } from '../../../src/core/insight/probe';

const require = createRequire(import.meta.url);
const dist = require.resolve('@duckdb/duckdb-wasm').replace(/[^/\\]+$/, '');

interface Table {
  readonly numRows: number;
  readonly schema: { readonly fields: readonly { readonly name: string }[] };
  getChildAt(i: number): { get(i: number): unknown } | null;
}
interface Connection {
  query(sql: string): Table;
}

export interface RealDuck extends Querier {
  exec(sql: string): void;
}

let engine: Promise<{ connect(): Connection }> | null = null;

async function boot() {
  const duckdb = require(`${dist}duckdb-node-blocking.cjs`) as {
    createDuckDB(bundles: unknown, logger: unknown, runtime: unknown): Promise<{ instantiate(p: () => void): Promise<void>; open(c: unknown): void; connect(): Connection }>;
    VoidLogger: new () => unknown;
    NODE_RUNTIME: unknown;
  };
  const db = await duckdb.createDuckDB({ mvp: { mainModule: `${dist}duckdb-mvp.wasm` }, eh: { mainModule: `${dist}duckdb-eh.wasm` } }, new duckdb.VoidLogger(), duckdb.NODE_RUNTIME);
  await db.instantiate(() => undefined);
  db.open({});
  return db;
}

export async function realDuck(): Promise<RealDuck> {
  engine ??= boot();
  const c = (await engine).connect();
  const run = (sql: string) => c.query(sql);
  return {
    exec: (sql) => void run(sql),
    async query(sql: string, shape: QueryShape): Promise<Rows> {
      const t = run(sql);
      const n = t.schema.fields.length;
      if (shape.columns !== undefined && n !== shape.columns) throw new Error(`expected ${shape.columns} columns, got ${n}: ${sql}`);
      if (t.numRows > shape.maxRows) throw new Error(`more than ${shape.maxRows} rows: ${sql}`);
      if (shape.exactRows !== undefined && t.numRows !== shape.exactRows) throw new Error(`expected ${shape.exactRows} rows: ${sql}`);
      const cols = Array.from({ length: n }, (_, i) => t.getChildAt(i));
      return Array.from({ length: t.numRows }, (_, r) =>
        cols.map((col, i) => {
          const v = col?.get(r) ?? null;
          // Statements without a declared shape (DDL, COMMIT) report counts the app does not read.
          if (shape.columns === undefined && (typeof v === 'bigint' || typeof v === 'boolean')) return String(v);
          if (v !== null && typeof v !== 'string') throw new Error(`column ${t.schema.fields[i]?.name} is not text (${typeof v}): ${sql}`);
          return v;
        }),
      );
    },
  };
}
