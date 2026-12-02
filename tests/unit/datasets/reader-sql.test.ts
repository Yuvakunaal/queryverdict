// Reader SQL per import format (P-047/P-068 for delimited text; DuckDB v1.5.4 read_json for JSON).
// These pin the exact options; their engine behaviour is checked by tests/e2e/imports*.spec.ts.
import { describe, expect, it } from 'vitest';
import { CSV_OPTIONS, JSON_ARRAY_OPTIONS, NDJSON_OPTIONS, readerSql, TSV_OPTIONS } from '../../../src/core/datasets/importer';
import type { DatasetFormat } from '../../../src/core/datasets/types';

const PATH = '/qv-local/0f8fad5b-d9cb-469f-a165-70867728950e';

describe('readerSql', () => {
  it('CSV keeps the approved M03 option set byte for byte (P-068)', () => {
    expect(CSV_OPTIONS).toBe(
      "header = true, delim = ',', quote = '\"', escape = '\"', skip = 0, allow_quoted_nulls = false, strict_mode = true, " +
        "null_padding = false, ignore_errors = false, auto_type_candidates = ['BOOLEAN', 'BIGINT', 'DATE', 'TIMESTAMP', 'TIME', 'VARCHAR']",
    );
    expect(readerSql('csv', `${PATH}.csv`)).toBe(`read_csv('${PATH}.csv', ${CSV_OPTIONS})`);
  });

  it('TSV is the CSV policy with a real tab delimiter and nothing else changed', () => {
    expect(TSV_OPTIONS).toBe(CSV_OPTIONS.replace("delim = ','", "delim = '\t'"));
    expect(TSV_OPTIONS).toContain(`delim = '${String.fromCharCode(9)}'`);
    expect(TSV_OPTIONS).not.toContain('\\t'); // no backslash escape for the engine to interpret
    for (const o of ['header = true', 'skip = 0', 'allow_quoted_nulls = false', 'strict_mode = true', 'null_padding = false', 'ignore_errors = false']) expect(TSV_OPTIONS).toContain(o);
    expect(TSV_OPTIONS).not.toMatch(/DOUBLE|DECIMAL|FLOAT/);
    expect(readerSql('tsv', `${PATH}.tsv`)).toBe(`read_csv('${PATH}.tsv', ${TSV_OPTIONS})`);
  });

  it('JSON reads one top-level array of records with full-file detection and errors on', () => {
    expect(JSON_ARRAY_OPTIONS).toBe(
      "format = 'array', records = 'true', auto_detect = true, sample_size = -1, maximum_depth = -1, map_inference_threshold = -1, convert_strings_to_integers = false, ignore_errors = false",
    );
    expect(readerSql('json', `${PATH}.json`)).toBe(`read_json('${PATH}.json', ${JSON_ARRAY_OPTIONS})`);
  });

  it('NDJSON and JSONL read newline-delimited records with the same options', () => {
    expect(NDJSON_OPTIONS).toBe(JSON_ARRAY_OPTIONS.replace("format = 'array'", "format = 'newline_delimited'"));
    expect(readerSql('ndjson', `${PATH}.ndjson`)).toBe(`read_json('${PATH}.ndjson', ${NDJSON_OPTIONS})`);
  });

  it('Parquet reads its declared types without options', () => {
    expect(readerSql('parquet', `${PATH}.parquet`)).toBe(`read_parquet('${PATH}.parquet')`);
  });

  it('quotes the path as a SQL string for every format', () => {
    for (const f of ['csv', 'tsv', 'json', 'ndjson', 'parquet'] as const satisfies readonly DatasetFormat[]) {
      expect(readerSql(f, "/qv-local/a'b")).toContain("'/qv-local/a''b'");
    }
  });

  it('no reader ignores errors or names a remote location', () => {
    for (const o of [CSV_OPTIONS, TSV_OPTIONS, JSON_ARRAY_OPTIONS, NDJSON_OPTIONS]) {
      expect(o).toContain('ignore_errors = false');
      expect(o).not.toMatch(/ignore_errors = true|https?:|s3:/);
    }
  });
});
