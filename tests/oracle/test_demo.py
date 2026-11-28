"""Demo fixture (M13): the generator is deterministic and its known answers agree with the
independent brute-force oracle and with UI_SPECIFICATION §5 (python3 -m unittest discover -s tests/oracle)."""
import csv
import json
import os
import subprocess
import sys
import unittest

from oracle import brute_join, expectation_outcome

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))


def read_csv(name):
    with open(os.path.join(ROOT, 'src', 'demo', name), newline='', encoding='utf-8') as f:
        rows = list(csv.reader(f))
    # Importer policy (P-047): an empty unquoted field is NULL; integers are BIGINT.
    return rows[0], [[None if v == '' else (int(v) if v.lstrip('-').isdigit() else v) for v in r] for r in rows[1:]]


class DemoFixtureTest(unittest.TestCase):
    def test_generator_reproduces_committed_files(self):
        r = subprocess.run([sys.executable, '-I', os.path.join(ROOT, 'scripts', 'fixtures', 'make_demo.py'), '--check'], capture_output=True, text=True)
        self.assertEqual(r.returncode, 0, r.stderr)

    def test_fixture_rows_match_the_specification(self):
        oh, orders = read_csv('orders.csv')
        ch, customers = read_csv('customers.csv')
        self.assertEqual((oh, ch), (['order_id', 'customer_id'], ['customer_id', 'region']))
        self.assertEqual([r[0] for r in orders], list(range(7001, 7009)))
        self.assertEqual([r[1] for r in orders], [101, 102, 103, 104, 105, 106, 107, None])
        self.assertEqual([r[0] for r in customers], [101, 102, 102, 103, 104, 105, 105, 106, 109])
        self.assertEqual([r[1] for r in customers], ['North', 'West', 'Central', 'South', 'East', 'West', 'North', 'East', 'South'])

    def test_known_answers_agree_with_the_oracle(self):
        _, orders = read_csv('orders.csv')
        _, customers = read_csv('customers.csv')
        o = brute_join(orders, customers, [1], [0], 'INNER')
        s, d = o['stats'], o['derived']
        # IMPLEMENTATION_PLAN M13 field 15, with sides per UI_SPECIFICATION §5.
        self.assertEqual(d['outputRows'], 8)
        self.assertEqual(s['matchedPairs'], 8)
        self.assertEqual(s['leftExcessCopies'], 2)
        self.assertEqual(d['leftRowsDropped'], 2)
        self.assertEqual(d['rightRowsDropped'], 1)
        self.assertEqual((s['leftNullKeyRows'], s['rightNullKeyRows']), (1, 0))
        with open(os.path.join(ROOT, 'tests', 'fixtures', 'demo', 'expected.json'), encoding='utf-8') as f:
            exp = json.load(f)
        self.assertEqual((exp['output']['rows'], exp['matchedPairs']), (d['outputRows'], s['matchedPairs']))
        self.assertEqual((exp['left']['excessCopies'], exp['left']['droppedRows'], exp['right']['droppedRows'], exp['left']['nullKeyRows']), (2, 2, 1, 1))
        self.assertEqual((exp['left']['matchedRows'], exp['right']['matchedRows'], exp['left']['multipliedRows'], exp['right']['duplicateKeyGroups']), (6, 8, 2, 2))
        self.assertEqual(sorted(w['key'] for w in exp['witnesses']['fanOut']), [102, 105])
        self.assertEqual((exp['witnesses']['unmatchedLeft'], exp['witnesses']['unmatchedRight']), ([107], [109]))
        self.assertEqual(expectation_outcome(exp['expectation'], 'INNER', s, d), 'violated')
        self.assertEqual(exp['expectationOutcome'], 'violated')


if __name__ == '__main__':
    unittest.main()
