#!/usr/bin/env python3
"""Synthetic demonstration dataset for QueryVerdict (M13; UI_SPECIFICATION §5, PRD QV-UI-002).

Writes the two bundled demo tables and their independently computed known answers:

  src/demo/orders.csv                eight orders (order_id, customer_id)
  src/demo/customers.csv             nine customers (customer_id, region)
  tests/fixtures/demo/expected.json  the answers for the example query, computed here by brute
                                     force from the Python data, never by DuckDB or the app

The rows are exactly the illustrative fixture of UI_SPECIFICATION §5 ("Illustrative fixture used
in all three mockups"). Every value is invented: the numbers and region names do not describe any
real customer, order or organisation. No randomness, clock, locale or network is used, so every
run writes byte-identical files.

Usage:
  python3 scripts/fixtures/make_demo.py           write the files
  python3 scripts/fixtures/make_demo.py --check   exit 1 if any committed file differs

Standard library only.
"""
import json
import os
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
DEMO_DIR = os.path.join(ROOT, 'src', 'demo')
EXPECTED_DIR = os.path.join(ROOT, 'tests', 'fixtures', 'demo')

# UI_SPECIFICATION §5: order IDs 7001-7008 in fixture order; customer keys 101-107 and NULL.
ORDERS = [
    (7001, 101),
    (7002, 102),
    (7003, 103),
    (7004, 104),
    (7005, 105),
    (7006, 106),
    (7007, 107),
    (7008, None),
]

# UI_SPECIFICATION §5: keys 101, 102, 102, 103, 104, 105, 105, 106, 109; the first eight regions
# North, West, Central, South, East, West, North, East; key 109 has region South.
CUSTOMERS = [
    (101, 'North'),
    (102, 'West'),
    (102, 'Central'),
    (103, 'South'),
    (104, 'East'),
    (105, 'West'),
    (105, 'North'),
    (106, 'East'),
    (109, 'South'),
]

# The example query (AM-011(d): the workspace's ON form with aliases) and the example
# expectation shown with it (UI_SPECIFICATION §5: "the declared no-left-fan-out expectation").
QUERY = (
    'SELECT o.order_id, o.customer_id, c.region\n'
    'FROM orders AS o\n'
    'INNER JOIN customers AS c\n'
    '  ON o.customer_id = c.customer_id'
)
EXPECTATION = {'kind': 'no-fan-out', 'join': 0, 'side': 'left'}


def csv_field(v):
    # An empty unquoted field is NULL under the importer's CSV policy (P-047); no value here
    # needs quoting (integers and plain words only).
    return '' if v is None else str(v)


def csv_text(header, rows):
    lines = [','.join(header)] + [','.join(csv_field(v) for v in row) for row in rows]
    return '\n'.join(lines) + '\n'


def inner_join(left, right):
    """Brute-force INNER JOIN on the key (index 1 on the left, index 0 on the right). NULL never matches."""
    out = []
    for lrow in left:
        for rrow in right:
            if lrow[1] is not None and rrow[0] is not None and lrow[1] == rrow[0]:
                out.append((lrow[0], lrow[1], rrow[1]))
    return out


def answers():
    left_keys = [r[1] for r in ORDERS]
    right_keys = [r[0] for r in CUSTOMERS]
    output = inner_join(ORDERS, CUSTOMERS)

    def count(keys, k):
        return sum(1 for x in keys if x == k)

    # Per input row: how many output rows it produced.
    left_matches = [count(right_keys, k) if k is not None else 0 for k in left_keys]
    right_matches = [count(left_keys, k) if k is not None else 0 for k in right_keys]
    non_null_left = sorted({k for k in left_keys if k is not None})
    non_null_right = sorted({k for k in right_keys if k is not None})

    def side(keys, matches, distinct):
        return {
            'inputRows': len(keys),
            'nullKeyRows': sum(1 for k in keys if k is None),
            'distinctKeys': len(distinct),
            'duplicateKeyGroups': sum(1 for k in distinct if count(keys, k) > 1),
            'matchedRows': sum(1 for m in matches if m > 0),
            'multipliedRows': sum(1 for m in matches if m > 1),
            'excessCopies': sum(m - 1 for m in matches if m > 1),
            # INNER JOIN: every unmatched row (including NULL-key rows) is dropped.
            'droppedRows': sum(1 for m in matches if m == 0),
        }

    left = side(left_keys, left_matches, non_null_left)
    right = side(right_keys, right_matches, non_null_right)
    fan_out = [
        {'key': k, 'leftRows': count(left_keys, k), 'rightRows': count(right_keys, k), 'outputRows': count(left_keys, k) * count(right_keys, k)}
        # A matched key repeated on either side multiplies rows.
        for k in sorted(set(non_null_left) & set(non_null_right))
        if count(left_keys, k) > 1 or count(right_keys, k) > 1
    ]
    unmatched_left = [k for k in non_null_left if count(right_keys, k) == 0]
    unmatched_right = [k for k in non_null_right if count(left_keys, k) == 0]
    return {
        'query': QUERY,
        'expectation': EXPECTATION,
        'output': {
            'rows': len(output),
            # Output rows in no guaranteed order; sorted here for comparison only.
            'sortedRows': sorted([list(r) for r in output]),
        },
        'matchedPairs': len(output),
        'left': left,
        'right': right,
        'witnesses': {
            'fanOut': fan_out,
            'unmatchedLeft': unmatched_left,
            'unmatchedRight': unmatched_right,
        },
        # No left row may appear more than once; two do.
        'expectationOutcome': 'violated' if left['multipliedRows'] > 0 else 'held',
    }


def files():
    return {
        os.path.join(DEMO_DIR, 'orders.csv'): csv_text(['order_id', 'customer_id'], ORDERS),
        os.path.join(DEMO_DIR, 'customers.csv'): csv_text(['customer_id', 'region'], CUSTOMERS),
        os.path.join(EXPECTED_DIR, 'expected.json'): json.dumps(answers(), indent=2, sort_keys=True) + '\n',
    }


def main(argv):
    check = '--check' in argv
    differing = []
    for path, text in files().items():
        data = text.encode('utf-8')
        if check:
            try:
                with open(path, 'rb') as f:
                    if f.read() != data:
                        differing.append(path)
            except FileNotFoundError:
                differing.append(path)
        else:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, 'wb') as f:
                f.write(data)
    if differing:
        for p in differing:
            print(f'differs from the generator: {os.path.relpath(p, ROOT)}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
