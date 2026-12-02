// Import dialog copy derived from the configured formats (src/features/explorer/model.ts): the
// format list, the picker's accept attribute (exactly what admission accepts) and error text.
import { describe, expect, it } from 'vitest';
import { admit, detectFormat } from '../../../src/core/datasets/admission';
import type { DatasetFormat } from '../../../src/core/datasets/types';
import { acceptAttribute, FORMAT_LABEL, formatNames, friendlyReason } from '../../../src/features/explorer/model';

const ALL: readonly DatasetFormat[] = ['csv', 'tsv', 'json', 'ndjson', 'parquet'];

describe('import copy', () => {
  it('names the formats the build admits', () => {
    expect(formatNames(ALL)).toBe('CSV, TSV, JSON, NDJSON or Parquet');
    expect(formatNames(['csv', 'parquet'])).toBe('CSV or Parquet');
    expect(Object.keys(FORMAT_LABEL).sort()).toEqual([...ALL].sort());
  });

  it('the accept attribute lists exactly the extensions admission accepts', () => {
    expect(acceptAttribute(ALL)).toBe('.csv,.tsv,.json,.ndjson,.jsonl,.parquet');
    expect(acceptAttribute(['csv', 'parquet'])).toBe('.csv,.parquet');
    for (const ext of acceptAttribute(ALL).split(',')) {
      const name = `file${ext.toUpperCase()}`;
      expect(detectFormat(name), name).not.toBeNull();
      expect(admit([{ name, size: 1 }], { maxFileBytes: 10, maxCombinedBytes: 10, formats: ALL }, 0)[0]?.ok, name).toBe(true);
    }
  });

  it('error text hides the virtual path for every format', () => {
    for (const ext of ['csv', 'tsv', 'json', 'ndjson', 'parquet']) {
      expect(friendlyReason(`Invalid Input Error: Malformed JSON in file '/qv-local/0a1b-2c.${ext}', at byte 9`)).toBe('Invalid Input Error: Malformed JSON in the file, at byte 9');
    }
  });
});
