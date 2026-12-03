// Pasted data (v1.1.0): format and separator detection, the exact text imported, its UTF-8 size,
// and the reader options for the semicolon and pipe separators.
import { describe, expect, it } from 'vitest';
import { admit } from '../../../src/core/datasets/admission';
import { CSV_OPTIONS, delimiterOptions, isPastedDelimiter, readerSql } from '../../../src/core/datasets/importer';
import {
  chooseDelimiter,
  describeDetection,
  detectPasted,
  EMPTY,
  NO_SEPARATOR,
  pastedDelimiter,
  pastedFile,
  pastedReason,
  SAMPLE_RECORDS,
  splitRecords,
  trimBlankLines,
  utf8Length,
  type PasteDetection,
} from '../../../src/core/datasets/pasted';
import type { PastedDelimiter } from '../../../src/core/datasets/types';

type Ok = Extract<PasteDetection, { ok: true }>;
const ok = (text: string): Ok => {
  const d = detectPasted(text);
  if (!d.ok) throw new Error(`expected a detection, got: ${d.reason}`);
  return d;
};
const fail = (text: string): string => {
  const d = detectPasted(text);
  if (d.ok) throw new Error(`expected an error, got ${describeDetection(d)}`);
  return d.reason;
};

describe('delimited text', () => {
  it('comma-separated CSV with a header row', () => {
    const d = ok('id,name,city\n1,Ada,London\n2,Grace,New York\n');
    expect(d).toMatchObject({ kind: 'delimited', format: 'csv', delimiter: ',', columns: 3, rows: 2 });
    expect(describeDetection(d)).toBe('CSV, comma-separated · header row · 3 columns · 2 rows');
    expect(pastedDelimiter(d)).toBeUndefined();
  });

  it('tab-separated text is TSV', () => {
    const d = ok('id\tname\n1\tAda\n2\tGrace');
    expect(d).toMatchObject({ format: 'tsv', delimiter: '\t', columns: 2, rows: 2 });
    expect(describeDetection(d)).toBe('TSV, tab-separated · header row · 2 columns · 2 rows');
    expect(pastedDelimiter(d)).toBeUndefined();
  });

  it('semicolon-separated text (decimal commas stay inside the fields)', () => {
    const d = ok('name;price\nx;1,5\ny;2,25\nz;3');
    expect(d).toMatchObject({ format: 'csv', delimiter: ';', columns: 2, rows: 3 });
    expect(describeDetection(d)).toBe('Semicolon-separated · header row · 2 columns · 3 rows');
    expect(pastedDelimiter(d)).toBe(';');
  });

  it('pipe-separated text', () => {
    const d = ok('a|b|c\n1|2|3');
    expect(d).toMatchObject({ format: 'csv', delimiter: '|', columns: 3, rows: 1 });
    expect(describeDetection(d)).toBe('Pipe-separated · header row · 3 columns · 1 row');
    expect(pastedDelimiter(d)).toBe('|');
  });

  it('ignores separators inside double-quoted fields, with "" as a literal quote', () => {
    const d = ok('id,note\n1,"a, b; c | d"\n2,"say ""hi"", then go"');
    expect(d).toMatchObject({ delimiter: ',', columns: 2, rows: 2 });
    const s = ok('id;note\n1;"x;y;z"\n2;"he said ""a;b"""');
    expect(s).toMatchObject({ delimiter: ';', columns: 2, rows: 2 });
  });

  it('keeps line breaks inside quoted fields as data (one record, line numbers still counted)', () => {
    const d = ok('id,note\n1,"line one\nline two\r\nline three"\n2,plain');
    expect(d).toMatchObject({ columns: 2, rows: 2 });
    const { records } = splitRecords('id,note\n1,"a\nb"\n2,c', ',');
    expect(records).toEqual([
      { fields: 2, line: 1 },
      { fields: 2, line: 2 },
      { fields: 2, line: 4 },
    ]);
  });

  it('CRLF and CR line endings', () => {
    expect(ok('a,b\r\n1,2\r\n3,4\r\n')).toMatchObject({ columns: 2, rows: 2 });
    expect(ok('a;b\r1;2\r3;4')).toMatchObject({ delimiter: ';', columns: 2, rows: 2 });
  });

  it('Unicode headers and values', () => {
    const d = ok('名前,都市,emoji\n山田,東京,😀\nZoë,Zürich,🇨🇭');
    expect(d).toMatchObject({ delimiter: ',', columns: 3, rows: 2 });
  });

  it('very long lines', () => {
    const long = 'x'.repeat(200_000);
    const d = ok(`a,b\n${long},${long}\n1,2`);
    expect(d).toMatchObject({ columns: 2, rows: 2 });
  });

  it('a header row alone is 0 rows', () => {
    expect(ok('a,b,c')).toMatchObject({ columns: 3, rows: 0 });
  });

  it('prefers the separator giving the most consistent columns', () => {
    // Both comma and semicolon are consistent; semicolon gives more columns.
    expect(chooseDelimiter('a,b;c;d\n1,2;3;4')).toEqual({ delimiter: ';', columns: 3 });
    // Tie: comma first.
    expect(chooseDelimiter('a,b;c\n1,2;3')).toEqual({ delimiter: ',', columns: 2 });
    // Comma is inconsistent (decimal commas), semicolon is consistent.
    expect(chooseDelimiter('n;v\na;1,5\nb;2')).toEqual({ delimiter: ';', columns: 2 });
  });

  it('chooses from the first records, then checks every row against the header', () => {
    const rows = Array.from({ length: SAMPLE_RECORDS + 10 }, (_, i) => `${i},${i}`);
    rows[SAMPLE_RECORDS + 5] = '1,2,3';
    const reason = fail(`a,b\n${rows.join('\n')}`);
    expect(reason).toBe(`Line ${SAMPLE_RECORDS + 7} has 3 columns, but the header row has 2 (comma-separated). Every row needs the same number of columns.`);
  });

  it('inconsistent rows are an error and nothing is imported', () => {
    // Most rows agree on a separator: the first row that does not is named.
    expect(fail('a,b,c\n1,2\n3,4,5\n6,7,8')).toBe('Line 2 has 2 columns, but the header row has 3 (comma-separated). Every row needs the same number of columns.');
    expect(fail('a;b\n1;2;3\n4;5\n6;7')).toBe('Line 2 has 3 columns, but the header row has 2 (semicolon-separated). Every row needs the same number of columns.');
    // No separator that most rows agree on.
    expect(fail('a,b,c\n1;2\n3|4|5|6\n7')).toBe(NO_SEPARATOR);
    expect(fail('a,b\n1')).toBe(NO_SEPARATOR);
  });

  it('a single column is not delimited text', () => {
    expect(fail('a\n1\n2')).toBe(NO_SEPARATOR);
    expect(fail('just some words')).toBe(NO_SEPARATOR);
  });

  it('an unclosed quote is reported with its line', () => {
    expect(fail('a,b\n1,"open\n2,3')).toMatch(/^A quoted field that starts on line 2 is never closed\./);
  });

  it('blank lines around the data are dropped, and line numbers still match the box', () => {
    const d = ok('\n\n  \na,b\n1,2\n\n   \n');
    expect(d).toMatchObject({ columns: 2, rows: 1, text: 'a,b\n1,2' });
    expect(fail('\n\na,b\n1,2\n3')).toMatch(/^Line 5 has 1 column, but the header row has 2 \(comma-separated\)\./);
  });

  it('a blank line inside the data is a row of its own (strict import), so it is reported', () => {
    expect(fail('a,b\n1,2\n\n3,4')).toMatch(/^Line 3 has 1 column, but the header row has 2/);
  });

  it('keeps the text exactly (no re-serialising)', () => {
    const text = 'id;v\n1;"a ""q"""\n2;  spaced  ';
    expect(ok(text).text).toBe(text);
  });
});

describe('JSON', () => {
  it('a JSON array of objects', () => {
    const d = ok('[{"id": 1, "n": "a"}, {"id": 2}]');
    expect(d).toMatchObject({ kind: 'json', format: 'json', records: 2, single: false });
    expect(describeDetection(d)).toBe('JSON array of 2 objects');
    expect(pastedDelimiter(d)).toBeUndefined();
  });

  it('a pretty-printed JSON array with Unicode and big numbers is kept as typed', () => {
    const text = '[\n  {"名前": "山田", "big": 123456789012345678901234567890},\n  {"名前": "😀", "big": 1}\n]';
    const d = ok(text);
    expect(d).toMatchObject({ kind: 'json', records: 2, text });
  });

  it('JSON array errors: invalid, empty, not objects', () => {
    expect(fail('[{"a": 1},')).toMatch(/^This looks like a JSON array, but it is not valid JSON/);
    expect(fail('[]')).toBe('The JSON array is empty. Add at least one object.');
    expect(fail('[{"a":1}, 2]')).toMatch(/^Item 2 of the JSON array is not an object/);
    expect(fail('[[1,2]]')).toMatch(/^Item 1 of the JSON array is not an object/);
  });

  it('NDJSON: every non-empty line is an object', () => {
    const d = ok('{"id": 1}\n{"id": 2}\r\n\n{"id": 3, "s": "Zoë"}\n');
    expect(d).toMatchObject({ kind: 'ndjson', format: 'ndjson', records: 3 });
    expect(describeDetection(d)).toBe('NDJSON, 3 lines');
  });

  it('NDJSON error names the line', () => {
    expect(fail('{"id": 1}\nnot json\n{"id": 3}')).toMatch(/^Line 2 is not a JSON object/);
    expect(fail('{"id": 1}\n[1]')).toMatch(/^Line 2 is not a JSON object/);
  });

  it('a single one-line object is NDJSON of one line', () => {
    const d = ok('{"id": 1, "name": "Ada"}');
    expect(d).toMatchObject({ kind: 'ndjson', records: 1, text: '{"id": 1, "name": "Ada"}' });
    expect(describeDetection(d)).toBe('NDJSON, 1 line');
  });

  it('a single multi-line object is wrapped in [ ] (characters unchanged) and read as a JSON array', () => {
    const text = '{\n  "id": 1,\n  "big": 12345678901234567890123\n}';
    const d = ok(text);
    expect(d).toMatchObject({ kind: 'json', records: 1, single: true, text: `[\n${text}\n]` });
    expect(describeDetection(d)).toBe('JSON object · 1 row');
  });
});

describe('empty input', () => {
  it('empty or whitespace-only text is an error', () => {
    expect(fail('')).toBe(EMPTY);
    expect(fail('   \n\t\r\n  ')).toBe(EMPTY);
  });
});

describe('helpers', () => {
  it('trimBlankLines drops only whole blank lines at the ends', () => {
    expect(trimBlankLines('\n \na,b \n1,2 \n \n')).toBe('a,b \n1,2 ');
    expect(trimBlankLines('\t1\t2\n')).toBe('\t1\t2');
  });

  it('utf8Length equals the size of the File built from the text', () => {
    const samples = ['', 'abc', 'Zoë', '名前', '😀🇨🇭', 'a\r\nb', '\ud800 lone', 'tail \udc00', 'x'.repeat(10_000) + '€'];
    for (const s of samples) {
      expect(utf8Length(s), JSON.stringify(s.slice(0, 20))).toBe(new TextEncoder().encode(s).length);
      expect(utf8Length(s)).toBe(new File([s], 'x.csv').size);
    }
    expect(utf8Length('😀')).toBe(4);
    expect(utf8Length('é')).toBe(2);
    expect(utf8Length('€')).toBe(3);
  });

  it('pastedFile names the file after the table, with the extension of the detected format', async () => {
    const csv = pastedFile(ok('a;b\n1;2'), 'sales');
    expect(csv.name).toBe('sales.csv');
    expect(await csv.text()).toBe('a;b\n1;2');
    expect(pastedFile(ok('a\tb\n1\t2'), 't').name).toBe('t.tsv');
    expect(pastedFile(ok('[{"a":1}]'), 't').name).toBe('t.json');
    expect(pastedFile(ok('{"a":1}\n{"a":2}'), 't').name).toBe('t.ndjson');
    expect(pastedFile(ok('a,b\n1,"€"'), 't').size).toBe(utf8Length('a,b\n1,"€"'));
  });

  it('pasted bytes count toward the same admission limits as a file', () => {
    const limits = { maxFileBytes: 10, maxCombinedBytes: 20, formats: ['csv', 'tsv', 'json', 'ndjson'] as const };
    const text = 'a,b\n€€,1'; // 12 bytes (each € is 3), 8 characters
    expect(text.length).toBe(8);
    expect(utf8Length(text)).toBe(12);
    const [a] = admit([{ name: 'pasted_data.csv', size: utf8Length(text) }], limits, 0);
    expect(a?.ok).toBe(false);
    expect(pastedReason(a && !a.ok ? a.reason : '')).toMatch(/^The pasted data is 0\.0 MiB, above the configured limit/);
    const [b] = admit([{ name: 'pasted_data.csv', size: 8 }], limits, 15);
    expect(b?.ok).toBe(false);
  });
});

describe('importer: semicolon and pipe separators', () => {
  const PATH = '/qv-local/0f8fad5b-d9cb-469f-a165-70867728950e.csv';

  it('the option string is the strict CSV policy with only the separator changed', () => {
    for (const d of [';', '|'] as const) {
      const o = delimiterOptions(d);
      expect(o).toBe(CSV_OPTIONS.replace("delim = ','", `delim = '${d}'`));
      for (const x of ['header = true', 'skip = 0', 'strict_mode = true', 'null_padding = false', 'ignore_errors = false']) expect(o).toContain(x);
      expect(readerSql('csv', PATH, d)).toBe(`read_csv('${PATH}', ${o})`);
    }
    expect(readerSql('csv', PATH)).toBe(`read_csv('${PATH}', ${CSV_OPTIONS})`);
  });

  it('refuses any other separator and any non-CSV format (nothing unchecked reaches SQL)', () => {
    expect(() => delimiterOptions("'" as PastedDelimiter)).toThrow(RangeError);
    expect(() => delimiterOptions(',' as PastedDelimiter)).toThrow(RangeError);
    expect(() => readerSql('tsv', PATH, ';')).toThrow(RangeError);
    expect(() => readerSql('json', PATH, '|')).toThrow(RangeError);
    expect(isPastedDelimiter(';')).toBe(true);
    expect(isPastedDelimiter('\t')).toBe(false);
  });
});
