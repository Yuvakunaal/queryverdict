#!/usr/bin/env python3
"""Deterministic import fixtures with independent expected values (docs/TESTING_STRATEGY.md §5.2).

Writes small synthetic CSV, TSV, JSON, NDJSON and Parquet files to tests/fixtures/import/ and
expected.json, which records the values each file must yield after import, derived here from the
Python data (JSON values via Python's own parser), never from DuckDB. Re-running must produce
byte-identical output (checked by tests). Standard library plus pyarrow (Parquet only).

Expected values are text as the e2e harness reads them (`column::VARCHAR`, NULL stays null).
For DOUBLE values the expected text is Python's shortest round-trip repr of the double, which
the M03 evidence (P-068) showed DuckDB also prints (1.2345678901234568e+16, 1.8446744073709552e+19).
"""
import json
import os
from decimal import Decimal

import pyarrow as pa
import pyarrow.parquet as pq

OUT = os.path.join(os.path.dirname(__file__), '..', '..', 'tests', 'fixtures', 'import')


def write(name, data):
    with open(os.path.join(OUT, name), 'wb') as f:
        f.write(data.encode('utf-8') if isinstance(data, str) else data)


def main():
    os.makedirs(OUT, exist_ok=True)
    expected = {}

    # people.csv: quoted commas, escaped quotes, quoted empty strings vs empty fields, an
    # apostrophe, an embedded newline inside quotes, and decimals.
    write('people.csv', (
        'id,name,city,note\n'
        '1,Ann,"Paris, FR","She said ""hi"""\n'
        '2,"",Berlin,\n'
        '3,,"",plain\n'
        "4,O'Neil,Rome,\"two\nlines\"\n"
    ))
    # Policy (P-047): "" is an empty string, an empty unquoted field is NULL.
    expected['people.csv'] = {
        'columns': ['id', 'name', 'city', 'note'],
        'rows': [
            ['1', 'Ann', 'Paris, FR', 'She said "hi"'],
            ['2', '', 'Berlin', None],
            ['3', None, '', 'plain'],
            ['4', "O'Neil", 'Rome', 'two\nlines'],
        ],
    }

    # bigints.csv: integers at and beyond 2^53 and at the 64-bit limits.
    big = [9007199254740993, -9223372036854775808, 9223372036854775807]
    write('bigints.csv', 'k\n' + ''.join(f'{v}\n' for v in big))
    expected['bigints.csv'] = {'columns': ['k'], 'rows': [[str(v)] for v in big]}

    write('header_only.csv', 'a,b\n')
    expected['header_only.csv'] = {'columns': ['a', 'b'], 'rows': []}

    write('malformed_quote.csv', 'a,b\n1,"unterminated\n2,3\n')
    write('ragged.csv', 'a,b\n1,2\n3,4,5\n')
    write('empty.csv', '')
    write('not_parquet.parquet', 'this is not a parquet file\n')

    # people.parquet: typed columns, including exact DECIMAL and BIGINT beyond 2^53, NULLs and ''.
    table = pa.table({
        'id': pa.array([1, 2, 3], type=pa.int64()),
        'name': pa.array(['Ann', '', None], type=pa.string()),
        'amount': pa.array([Decimal('12345678901234567.89'), Decimal('0.00'), None], type=pa.decimal128(20, 2)),
        'big': pa.array([9007199254740993, -9223372036854775808, None], type=pa.int64()),
    })
    pq.write_table(table, os.path.join(OUT, 'people.parquet'), compression='snappy', write_statistics=True, use_dictionary=False)
    expected['people.parquet'] = {
        'columns': ['id', 'name', 'amount', 'big'],
        'types': ['BIGINT', 'VARCHAR', 'DECIMAL(20,2)', 'BIGINT'],
        'rows': [
            ['1', 'Ann', '12345678901234567.89', '9007199254740993'],
            ['2', '', '0.00', '-9223372036854775808'],
            ['3', None, None, None],
        ],
    }

    tsv_and_json(expected)

    with open(os.path.join(OUT, 'expected.json'), 'w', encoding='utf-8') as f:
        json.dump(expected, f, indent=2, sort_keys=True)
        f.write('\n')


def as_text(v):
    """The `::VARCHAR` text of a JSON scalar as typed by read_json (None stays None)."""
    if v is None:
        return None
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, int):
        return str(v)
    if isinstance(v, Decimal):
        # A JSON number with a fraction or exponent, or an integer beyond 64 bits: DOUBLE.
        return repr(float(v))
    return v


def json_rows(records, columns, doubles=()):
    rows = []
    for r in records:
        row = []
        for c in columns:
            v = r.get(c)
            if c in doubles and isinstance(v, int):
                v = Decimal(v)  # an integer in a DOUBLE column is printed as a double (1 -> 1.0)
            row.append(as_text(v))
        rows.append(row)
    return rows


def tsv_and_json(expected):
    # people.tsv: the CSV policy with a tab delimiter. A quoted field may hold a tab, a newline
    # and "" for a quote; a comma is ordinary text; "" is an empty string, an empty field NULL.
    write('people.tsv', (
        'id\tname\tcity\tnote\n'
        '1\tAnn\t"Paris\tFR"\t"She said ""hi"""\n'
        '2\t""\tBerlin\t\n'
        '3\t\t""\tplain\n'
        "4\tO'Neil\tRome, IT\t\"two\nlines\"\n"
    ))
    expected['people.tsv'] = {
        'columns': ['id', 'name', 'city', 'note'],
        'types': ['BIGINT', 'VARCHAR', 'VARCHAR', 'VARCHAR'],
        'rows': [
            ['1', 'Ann', 'Paris\tFR', 'She said "hi"'],
            ['2', '', 'Berlin', None],
            ['3', None, '', 'plain'],
            ['4', "O'Neil", 'Rome, IT', 'two\nlines'],
        ],
    }

    # numbers.tsv: no DOUBLE candidate, so nothing is rounded: int64 values are BIGINT, a value
    # beyond int64 makes its column exact VARCHAR text, and decimals stay text.
    nums = [
        (9007199254740993, '18446744073709551616', '12345678901234567.89', 'true', '2024-02-29'),
        (-9223372036854775808, '1', '0.10', 'false', '2024-03-01'),
    ]
    write('numbers.tsv', 'k\tbig\tdec\tflag\tday\n' + ''.join('\t'.join(str(x) for x in r) + '\n' for r in nums))
    expected['numbers.tsv'] = {
        'columns': ['k', 'big', 'dec', 'flag', 'day'],
        'types': ['BIGINT', 'VARCHAR', 'VARCHAR', 'BOOLEAN', 'DATE'],
        'rows': [[str(x) for x in r] for r in nums],
    }

    write('malformed_quote.tsv', 'a\tb\n1\t"unterminated\n2\t3\n')
    write('ragged.tsv', 'a\tb\n1\t2\n3\t4\t5\n')

    # people.json: one top-level array of objects. Escapes, NULL vs "" vs a missing key, a string
    # that looks like a number (stays text), ISO dates (typed DATE), a list and a nested object.
    people_json = (
        '[\n'
        ' {"id": 1, "name": "Ann", "city": "Paris, FR", "note": "She said \\"hi\\"", "day": "2024-02-29",'
        ' "tags": ["a", "b"], "addr": {"zip": "75001", "street": "Rue \\"A\\""}},\n'
        ' {"id": 2, "name": "", "city": "Berlin", "note": null, "day": null, "tags": [], "addr": null},\n'
        ' {"id": 3, "name": null, "city": "", "note": "tab\\there\\nnew line \\\\ caf\\u00e9", "day": "2024-03-01",'
        ' "tags": null, "addr": {"zip": "00100", "street": null}},\n'
        ' {"id": 4, "name": "O\'Neil", "city": "Rome", "day": "2024-03-02", "tags": ["c"], "addr": {"zip": null}}\n'
        ']\n'
    )
    write('people.json', people_json)
    records = json.loads(people_json, parse_float=Decimal)
    scalars = ['id', 'name', 'city', 'note', 'day']
    expected['people.json'] = {
        'columns': scalars + ['tags', 'addr'],
        'types': ['BIGINT', 'VARCHAR', 'VARCHAR', 'VARCHAR', 'DATE', 'VARCHAR[]', 'STRUCT(zip VARCHAR, street VARCHAR)'],
        'rows': json_rows(records, scalars),
        # Nested values, read with SQL (len(tags), tags[1], addr.zip, addr.street) rather than
        # through DuckDB's text rendering of LIST/STRUCT values.
        'nested': [[
            None if r.get('tags') is None else str(len(r['tags'])),
            (r.get('tags') or [None])[0],
            None if r.get('addr') is None else r['addr'].get('zip'),
            None if r.get('addr') is None else r['addr'].get('street'),
        ] for r in records],
    }

    # numbers.ndjson: what is exact and what is not. Integers that fit 64 bits are exact (BIGINT,
    # or HUGEINT when a value is above the signed range or, by the engine's merge rule, signed and
    # unsigned values meet); a fraction, or an integer beyond 64 bits, is a DOUBLE and rounds.
    # A key holding both a number and a string becomes a JSON column of JSON text.
    numbers_ndjson = (
        '{"k": 9007199254740993, "neg": -9223372036854775808, "u": 18446744073709551615, "huge": 18446744073709551616,'
        ' "dec": 0.1, "mixed": 1, "s": "caf\\u00e9 \\"q\\" \\\\ \\t"}\n'
        '{"k": 1, "neg": 5, "u": 0, "huge": 1, "dec": 12345678901234567.89, "mixed": "x", "s": ""}\n'
        '{"k": 2, "neg": null, "u": null, "huge": null, "dec": null, "s": null}\n'
    )
    write('numbers.ndjson', numbers_ndjson)
    records = [json.loads(line, parse_float=Decimal) for line in numbers_ndjson.splitlines()]
    for r in records:
        # Python parses any integer exactly; the engine reads one beyond 64 bits as a double.
        if isinstance(r.get('huge'), int) and r['huge'] >= 2 ** 64:
            r['huge'] = Decimal(r['huge'])
    cols = ['k', 'neg', 'u', 'huge', 'dec', 'mixed', 's']
    rows = json_rows(records, cols, doubles=('huge', 'dec'))
    for row, r in zip(rows, records):
        m = r.get('mixed')
        row[cols.index('mixed')] = None if m is None else json.dumps(m)  # JSON text of the value
    expected['numbers.ndjson'] = {
        'columns': cols,
        # A list gives the accepted alternatives (engine rule not yet observed in a browser).
        'types': ['BIGINT', ['HUGEINT', 'BIGINT'], 'HUGEINT', 'DOUBLE', 'DOUBLE', 'JSON', 'VARCHAR'],
        'rows': rows,
        # The source text of values the engine cannot keep exactly (disclosed in the import dialog).
        'lossy': {'huge': '18446744073709551616', 'dec': '12345678901234567.89'},
    }

    events = '{"id": 1, "kind": "open"}\n{"id": 2, "kind": "close"}\n'
    write('events.jsonl', events)
    records = [json.loads(line) for line in events.splitlines()]
    expected['events.jsonl'] = {'columns': ['id', 'kind'], 'types': ['BIGINT', 'VARCHAR'], 'rows': json_rows(records, ['id', 'kind'])}

    write('malformed.json', '[{"a": 1}, {"a": 2]\n')
    write('malformed.ndjson', '{"a": 1}\n{"a": 2\n{"a": 3}\n')
    write('not_records.json', '[1, 2, 3]\n')
    for name in ('malformed.json', 'malformed.ndjson', 'not_records.json'):
        with open(os.path.join(OUT, name), encoding='utf-8') as f:
            text = f.read()
        try:
            parsed = json.loads(text) if name.endswith('.json') else [json.loads(x) for x in text.splitlines()]
        except json.JSONDecodeError:
            continue
        # A file meant to fail must be invalid JSON, or valid JSON that is not records.
        assert not all(isinstance(x, dict) for x in parsed), name


if __name__ == '__main__':
    main()
